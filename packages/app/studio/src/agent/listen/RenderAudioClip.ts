import {Attempt, Attempts, Func, int, isDefined, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AudioMetrics, dbToGain} from "@opendaw/lib-dsp"
import type {AgentTool, JsonObject, JsonValue, ToolProgress} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {Project} from "@opendaw/studio-core"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import {MixVariations} from "@/agent/sounds/MixVariations"
import {AgentRender, AgentRenderRequest, AgentRenderStem} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"
import {AudioClip} from "./AudioClip"
import {ReferenceSample} from "./ReferenceSample"

export type RenderAudioClipDeps = {
    readonly project: Provider<Project>
    readonly render?: (project: Project, request: AgentRenderRequest) => Promise<AgentRender>
    readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
    readonly buildWithout?: (source: Project, units: ReadonlyArray<string>) => Project
    readonly loadReference?: Func<string, Promise<ReferenceAudio>>
}

export type BeatWindow = { readonly start: number, readonly length: number }

export type RenderAudioClipRequest = {
    readonly bars: Optional<BarRange>
    readonly beats: Optional<BeatWindow>
    readonly stems: ReadonlyArray<string>
    readonly without: ReadonlyArray<string>
    readonly preRoll: int
    readonly reference: Optional<string>
    readonly referenceAt: number
}

export type ClipSource = { readonly label: string, readonly channels: ReadonlyArray<Float32Array>, readonly sampleRate: number }

export type MatchedClip = { readonly clip: ClipSource, readonly lufs: Optional<number>, readonly gainDb: number }

export namespace RenderAudioClip {
    export const MaxSeconds = 60
    export const MaxRenderSeconds = 240
    export const MaxPreRoll = 4
    export const DefaultPreRoll = 1

    export const description = "For clients with audio input, judge the hook, groove and transitions by ear. "
        + `Render up to ${MaxSeconds} s of the mix or selected stems. Bars are 1-based and inclusive. `
        + "For a second loudness-matched clip, import a sample into Studio and pass its sample:<uuid> from "
        + 'browse_library({kind:"sample",source:"user"}) as reference. referenceAt starts the reference at an offset in seconds. '
        + "Paths and URLs are unsupported. Use analyze_mix for stereo and full-band measurements. No edits. "
        + AudioClip.Hearing

    const labelList = (description: string): JsonObject => ({type: "array", items: {type: "string"}, description})

    export const inputSchema: JsonObject = {
        type: "object",
        additionalProperties: false,
        properties: {
            bars: {
                type: "object",
                additionalProperties: false,
                description: "1-based inclusive bar range; omit for the whole arrangement.",
                properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                required: ["from", "to"]
            },
            beats: {
                type: "object",
                additionalProperties: false,
                description: "Start and length in quarter notes at the range's initial tempo, relative to its first downbeat (0). Fractions allowed.",
                properties: {start: {type: "number", minimum: 0}, length: {type: "number", minimum: 0.25}},
                required: ["start", "length"]
            },
            stems: labelList("Unit labels from inspect_project to hear together without the rest: each after its "
                + "effects, volume and pan, summed without the master's devices. Omit for the full mix."),
            without: labelList("Unit labels muted in a copy, including their sends and sinks. Incompatible with stems."),
            preRoll: {
                type: "integer", minimum: 0, maximum: MaxPreRoll,
                description: `Bars rendered before 'bars' and cut off, so compressors, delays, reverbs and voices are settled (default ${DefaultPreRoll}).`
            },
            reference: {
                type: "string",
                description: "Imported sample:<uuid> for a second clip from referenceAt, up to the project clip's length."
            },
            referenceAt: {type: "number", minimum: 0, description: "Seconds into the reference where its clip starts (default 0)."}
        }
    }

