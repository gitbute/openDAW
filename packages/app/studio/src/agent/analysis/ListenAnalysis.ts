import {int, isDefined, Optional} from "@opendaw/lib-std"
import {AudioMetrics} from "@opendaw/lib-dsp"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"
import {AgentRender, AgentRenderStem, FrameWindow} from "@/agent/listen/AgentRender"
import {SoundDescriptors} from "./SoundDescriptors"
import {ChannelRelation, RelateRequest} from "./ChannelRelation"
import {LoudnessDiagnosis} from "./LoudnessDiagnosis"
import {MixDensity} from "./MixDensity"

export type ListenDetail = "summary" | "full"

// perNoteChannel: with a focus window and summary detail, only this channel gets per-note tables
export type AnalyzeOptions = {
    readonly detail: ListenDetail
    readonly perNoteChannel: Optional<string>
    readonly relate?: RelateRequest
}

const DensityNeedsStems = "density needs at least two rendered stems: omit 'stems' (all render while units x seconds fit the stem budget) or pass fewer bars"

const REGIONS: ReadonlyArray<readonly [string, number, number]> = [
    ["sub", 20, 60], ["low", 60, 250], ["lowMid", 250, 2000], ["highMid", 2000, 6000], ["high", 6000, 20000]]

const round = (value: number, digits: int = 1): number => {
    const scale = 10 ** digits
    return Math.round(value * scale) / scale
}

const bandPower = (bands: ReadonlyArray<AudioMetrics.Band>, fromHz: number, toHz: number): number => {
    const power = bands.filter(band => band.centerHz >= fromHz && band.centerHz < toHz)
        .reduce((sum, band) => sum + 10 ** (band.db / 10), 0)
    return power > 1e-12 ? round(10 * Math.log10(power)) : -120
}

const regions = (bands: ReadonlyArray<AudioMetrics.Band>): JsonObject =>
    Object.fromEntries(REGIONS.map(([name, fromHz, toHz]) => [name, bandPower(bands, fromHz, toHz)]))

const loudness = ({integratedLufs, loudnessRangeLu, truePeakDbtp, crestDb, maxShortTermLufs}: AudioMetrics.Loudness): JsonObject =>
    ({lufs: round(integratedLufs), lra: round(loudnessRangeLu), truePeakDbtp: round(truePeakDbtp),
        crestDb: round(crestDb), maxShortTermLufs: round(maxShortTermLufs)})

const perBar = (channels: AudioMetrics.Channels, sampleRate: number, barStartFrames: ReadonlyArray<int>): JsonValue =>
    AudioMetrics.loudnessPerSegment(channels, sampleRate, barStartFrames)
        .map(segment => segment.silent ? null : round(segment.lufs))

// unweighted RMS in dBFS per bar (K-weighting hides the sub, this does not); the last bar runs to musicalEnd
const rmsPerBar = (channels: AudioMetrics.Channels, barStartFrames: ReadonlyArray<int>, musicalEnd: int): JsonValue =>
    barStartFrames.map((start, index) => {
        const end = Math.min(barStartFrames[index + 1] ?? musicalEnd, musicalEnd)
        let sum = 0.0, count = 0
        channels.forEach(channel => {
            for (let frame = start; frame < Math.min(end, channel.length); frame++) {sum += channel[frame] * channel[frame]}
            count += Math.max(0, Math.min(end, channel.length) - start)
        })
        const meanSquare = count > 0 ? sum / count : 0.0
        return meanSquare > 1e-10 ? round(10 * Math.log10(meanSquare)) : null
    })

const musicalEndOf = ({sampleRate, tailSeconds}: AgentRender, frames: int): int => Math.max(0, frames - Math.round(tailSeconds * sampleRate))

/** A rendered channel by label: 'mix' or a stem (case-insensitive). */
const channelOf = ({mix, stems}: AgentRender, label: string): Optional<AudioMetrics.Channels> =>
    label.trim().toLowerCase() === "mix" ? mix
        : stems.find(stem => stem.label.toLowerCase() === label.trim().toLowerCase())?.channels

const relationsOf = (render: AgentRender, request: Optional<RelateRequest>): Optional<JsonValue> => {
    if (!isDefined(request) || request.pairs.length === 0) {return undefined}
    const {sampleRate, barStartFrames, bars, stepSeconds} = render
    const band = request.band ?? ChannelRelation.FullBand
    return request.pairs.map(([first, second]): JsonValue => {
        const firstChannels = channelOf(render, first), secondChannels = channelOf(render, second)
        if (!isDefined(firstChannels) || !isDefined(secondChannels)) {
            return {pair: [first, second], error: `not a rendered channel; channels: mix, ${render.stems.map(stem => stem.label).join(", ")}`}
        }
        const reading = ChannelRelation.read(firstChannels, secondChannels, [first, second], band, sampleRate, barStartFrames,
            bars.from, 4 * stepSeconds * sampleRate)
        return ChannelRelation.summarize(reading, sampleRate)
    })
}

