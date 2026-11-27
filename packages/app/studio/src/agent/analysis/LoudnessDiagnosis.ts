import {int, isDefined, Optional} from "@opendaw/lib-std"
import type {JsonObject} from "@opendaw/studio-codex"
import {AgentRender, AgentRenderStem} from "@/agent/listen/AgentRender"
import type {ReductionSeries} from "@/agent/listen/DynamicsMeter"
import {MeasureMath} from "./descriptors/dsp/MeasureMath"

export type Driver = { readonly stem: string, readonly share: number }

const ReducingDb = -0.5
const AlignQuanta = 2
const MaxDrivers = 3
const PeakQuantile = 0.99
const QuantumFrames = 128

const {round} = MeasureMath

export namespace LoudnessDiagnosis {
    /** Stems no other rendered stem feeds: the sources of the mix, not the buses summing them. */
    export const sources = (stems: ReadonlyArray<AgentRenderStem>): ReadonlyArray<AgentRenderStem> => stems
        .filter(stem => !stem.silent && !stems.some(other => other !== stem && other.feeds.includes(stem.label)))

    /** Linear sample peak over all channels per quantum. */
    export const quantumPeaks = (channels: ReadonlyArray<Float32Array>, quantumFrames: int, quanta: int): Float32Array => {
        const peaks = new Float32Array(quanta)
        for (const channel of channels) {
            for (let quantum = 0; quantum < quanta; quantum++) {
                const from = quantum * quantumFrames, to = Math.min(channel.length, from + quantumFrames)
                let peak = peaks[quantum]
                for (let index = from; index < to; index++) {
                    const value = Math.abs(channel[index])
                    if (value > peak) {peak = value}
                }
                peaks[quantum] = peak
            }
        }
        return peaks
    }

    // the stem with the loudest peak near each weighted quantum takes its weight
    export const attribute = (weights: Float32Array, stemPeaks: ReadonlyArray<{ readonly label: string, readonly peaks: Float32Array }>): ReadonlyArray<Driver> => {
        const shares = new Map<string, number>()
        let total = 0.0
        for (let quantum = 0; quantum < weights.length; quantum++) {
            const weight = weights[quantum]
            if (!(weight > 0.0)) {continue}
            let best: Optional<string> = undefined, loudest = 0.0
            for (const {label, peaks} of stemPeaks) {
                for (let near = Math.max(0, quantum - AlignQuanta); near <= Math.min(peaks.length - 1, quantum + AlignQuanta); near++) {
                    if (peaks[near] > loudest) {
                        loudest = peaks[near]
                        best = label
                    }
                }
            }
            if (!isDefined(best)) {continue}
            shares.set(best, (shares.get(best) ?? 0.0) + weight)
            total += weight
        }
        if (total <= 0.0) {return []}
        return Array.from(shares.entries())
            .map(([stem, weight]) => ({stem, share: Math.round(weight / total * 100) / 100}))
            .sort((first, second) => second.share - first.share)
            .slice(0, MaxDrivers)
    }

    const isLimiter = ({kind}: ReductionSeries): boolean => kind === "Maximizer" || kind === "Limiter"

    const limiterOf = (reductions: ReadonlyArray<ReductionSeries>): Optional<ReductionSeries> =>
        reductions.findLast(series => isLimiter(series) && series.unit === "Master")
        ?? reductions.find(series => isLimiter(series))
        ?? reductions.find(series => series.unit === "Master")

    const verdictOf = (drivers: ReadonlyArray<Driver>, subject: string): string => {
        const [first] = drivers
        if (!isDefined(first)) {return ""}
        return first.share >= 0.5
            ? `'${first.stem}' peaks carry ${Math.round(first.share * 100)}% of ${subject}: it limits the loudness; tame its transients (shorter click, clipper or transient shaper on it) before pushing the limiter`
            : `${subject} is spread over ${drivers.map(({stem}) => `'${stem}'`).join(", ")}: no single stem limits the loudness`
    }

    /** What drives the limiter (or, without a metered one, the mix peaks), attributed to the isolated stems. */
    export const diagnose = (render: AgentRender): Optional<JsonObject> => {
        const stems = sources(render.stems)
        if (stems.length < 2) {return undefined}
        const limiter = limiterOf(render.reductions ?? [])
        if (isDefined(limiter)) {
            const {quantumFrames, reductionDb} = limiter
            const weights = reductionDb.map(value => Number.isFinite(value) && value < ReducingDb ? -value : 0.0)
            const peaks = stems.map(stem => ({label: stem.label, peaks: quantumPeaks(stem.channels, quantumFrames, reductionDb.length)}))
            const drivers = attribute(weights, peaks)
            if (drivers.length === 0) {return {limiter: `${limiter.unit} ${limiter.device}`, note: "the limiter does not reduce"}}
            const reducing = weights.filter(weight => weight > 0.0).length
            return {
                limiter: `${limiter.unit} ${limiter.device}`,
                reducingShare: round(reducing / Math.max(1, weights.length), 2),
                drivenBy: drivers.map(({stem, share}) => ({stem, share})),
                verdict: verdictOf(drivers, "the gain reduction")
            }
        }
        const quanta = Math.ceil(AgentRender.frameCount(render) / QuantumFrames)
        const mixPeaks = quantumPeaks(render.mix, QuantumFrames, quanta)
        const threshold = MeasureMath.percentile(MeasureMath.sorted(mixPeaks), PeakQuantile)
        if (!(threshold > 0.0)) {return undefined}
        const weights = mixPeaks.map(peak => peak >= threshold ? peak : 0.0)
        const drivers = attribute(weights, stems.map(stem => ({label: stem.label, peaks: quantumPeaks(stem.channels, QuantumFrames, quanta)})))
        if (drivers.length === 0) {return undefined}
        return {
            basis: "the loudest 1% of the mix (no metered limiter)",
            drivenBy: drivers.map(({stem, share}) => ({stem, share})),
            verdict: verdictOf(drivers, "the mix peaks")
        }
    }
}