    const labelsOf = (value: Optional<JsonValue>, key: string): Attempt<ReadonlyArray<string>, string> => {
        if (!isDefined(value)) {return Attempts.ok([])}
        if (!(Array.isArray(value) && value.every(label => typeof label === "string"))) {return Attempts.err(`'${key}' is a list of unit labels`)}
        const labels = value.flatMap(label => typeof label === "string" && label.trim().length > 0 ? [label.trim()] : [])
        return Attempts.ok(labels.filter((label, index) => labels.indexOf(label) === index))
    }

    export const parseArguments = (args: JsonObject): Attempt<RenderAudioClipRequest, string> => {
        const {bars, beats, preRoll, reference, referenceAt} = args
        if (isDefined(bars) && !(AgentJson.isJsonObject(bars) && Number.isInteger(bars.from) && Number.isInteger(bars.to))) {
            return Attempts.err("'bars' needs integer 'from' and 'to'")
        }
        const range = AgentJson.isJsonObject(bars) && typeof bars.from === "number" && typeof bars.to === "number"
            ? {from: bars.from, to: bars.to} : undefined
        if (isDefined(range) && (range.from < 1 || range.to < range.from)) {return Attempts.err("'bars' are 1-based and 'to' is not before 'from'")}
        if (isDefined(beats) && !(AgentJson.isJsonObject(beats) && typeof beats.start === "number" && typeof beats.length === "number"
            && beats.start >= 0 && beats.length > 0)) {
            return Attempts.err("'beats' needs 'start' >= 0 and 'length' > 0 in quarter notes")
        }
        const window = AgentJson.isJsonObject(beats) && typeof beats.start === "number" && typeof beats.length === "number"
            ? {start: beats.start, length: beats.length} : undefined
        const stems = labelsOf(args.stems, "stems")
        if (stems.isFailure()) {return Attempts.err(stems.failureReason())}
        const without = labelsOf(args.without, "without")
        if (without.isFailure()) {return Attempts.err(without.failureReason())}
        if (stems.result().length > 0 && without.result().length > 0) {
            return Attempts.err("'stems' and 'without' do not combine: hear units alone, or the mix without some")
        }
        if (isDefined(preRoll) && !(Number.isInteger(preRoll) && typeof preRoll === "number" && preRoll >= 0 && preRoll <= MaxPreRoll)) {
            return Attempts.err(`'preRoll' is a whole number of bars from 0 to ${MaxPreRoll}`)
        }
        const sample = ReferenceSample.parse(reference)
        if (sample.isFailure()) {return Attempts.err(sample.failureReason())}
        if (isDefined(referenceAt) && !(typeof referenceAt === "number" && referenceAt >= 0)) {return Attempts.err("'referenceAt' is seconds >= 0")}
        if (isDefined(referenceAt) && !isDefined(reference)) {return Attempts.err("'referenceAt' needs a 'reference'")}
        return Attempts.ok({
            bars: range, beats: window, stems: stems.result(), without: without.result(),
            preRoll: typeof preRoll === "number" ? preRoll : DefaultPreRoll,
            reference: sample.result(),
            referenceAt: typeof referenceAt === "number" ? referenceAt : 0
        })
    }

    export const sum = (stems: ReadonlyArray<AgentRenderStem>, frames: number): ReadonlyArray<Float32Array> => {
        const channels = Math.max(1, ...stems.map(stem => stem.channels.length))
        const summed = Array.from({length: channels}, () => new Float32Array(frames))
        stems.forEach(stem => stem.channels.forEach((channel, index) => {
            const target = summed[index]
            for (let frame = 0; frame < frames; frame++) {target[frame] += channel[frame] ?? 0}
        }))
        return summed
    }

    // a requested unit that feeds another requested one is heard twice in the sum
    export const doubled = (stems: ReadonlyArray<AgentRenderStem>): ReadonlyArray<string> => {
        const labels = stems.map(stem => stem.label.toLowerCase())
        return stems.flatMap(stem => stem.feeds.some(target => labels.includes(target.toLowerCase()))
            ? [`'${stem.label}' also reaches ${stem.feeds.filter(target => labels.includes(target.toLowerCase())).join(", ")}, so it is heard twice`]
            : [])
    }