const timing = (onsets: ReadonlyArray<number>, stepSeconds: number): JsonValue => {
    if (onsets.length < 4) {return null}
    const {count, meanAbsDeviationMs, meanDeviationMs, fractionOnGrid, swingEstimate} = AudioMetrics.timing(onsets, stepSeconds)
    return {onsets: count, meanAbsDeviationMs: round(meanAbsDeviationMs), meanDeviationMs: round(meanDeviationMs),
        fractionOn16thGrid: round(fractionOnGrid, 2), swing: isDefined(swingEstimate) ? round(swingEstimate, 2) : null}
}

const stereo = (bands: ReadonlyArray<AudioMetrics.StereoBand>): JsonValue =>
    bands.filter(band => band.db > -90)
        .map(({centerHz, correlation, widthDb}) => ({hz: centerHz, correlation: round(correlation, 2), widthDb: round(widthDb)}))

const warnings = (mix: AudioMetrics.Analysis, stems: ReadonlyArray<AgentRenderStem>): ReadonlyArray<string> => {
    const {truePeakDbtp, silent} = mix.loudness
    const lowCorrelation = mix.stereoBands.filter(band => band.centerHz <= 125 && band.db > -60 && band.correlation < 0.5)
    return [
        ...(silent ? ["mix is silent"] : []),
        ...(truePeakDbtp > -1 ? [`true peak ${round(truePeakDbtp)} dBTP (above -1)`] : []),
        ...(lowCorrelation.length > 0 ? [`low end below 125 Hz is not mono-compatible (correlation < 0.5)`] : []),
        ...stems.filter(stem => stem.silent).map(stem => `stem '${stem.label}' is silent`)
    ]
}

const sound = (label: string, channels: AudioMetrics.Channels, analysis: AudioMetrics.Analysis,
               {sampleRate, stepSeconds, bpm}: AgentRender, window: Optional<FrameWindow>, perNote: boolean): JsonObject => {
    if (isDefined(window)) {
        const cut = channels.map(channel => channel.subarray(window.startFrame, window.endFrame))
        return SoundDescriptors.describe({
            label, channels: cut, sampleRate, notes: SoundDescriptors.detectNotes(cut, sampleRate, stepSeconds),
            bpm, stepSeconds, focused: perNote, offsetSeconds: window.startFrame / sampleRate, loudness: undefined
        })
    }
    return SoundDescriptors.describe({
        label, channels, sampleRate, notes: SoundDescriptors.detectNotes(channels, sampleRate, stepSeconds, analysis.onsets),
        bpm, stepSeconds, focused: perNote, offsetSeconds: 0, loudness: analysis.loudness
    })
}

const isObject = (value: JsonValue): value is JsonObject => isDefined(value) && typeof value === "object" && !Array.isArray(value)

// summary of a stem: every {median, min, max} spread becomes its median
const condense = (value: JsonValue): JsonValue => {
    if (!isObject(value)) {return value}
    const keys = Object.keys(value)
    if (keys.length === 3 && ["median", "min", "max"].every(key => keys.includes(key))) {return value.median}
    return Object.fromEntries(keys.map(key => [key, condense(value[key])]))
}

const barRange = (perBarLufs: JsonValue): JsonObject => {
    const values = Array.isArray(perBarLufs) ? perBarLufs.filter((value): value is number => typeof value === "number") : []
    const silentBars = Array.isArray(perBarLufs) ? perBarLufs.length - values.length : 0
    return {
        lufsPerBarRange: values.length > 0 ? [Math.min(...values), Math.max(...values)] : null,
        ...(silentBars > 0 ? {silentBars} : {})
    }
}

export namespace ListenAnalysis {
    export const loudnessOf = loudness

    export const regionsOf = regions

    export const perBarOf = perBar

    export const rmsPerBarOf = rmsPerBar

    export const channelOfRender = channelOf

    export const DefaultOptions: AnalyzeOptions = {detail: "summary", perNoteChannel: undefined}

