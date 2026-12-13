import {Attempt, Attempts, int, isDefined, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AudioMetrics, dbToGain} from "@opendaw/lib-dsp"
import type {AgentTool, JsonObject, JsonValue} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {Project} from "@opendaw/studio-core"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import {MixVariations} from "@/agent/audition/MixVariations"
import {AgentRender, AgentRenderRequest, AgentRenderStem} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"
import {AudioClip} from "./AudioClip"

export type HearToolDeps = {
    readonly project: Provider<Project>
    readonly render?: (project: Project, request: AgentRenderRequest) => Promise<AgentRender>
    readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
    readonly buildWithout?: (source: Project, units: ReadonlyArray<string>) => Project
    readonly loadReference?: (uuid: string) => Promise<ReferenceAudio>
}

export type BeatWindow = { readonly start: number, readonly length: number }

export type HearRequest = {
    readonly bars: Optional<BarRange>
    readonly beats: Optional<BeatWindow>
    readonly stems: ReadonlyArray<string>
    readonly without: ReadonlyArray<string>
    readonly preRoll: int
    readonly reference: Optional<string>
    readonly referenceAt: number
}

export type HearClip = { readonly label: string, readonly channels: ReadonlyArray<Float32Array>, readonly sampleRate: number }

export type MatchedClip = { readonly clip: HearClip, readonly lufs: Optional<number>, readonly gainDb: number }

export namespace HearTool {
    export const Name = "hear"
    export const MaxSeconds = 60
    export const MaxRenderSeconds = 240
    export const MaxPreRoll = 4
    export const DefaultPreRoll = 1

    export const description = "Hear the project: renders bars of the mix, of chosen units alone, or of the mix without some "
        + "units, and attaches the audio. Use it to judge what numbers miss: timbre, groove, phrasing, coherence, perceived "
        + "balance, harshness, transitions. Hear what is there before substantial edits and the result before you call it "
        + "done; use listen to measure (loudness, peaks, spectrum, low end, stereo, masking), images to locate a problem, and "
        + "listen with 'hear' to compare sounds or swaps by ear. Hear short excerpts (4-8 bars, 'beats' for one gesture) "
        + `while iterating, at most ${MaxSeconds} s per call; every result reports the conversation's remaining audio budget. `
        + "Say what you heard apart from what you measured or read. " + AudioClip.Hearing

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
                description: "A window inside 'bars' in quarter notes: 'start' from the first bar's downbeat (0 = downbeat, "
                    + "fractions allowed) and 'length', to hear one gesture, fill or transition.",
                properties: {start: {type: "number", minimum: 0}, length: {type: "number", minimum: 0.25}},
                required: ["start", "length"]
            },
            stems: labelList("Unit labels (as inspect_project lists them) to hear together without the rest: each after its "
                + "effects, volume and pan, summed without the master's devices. Omit for the full mix."),
            without: labelList("Unit labels to take out of the mix (muted, their sends and sinks off) to hear what is left "
                + "(the removal test). Not with 'stems'."),
            preRoll: {
                type: "integer", minimum: 0, maximum: MaxPreRoll,
                description: `Bars rendered before 'bars' and cut off, so compressors, delays, reverbs and voices are settled (default ${DefaultPreRoll}).`
            },
            reference: {
                type: "string",
                description: "'sample:<uuid>' of an imported track (browse kind sample): a second clip of the same length "
                    + "from 'referenceAt', both loudness-matched (the louder one turned down), to compare with by ear."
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

    export const parseArguments = (args: JsonObject): Attempt<HearRequest, string> => {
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
        if (isDefined(reference) && !(typeof reference === "string" && /^(sample:)?[0-9a-f-]{36}$/i.test(reference.trim()))) {
            return Attempts.err("'reference' must be 'sample:<uuid>' (browse kind sample lists the imported samples)")
        }
        if (isDefined(referenceAt) && !(typeof referenceAt === "number" && referenceAt >= 0)) {return Attempts.err("'referenceAt' is seconds >= 0")}
        if (isDefined(referenceAt) && !isDefined(reference)) {return Attempts.err("'referenceAt' needs a 'reference'")}
        return Attempts.ok({
            bars: range, beats: window, stems: stems.result(), without: without.result(),
            preRoll: typeof preRoll === "number" ? preRoll : DefaultPreRoll,
            reference: typeof reference === "string" ? reference.trim().replace(/^sample:/, "") : undefined,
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
    export const matchLoudness = (clips: ReadonlyArray<HearClip>): ReadonlyArray<MatchedClip> => {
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

    export const referenceClip = (audio: ReferenceAudio, atSeconds: number, seconds: number): Attempt<HearClip, string> => {
        const start = Math.round(atSeconds * audio.sampleRate)
        const frames = audio.channels[0]?.length ?? 0
        if (start >= frames) {return Attempts.err(`'referenceAt' ${atSeconds} s is past the end of '${audio.name}' (${round(frames / audio.sampleRate)} s)`)}
        const end = Math.min(frames, start + Math.round(seconds * audio.sampleRate))
        return Attempts.ok({label: audio.name, channels: audio.channels.map(channel => channel.subarray(start, end)), sampleRate: audio.sampleRate})
    }

    export const run = async (deps: HearToolDeps, request: HearRequest, signal?: AbortSignal): Promise<AgentToolResult> => {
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
                + `more than ${MaxSeconds} s; hear fewer bars (4-8 bars of the part in question) or a 'beats' window.`)
        }
        const preRoll = Math.min(request.preRoll, span.bars.from - 1)
        const barCount = span.bars.to - span.bars.from + 1
        if (barSeconds * (barCount + preRoll) / barCount > MaxRenderSeconds) {
            return AgentToolResult.failure(`Rendering bars ${span.bars.from}-${span.bars.to} takes more than ${MaxRenderSeconds} s of audio; pass fewer bars.`)
        }
        const built = without.length > 0 ? tryCatch(() => buildWithout(source, without)) : undefined
        if (built?.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(built.error))}
        const target = built?.status === "success" ? built.value : source
        const rendered = await Promises.tryCatch(render(target,
            {bars: {from: span.bars.from - preRoll, to: span.bars.to}, stems: stems.length > 0 ? stems : "none"}))
        if (target !== source) {target.terminate()}
        if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${AgentJson.errorMessage(rendered.error)}`)}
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
        const project: HearClip = {label: "project", channels, sampleRate: cut.sampleRate}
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
                match: "both clips at the loudness of the quieter one: compare balance, tone and energy, not level"
            } : {}),
            format: AudioClip.format,
            ...(notes.length > 0 ? {notes} : {})
        }
        return AgentToolResult.withAudio(AgentToolResult.json(payload), clips.map(({clip}) => AudioClip.encode(clip.channels, clip.sampleRate)))
    }
}

export const createHearTool = (deps: HearToolDeps): AgentTool => ({
    name: HearTool.Name,
    description: HearTool.description,
    inputSchema: HearTool.inputSchema,
    requires: ["audio"],
    execute: (args: JsonObject, signal?: AbortSignal): Promise<AgentToolResult> => HearTool.parseArguments(args).match({
        err: (message: string) => Promise.resolve(AgentToolResult.failure(message)),
        ok: (request: HearRequest) => HearTool.run(deps, request, signal)
    })
})