    const round = (value: number): number => Math.round(value * 10) / 10

    export const loudnessOf = (channels: ReadonlyArray<Float32Array>, sampleRate: number): JsonObject => {
        const {integratedLufs, truePeakDbtp, silent} = AudioMetrics.loudness(channels, sampleRate)
        return silent ? {silent: true} : {lufs: round(integratedLufs), truePeakDbtp: round(truePeakDbtp)}
    }

    // every clip turned down to the quietest one that sounds
    export const matchLoudness = (clips: ReadonlyArray<ClipSource>): ReadonlyArray<MatchedClip> => {
        const measured = clips.map(clip => {
            const loudness = AudioMetrics.loudness(clip.channels, clip.sampleRate)
            return {clip, lufs: loudness.silent ? undefined : loudness.integratedLufs}
        })
        const sounding = measured.flatMap(({lufs}) => isDefined(lufs) ? [lufs] : [])
        const target = sounding.length > 0 ? Math.min(...sounding) : undefined
        return measured.map(({clip, lufs}) => {
            const gainDb = isDefined(lufs) && isDefined(target) ? target - lufs : 0
            return {clip: {...clip, channels: AudioClip.scale(clip.channels, dbToGain(gainDb))}, lufs, gainDb}
        })
    }

    export const referenceClip = (audio: ReferenceAudio, atSeconds: number, seconds: number): Attempt<ClipSource, string> => {
        const start = Math.round(atSeconds * audio.sampleRate)
        const frames = audio.channels[0]?.length ?? 0
        if (start >= frames) {return Attempts.err(`'referenceAt' ${atSeconds} s is past the end of '${audio.name}' (${round(frames / audio.sampleRate)} s)`)}
        const end = Math.min(frames, start + Math.round(seconds * audio.sampleRate))
        return Attempts.ok({label: audio.name, channels: audio.channels.map(channel => channel.subarray(start, end)), sampleRate: audio.sampleRate})
    }