    /** With describe: sound descriptors (over the window when zoomed in) per stem, or for the mix when no stems rendered. */
    export const analyze = (render: AgentRender, window?: FrameWindow, describe: boolean = false,
                            {detail, perNoteChannel, relate}: AnalyzeOptions = DefaultOptions): JsonObject => {
        const {sampleRate, mix, stems, barStartFrames, stepSeconds} = render
        const full = detail === "full"
        const perNote = (label: string): boolean => full
            || (isDefined(window) && (!isDefined(perNoteChannel) || perNoteChannel.toLowerCase() === label.toLowerCase()))
        const options = SoundDescriptors.onsetOptions(stepSeconds)
        const mixAnalysis = AudioMetrics.analyse(mix, sampleRate, options)
        const stemAnalyses = stems.map(stem => ({stem, analysis: stem.silent ? null : AudioMetrics.analyse(stem.channels, sampleRate, options)}))
        const masking = stemAnalyses.flatMap((first, index) => stemAnalyses.slice(index + 1).map(second => ({first, second})))
            .flatMap(({first, second}) => {
                if (!isDefined(first.analysis) || !isDefined(second.analysis)) {return []}
                if (AgentRender.related(first.stem, second.stem)) {return []}
                const {score, bands} = AudioMetrics.masking(first.analysis.spectrum, second.analysis.spectrum)
                const worst = [...bands].sort((first, second) => second.score - first.score).slice(0, 3).filter(band => band.score > 0.2)
                return score < 0.35 ? [] : [{pair: [first.stem.label, second.stem.label], score: round(score, 2), bandsHz: worst.map(band => band.centerHz)}]
            })
            .sort((first, second) => second.score - first.score)
            .slice(0, 6)
        const musicalEnd = musicalEndOf(render, AgentRender.frameCount(render))
        const relations = relationsOf(render, relate)
        const diagnosis = LoudnessDiagnosis.diagnose(render)
        const leaves = stemAnalyses.filter(({stem}) => !stems.some(other => other !== stem && other.feeds.includes(stem.label)))
        const buses = stemAnalyses.filter(entry => !leaves.includes(entry)).map(({stem}) => stem.label)
        const measured = leaves.flatMap(({stem, analysis}) => isDefined(analysis) ? [{label: stem.label, channels: stem.channels, onsets: analysis.onsets}] : [])
        const density: JsonObject = measured.length < 2 ? {note: DensityNeedsStems}
            : {
                ...MixDensity.summarize(MixDensity.measure({sampleRate, mix, stems: measured, barStartFrames, musicalEnd, firstBar: render.bars.from, stepSeconds},
                    full ? 1 : MixDensity.spanBarsOf(barStartFrames.length)), full),
                ...(buses.length > 0 ? {busesLeftOut: buses} : {})
            }
        return {
            mix: {
                ...loudness(mixAnalysis.loudness),
                lufsPerBar: perBar(mix, sampleRate, barStartFrames),
                rmsPerBar: rmsPerBar(mix, barStartFrames, musicalEnd),
                lowRmsPerBar: rmsPerBar([ChannelRelation.bandLimit(mix, sampleRate, ChannelRelation.LowBand)], barStartFrames, musicalEnd),
                spectrumRegionsDb: regions(mixAnalysis.spectrum),
                thirdOctaveDb: mixAnalysis.spectrum.map(band => [band.centerHz, round(band.db)]),
                stereoBands: stereo(mixAnalysis.stereoBands),
                timing: timing(mixAnalysis.onsets, stepSeconds),
                ...(describe && stems.length === 0 ? {sound: sound("mix", mix, mixAnalysis, render, window, perNote("mix"))} : {})
            },
            stems: stemAnalyses.map(({stem, analysis}): JsonObject => {
                if (!isDefined(analysis)) {return {label: stem.label, silent: true}}
                const stemBars = perBar(stem.channels, sampleRate, barStartFrames)
                return {
                    label: stem.label,
                    ...loudness(analysis.loudness),
                    activeFraction: round(analysis.loudness.activeFraction, 2),
                    ...(full ? {lufsPerBar: stemBars} : barRange(stemBars)),
                    spectrumRegionsDb: regions(analysis.spectrum),
                    timing: timing(analysis.onsets, stepSeconds),
                    ...(describe ? {sound: perNote(stem.label)
                            ? sound(stem.label, stem.channels, analysis, render, window, true)
                            : condense(sound(stem.label, stem.channels, analysis, render, window, false))} : {})
                }
            }),
            masking,
            density,
            ...(isDefined(relations) ? {relations} : {}),
            ...(isDefined(diagnosis) ? {loudnessDiagnosis: diagnosis} : {}),
            warnings: warnings(mixAnalysis, stems)
        }
    }
}
