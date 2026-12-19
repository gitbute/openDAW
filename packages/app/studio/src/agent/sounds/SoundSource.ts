import {AudioClip} from "@/agent/listen/AudioClip"
import {RenderDeadline} from "@/agent/listen/RenderDeadline"
import {PreviewSequence} from "./PreviewSequence"
import {Attempt, Attempts, int, isDefined, Nullable, Option, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {AudioMetrics, dbToGain, hzToMidi} from "@opendaw/lib-dsp"
import {Promises} from "@opendaw/lib-runtime"
import type {JsonObject} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {ScriptHostProtocol} from "@opendaw/studio-scripting"
import type {ProjectEnv} from "@opendaw/studio-core"
import {AgentRender, FrameWindow} from "@/agent/listen/AgentRender"
import {AgentRenderEngine, AgentRenderer} from "@/agent/listen/AgentRenderer"
import {ListenFocus} from "@/agent/listen/ListenFocus"
import type {ListenView} from "@/agent/listen/ListenViews"
import {ListenFields} from "@/agent/listen/ListenFields"
import {SoundDescriptors} from "@/agent/analysis/SoundDescriptors"
import {ListenAnalysis, ListenDetail} from "@/agent/analysis/ListenAnalysis"
import type {SoundNote} from "@/agent/analysis/SoundTarget"
import {SoundSandbox} from "./SoundSandbox"
import {PhraseNote, SoundPreviewRequest, SoundPreviewSpec, SoundVariation} from "./SoundPreviewSpec"

/** What listen needs to render sounds in throwaway sandbox projects. */
export type SoundSourceDeps = {
    readonly host: ScriptHostProtocol
    readonly env: Provider<ProjectEnv>
    readonly engine?: AgentRenderEngine
    readonly signal?: AbortSignal
}

export type SoundListenOptions = {
    readonly views: ReadonlyArray<ListenView>
    readonly focus: Optional<ListenFocus>
    readonly supportsImages: boolean
    readonly detail?: ListenDetail
    // attach each variation's audio at matched loudness
    readonly audio?: boolean
    readonly preview?: JsonObject
}

export type SoundPreviewOutcome = {
    readonly label: string
    readonly render: Optional<AgentRender>
    readonly error: Optional<string>
    readonly deviceErrors: ReadonlyArray<string>
    readonly warnings: ReadonlyArray<string>
    // wall time of its offline render, a rough CPU figure for its devices
    readonly seconds: number
}

type Measured = {
    readonly outcome: SoundPreviewOutcome
    readonly render: AgentRender
    readonly analysis: AudioMetrics.Analysis
    readonly nonFinite: int
    readonly silent: boolean
}

export namespace SoundSource {
    export const TailSeconds = 1.0

    /** The requested notes in frames: one note per distinct start (a chord is one note, its lowest pitch), running to the next start. */
    export const notesOf = (notes: ReadonlyArray<PhraseNote>, bpm: number, sampleRate: number, totalFrames: int): ReadonlyArray<SoundNote> => {
        const stepFrames = 60.0 / bpm / 4.0 * sampleRate
        const sorted = [...notes].sort((first, second) => first.position - second.position || first.pitch - second.pitch)
        const starts = sorted.filter((note, index) => index === 0 || note.position !== sorted[index - 1].position)
        return starts.map((note, index) => {
            const startFrame = Math.min(totalFrames, Math.round(note.position * stepFrames))
            const next = index + 1 < starts.length ? Math.round(starts[index + 1].position * stepFrames) : totalFrames
            const held = sorted.filter(other => other.position === note.position)
                .reduce((longest, other) => Math.max(longest, other.duration), 0)
            return {
                index: index + 1, startFrame, endFrame: Math.max(startFrame + 1, Math.min(totalFrames, next)),
                offFrame: Math.min(totalFrames, Math.round((note.position + held) * stepFrames)), pitch: note.pitch
            }
        })
    }

    export const round = (value: number, digits: int = 1): Nullable<number> => {
        if (!Number.isFinite(value)) {return null}
        const scale = 10 ** digits
        return Math.round(value * scale) / scale
    }

    export const countNonFinite = (channels: ReadonlyArray<Float32Array>): int =>
        channels.reduce((count, channel) => count + channel.reduce((sum, sample) => Number.isFinite(sample) ? sum : sum + 1, 0), 0)

    export const sanitize = (channels: ReadonlyArray<Float32Array>): ReadonlyArray<Float32Array> =>
        channels.map(channel => channel.map(sample => Number.isFinite(sample) ? sample : 0.0))

    export const scale = (channels: ReadonlyArray<Float32Array>, gain: number): ReadonlyArray<Float32Array> =>
        channels.map(channel => channel.map(sample => sample * gain))

    const tailRmsDb = ({mix, sampleRate, tailSeconds}: AgentRender): Nullable<number> => {
        const frames = Math.round(tailSeconds * sampleRate)
        if (frames <= 0 || mix.length === 0) {return null}
        const start = Math.max(0, mix[0].length - frames)
        let sum = 0.0
        mix.forEach(channel => {
            for (let index = start; index < channel.length; index++) {sum += channel[index] * channel[index]}
        })
        const meanSquare = sum / (frames * mix.length)
        return meanSquare > 1e-12 ? round(10 * Math.log10(meanSquare)) : null
    }

    export const splitWarnings = (warnings: ReadonlyArray<string>): { deviceErrors: ReadonlyArray<string>, warnings: ReadonlyArray<string> } => {
        const isDevice = (warning: string): boolean =>
            warning.startsWith(`${SoundSandbox.UnitLabel}: `) || warning.startsWith("Master: ") || warning.startsWith("device ")
        return {deviceErrors: warnings.filter(isDevice), warnings: warnings.filter(warning => !isDevice(warning))}
    }

    export const measure = (outcome: SoundPreviewOutcome): Option<Measured> => {
        const {render} = outcome
        if (!isDefined(render)) {return Option.None}
        const nonFinite = countNonFinite(render.mix)
        const mix = nonFinite > 0 ? sanitize(render.mix) : render.mix
        const clean: AgentRender = nonFinite > 0 ? {...render, mix} : render
        const analysis = AudioMetrics.analyse(mix, render.sampleRate)
        return Option.wrap({outcome, render: clean, analysis, nonFinite, silent: AgentRender.isSilent(mix) || analysis.loudness.silent})
    }

    export const referenceOf = (measured: ReadonlyArray<Measured>): Option<Measured> => Option.wrap(
        measured.filter(entry => !entry.silent && Number.isFinite(entry.analysis.loudness.integratedLufs))
            .reduce<Optional<Measured>>((quietest, entry) => !isDefined(quietest)
            || entry.analysis.loudness.integratedLufs < quietest.analysis.loudness.integratedLufs ? entry : quietest, undefined))

    export const gainToMatch = (entry: Measured, reference: Option<Measured>): Nullable<number> => entry.silent ? null
        : reference.mapOr(({analysis}) => round(analysis.loudness.integratedLufs - entry.analysis.loudness.integratedLufs), null)

    export const summarize = (entry: Measured, reference: Option<Measured>): JsonObject => {
        const {outcome: {label, deviceErrors, warnings}, render, analysis: {loudness, spectrum}, nonFinite, silent} = entry
        return {
            label,
            silent,
            ...ListenAnalysis.loudnessOf(loudness),
            ...(silent ? {lufs: null} : {}),
            gainToMatchDb: gainToMatch(entry, reference),
            lufsPerBar: ListenAnalysis.perBarOf(render.mix, render.sampleRate, render.barStartFrames),
            tailRmsDb: tailRmsDb(render),
            ...((render.dynamics ?? []).length > 0 ? {dynamics: [...(render.dynamics ?? [])]} : {}),
            spectrumRegionsDb: ListenAnalysis.regionsOf(spectrum),
            ...(nonFinite > 0 ? {nonFiniteSamples: nonFinite} : {}),
            ...(deviceErrors.length > 0 ? {deviceErrors: [...deviceErrors]} : {}),
            ...(warnings.length > 0 ? {warnings: [...warnings]} : {})
        }
    }

    export const QuietLufs = -30

    // a preset that plays octaves away from the notes or very quietly misleads a comparison; say so
    export const hintsOf = (sound: JsonObject, notes: ReadonlyArray<PhraseNote>, loudness: AudioMetrics.Loudness,
                            silent: boolean, pitched: boolean = true): ReadonlyArray<string> => {
        if (silent) {return []}
        const hints: Array<string> = []
        const {pitch} = sound
        const chords = notes.some((note, index) => notes.some((other, at) => at !== index && other.position === note.position))
        const hz = pitched && !chords && AgentJson.isJsonObject(pitch) ? pitch.hz : undefined
        const sorted = notes.map(note => note.pitch).sort((first, second) => first - second)
        const requested = sorted.at(sorted.length >> 1)
        if (typeof hz === "number" && Number.isFinite(hz) && isDefined(requested)) {
            const semitones = Math.round(hzToMidi(hz) - requested)
            const octaves = Math.round(semitones / 12)
            if (Math.abs(octaves) >= 1 && Math.abs(semitones - octaves * 12) <= 2) {
                hints.push(`plays ${Math.abs(octaves)} octave${Math.abs(octaves) === 1 ? "" : "s"} ${octaves < 0 ? "below" : "above"} the notes (pitch.hz vs MIDI ${requested})`)
            }
        }
        if (loudness.integratedLufs < QuietLufs) {
            hints.push(`quiet (${round(loudness.integratedLufs)} LUFS)`)
        }
        return hints
    }

    export const failed = ({label, error, deviceErrors}: SoundPreviewOutcome): JsonObject =>
        ({label, error: error ?? "not rendered", ...(deviceErrors.length > 0 ? {deviceErrors: [...deviceErrors]} : {})})

    const renderVariation = async ({host, env, engine, signal}: SoundSourceDeps, {label, sound, effects}: SoundVariation,
                                   request: SoundPreviewRequest): Promise<SoundPreviewOutcome> => {
        const {notes, bpm, bars} = request
        const timer = {started: performance.now()}
        const elapsed = (): number => (performance.now() - timer.started) / 1000
        const failure = (error: string, deviceErrors: ReadonlyArray<string> = []): SoundPreviewOutcome =>
            ({label, render: undefined, error, deviceErrors, warnings: [], seconds: elapsed()})
        const setupWarnings: Array<string> = []
        const built = await Promises.tryCatch(SoundSandbox.build(host, env(), {sound, effects, notes, bpm, bars}, setupWarnings))
        if (built.status === "rejected") {return failure(`Setup failed: ${SoundSandbox.describeError(built.error)}`)}
        const project = built.value
        if (signal?.aborted) {
            project.terminate()
            signal.throwIfAborted()
        }
        const scriptErrors = SoundSandbox.scriptErrors(project)
        if (scriptErrors.length > 0) {
            project.terminate()
            return failure(scriptErrors.join("; "))
        }
        timer.started = performance.now()
        const rendered = await Promises.tryCatch(AgentRenderer.render(project,
            {bars: {from: 1, to: bars}, stems: "none", tailSeconds: TailSeconds}, signal,
            {engine: engine ?? AgentRenderer.offlineEngine}))
        project.terminate()
        if (rendered.status === "rejected") {return failure(`Render failed: ${SoundSandbox.describeError(rendered.error)}`)}
        const {deviceErrors, warnings} = splitWarnings(rendered.value.warnings)
        return {label, render: rendered.value, error: undefined, deviceErrors, warnings: [...setupWarnings, ...warnings], seconds: elapsed()}
    }

    export const sameAudio = (left: ReadonlyArray<Float32Array>, right: ReadonlyArray<Float32Array>): boolean =>
        left.length === right.length && left.every((channel, index) => {
            const other = right[index]
            return channel.length === other.length && channel.every((sample, frame) => sample === other[frame])
        })

    // variations that set the same thing, or whose changes did not change a sample, compare nothing
    export const identicalNotes = (variations: ReadonlyArray<SoundVariation>,
                                   outcomes: ReadonlyArray<SoundPreviewOutcome>): ReadonlyArray<string> => {
        const specified = SoundPreviewSpec.identicalPairs(variations)
        const isSpecified = (left: string, right: string): boolean =>
            specified.some(([first, second]) => first === left && second === right)
        const rendered = outcomes.flatMap((outcome, index) => outcomes.slice(index + 1)
            .filter(other => isDefined(outcome.render) && isDefined(other.render) && !isSpecified(outcome.label, other.label)
                && sameAudio(outcome.render.mix, other.render.mix))
            .map(other => [outcome.label, other.label]))
        return [
            ...specified.map(([left, right]) => `variations '${left}' and '${right}' are identical (same sound and effects)`),
            ...rendered.map(([left, right]) => `variations '${left}' and '${right}' rendered the same audio`)
        ]
    }

    type Zoom = { readonly window: Optional<FrameWindow>, readonly notes: ReadonlyArray<SoundNote> }

    const zoomOf = (render: AgentRender, notes: ReadonlyArray<SoundNote>, focus: Optional<ListenFocus>): Attempt<Zoom, string> => {
        if (!isDefined(focus)) {return Attempts.ok({window: undefined, notes})}
        return ListenFocus.window(focus, notes, AgentRender.frameCount(render), render.sampleRate)
            .map(window => ({window, notes: ListenFocus.notesIn(notes, window)}))
    }

    export const listen = async (deps: SoundSourceDeps, request: SoundPreviewRequest,
                                 {views, focus, supportsImages, detail, audio, preview}: SoundListenOptions): Promise<AgentToolResult> => {
        const startTime = performance.now()
        const listSamples = Promises.memoizeAsync(() => deps.host.listSamples())
        const batch = {...deps, host: {...deps.host, listSamples}}
        const tasks = request.variations.map(variation => async (): Promise<SoundPreviewOutcome> => {
            deps.signal?.throwIfAborted()
            if (!isDefined(preview)) {return renderVariation(batch, variation, request)}
            const result = await Promises.tryCatch(RenderDeadline.run(40, deps.signal, signal =>
                renderVariation({...batch, signal}, variation, request)))
            deps.signal?.throwIfAborted()
            return result.status === "resolved" ? result.value : {
                label: variation.label, render: undefined, error: AgentJson.errorMessage(result.error),
                deviceErrors: [], warnings: [], seconds: 0
            }
        })
        const outcomes = await Promises.sequentialAll(tasks)
        const renderSeconds = (performance.now() - startTime) / 1000
        const measured = outcomes.map(outcome => tryCatch(() => measure(outcome)))
        const reference = referenceOf(measured.flatMap(entry => entry.status === "success" ? entry.value.mapOr(value => [value], []) : []))
        const images: Array<string> = []
        const clips: Array<string> = []
        const sequence: Array<Float32Array> = []
        const clipSeconds: Array<number> = []
        const notes: Array<string> = [...identicalNotes(request.variations, outcomes)]
        if (views.length > 0 && !supportsImages) {notes.push("Views skipped because image output is unavailable.")}
        const variations: Array<JsonObject> = []
        let focusInfo: Optional<JsonObject> = undefined
        for (const [index, outcome] of outcomes.entries()) {
            deps.signal?.throwIfAborted()
            const attempt = measured[index]
            if (attempt.status === "failure") {
                variations.push(failed({...outcome, error: "Analysis failed: " + AgentJson.errorMessage(attempt.error)}))
                continue
            }
            const optEntry = attempt.value
            if (optEntry.isEmpty()) {
                variations.push(failed(outcome))
                continue
            }
            const entry = optEntry.unwrap("optEntry")
            const {render} = entry
            const allNotes = notesOf(request.notes, request.bpm, render.sampleRate, AgentRender.frameCount(render))
            const zoom = zoomOf(render, allNotes, focus)
            if (zoom.isFailure()) {return AgentToolResult.failure(zoom.failureReason())}
            const {window, notes: zoomedNotes} = zoom.result()
            const zoomed = isDefined(window) ? AgentRender.crop(render, window) : render
            if (isDefined(window) && isDefined(focus)) {focusInfo = ListenFocus.describe(focus, window, render.sampleRate)}
            const sound = SoundDescriptors.describe({
                label: outcome.label, channels: zoomed.mix, sampleRate: render.sampleRate, notes: zoomedNotes,
                bpm: request.bpm, stepSeconds: render.stepSeconds, focused: isDefined(window) || detail === "full",
                offsetSeconds: isDefined(window) ? window.startFrame / render.sampleRate : 0,
                loudness: isDefined(window) ? undefined : entry.analysis.loudness
            })
            const hints = hintsOf(sound, request.notes, entry.analysis.loudness, entry.silent,
                !SoundPreviewSpec.isSample(request.variations[index].sound.device))
            const compact = audio === true && detail !== "full" && !isDefined(focus)
            const summary = {
                ...summarize(entry, reference), ...(isDefined(preview) ? {descriptors: sound} : compact ? {} : {sound}),
                ...(hints.length > 0 ? {hints} : {}),
                renderSeconds: round(outcome.seconds, 2)
            }
            const drawn = views.length > 0 && supportsImages && !entry.silent
            const seconds = AgentRender.frameCount(zoomed) / zoomed.sampleRate
            const fits = clipSeconds.reduce((sum, value) => sum + value, seconds) <= AudioClip.MaxSecondsPerCall
            if (audio === true && !entry.silent && !fits) {notes.push(`'${outcome.label}' has no audio: the clips would exceed ${AudioClip.MaxSecondsPerCall} s.`)}
            const heard = audio === true && !entry.silent && fits
            if (heard) {clipSeconds.push(seconds)}
            if (!drawn && !heard) {
                variations.push(summary)
                continue
            }
            const gain = gainToMatch(entry, reference) ?? 0.0
            const matched: AgentRender = {...zoomed, mix: scale(zoomed.mix, dbToGain(gain))}
            const clip = !heard ? undefined : isDefined(preview) ? PreviewSequence.append(sequence, matched)
                : clips.push(AudioClip.encode(matched.mix, matched.sampleRate)) - 1
            const indices: Array<int> = []
            for (const view of drawn ? views : []) {
                const image = await Promises.tryCatch(view.render({
                    render: matched, notes: zoomedNotes, compact: true, title: `${outcome.label} (${gain.toFixed(1)} dB)`
                }))
                if (image.status === "resolved") {
                    indices.push(images.length)
                    images.push(image.value)
                } else {
                    notes.push(`View '${view.key}' of '${outcome.label}' failed: ${SoundSandbox.describeError(image.error)}`)
                }
            }
            variations.push({...summary, ...(indices.length > 0 ? {images: indices} : {}), ...(isDefined(clip) ? {audio: clip} : {})})
        }
        if (sequence.length > 0) {
            clips.push(PreviewSequence.encode(sequence))
            notes.push(`One matched clip in candidate order. Each audio range is in seconds. ${AudioClip.Hearing}`)
        } else if (clips.length > 0) {notes.push(`audio: one clip per sounding variation at matched loudness. ${AudioClip.Hearing}`)}
        const payload: JsonObject = {
            ...(isDefined(preview) ? PreviewSequence.controlHints(request.variations) : {}),
            ...ListenFields.takes(variations),
            setup: {
                bpm: request.bpm, bars: request.bars, tailSeconds: TailSeconds,
                notes: request.notes.length, ...(isDefined(request.pattern) ? {pattern: request.pattern} : {})
            },
            ...(isDefined(focusInfo) ? {focus: focusInfo} : {}),
            loudnessMatch: reference.mapOr(({outcome: {label}, analysis: {loudness}}) => ({
                reference: label, referenceLufs: round(loudness.integratedLufs),
                note: "gainToMatchDb brings each variation to the quietest one; views are drawn at matched loudness"
            }), null),
            ...(isDefined(preview) ? {
                ...preview, candidates: variations.map((entry, index) => PreviewSequence.candidate(request.variations[index], entry))
            } : {variations}),
            renderSeconds: Math.round(renderSeconds * 100) / 100,
            ...(notes.length > 0 ? {notes} : {})
        }
        const result = AgentToolResult.json(ListenFields.withLegends(payload))
        if (measured.every(entry => entry.status === "failure" || entry.value.isEmpty())) {return {...result, ok: false}}
        return AgentToolResult.withAudio(AgentToolResult.withImages(result, images), clips)
    }
}