    export const run = async (deps: RenderAudioClipDeps, request: RenderAudioClipRequest, signal?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> => {
        const {bars, beats, stems, without, reference, referenceAt} = request
        const render = deps.render ?? ((source: Project, renderRequest: AgentRenderRequest) => AgentRenderer.render(source, renderRequest, signal))
        const resolveSpan = deps.resolveSpan ?? ((source: Project, range: Optional<BarRange>) =>
            AgentRenderer.resolveSpan(source, {bars: range}, AgentRenderer.DefaultSampleRate))
        const buildWithout = deps.buildWithout ?? MixVariations.buildWithout
        if (isDefined(reference) && !isDefined(deps.loadReference)) {return AgentToolResult.failure("'reference' is not available here")}
        const source = deps.project()
        const planned = tryCatch(() => resolveSpan(source, bars))
        if (planned.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(planned.error))}
        const span = planned.value
        const barSeconds = span.musicalFrames / AgentRenderer.DefaultSampleRate
        const beatSeconds = 60.0 / span.bpm
        if (isDefined(beats) && (beats.start + beats.length) * beatSeconds > barSeconds + 1e-6) {
            return AgentToolResult.failure(`'beats' ${beats.start}+${beats.length} run past bars ${span.bars.from}-${span.bars.to} `
                + `(${round(barSeconds / beatSeconds)} quarter notes)`)
        }
        const seconds = isDefined(beats) ? beats.length * beatSeconds : barSeconds
        if (seconds > MaxSeconds) {
            return AgentToolResult.failure(`Bars ${span.bars.from}-${span.bars.to} last ${Math.round(seconds)} s, `
                + `more than ${MaxSeconds} s.`)
        }
        const preRoll = Math.min(request.preRoll, span.bars.from - 1)
        const barCount = span.bars.to - span.bars.from + 1
        if (barSeconds * (barCount + preRoll) / barCount > MaxRenderSeconds) {
            return AgentToolResult.failure(`Rendering bars ${span.bars.from}-${span.bars.to} with pre-roll exceeds ${MaxRenderSeconds} s of audio.`)
        }
        const built = without.length > 0 ? tryCatch(() => buildWithout(source, without)) : undefined
        if (built?.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(built.error))}
        const target = built?.status === "success" ? built.value : source
        progress?.("render")
        const rendered = await Promises.tryCatch(render(target,
            {bars: {from: span.bars.from - preRoll, to: span.bars.to}, stems: stems.length > 0 ? stems : "none", dynamics: false}))
        if (target !== source) {target.terminate()}
        if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${AgentJson.errorMessage(rendered.error)}`)}
        progress?.("rendered")
        const full = rendered.value
        const framesPerBeat = beatSeconds * full.sampleRate
        const startFrame = (full.barStartFrames[preRoll] ?? 0) + (isDefined(beats) ? Math.round(beats.start * framesPerBeat) : 0)
        const endFrame = isDefined(beats) ? startFrame + Math.round(beats.length * framesPerBeat) : AgentRender.frameCount(full)
        const cut = preRoll > 0 || isDefined(beats) ? AgentRender.crop(full, {startFrame, endFrame}) : full
        const frames = AgentRender.frameCount(cut)
        const channels = stems.length > 0 ? sum(cut.stems, frames) : cut.mix
        const loaded = isDefined(reference) && isDefined(deps.loadReference) ? await Promises.tryCatch(deps.loadReference(reference)) : undefined
        if (loaded?.status === "rejected") {return AgentToolResult.failure(`Reference sample:${reference} could not be loaded: ${AgentJson.errorMessage(loaded.error)}`)}
        const second = loaded?.status === "resolved" ? referenceClip(loaded.value, referenceAt, frames / cut.sampleRate) : undefined
        if (second?.isFailure()) {return AgentToolResult.failure(second.failureReason())}
        const project: ClipSource = {label: "project", channels, sampleRate: cut.sampleRate}
        const clips: ReadonlyArray<MatchedClip> = isDefined(second)
            ? matchLoudness([project, second.result()]) : [{clip: project, lufs: undefined, gainDb: 0}]
        const silent = stems.length > 0 ? cut.stems.filter(stem => stem.silent).map(stem => stem.label) : []
        const notes = [...full.warnings, ...doubled(cut.stems), ...silent.map(label => `'${label}' is silent here`)]
        const payload: JsonObject = {
            heard: stems.length > 0 ? cut.stems.map(stem => stem.label) : without.length > 0 ? {mixWithout: [...without]} : "mix",
            bars: {from: span.bars.from, to: span.bars.to},
            ...(isDefined(beats) ? {beats: {start: beats.start, length: beats.length}} : {}),
            seconds: Math.round(frames / cut.sampleRate * 100) / 100,
            ...(preRoll > 0 ? {preRollBars: preRoll} : {}),
            bpm: full.bpm,
            ...loudnessOf(channels, cut.sampleRate),
            ...(isDefined(second) ? {
                clips: clips.map(({clip, lufs, gainDb}, index) => ({
                    audio: index, label: clip.label, ...(isDefined(lufs) ? {lufs: round(lufs)} : {silent: true}), gainDb: round(gainDb),
                    ...(index === 1 ? {at: referenceAt} : {})
                })),
                match: "Both clips matched to the quieter one."
            } : {}),
            format: AudioClip.format,
            ...(notes.length > 0 ? {notes} : {})
        }
        return AgentToolResult.withAudio(AgentToolResult.json(payload), clips.map(({clip}) => AudioClip.encode(clip.channels, clip.sampleRate)))
    }

    export const create = (deps: RenderAudioClipDeps): AgentTool => ({
        name: "render_audio_clip",
        description, inputSchema,
        resource: "project",
        execute: (args, signal, _committed, progress): Promise<AgentToolResult> => parseArguments(args).match({
            err: (message: string) => Promise.resolve(AgentToolResult.failure(message)),
            ok: (request: RenderAudioClipRequest) => run(deps, request, signal, progress)
        })
    })
}
