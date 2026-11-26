import {int, isDefined, Nullable, Optional} from "@opendaw/lib-std"
import {AudioMetrics, BiquadCoeff, BiquadMono} from "@opendaw/lib-dsp"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"
import {MeasureMath} from "./descriptors/dsp/MeasureMath"

/** Low and high edge in Hz. */
export type Band = readonly [number, number]

export type ChannelPair = readonly [string, string]

export type RelateRequest = { readonly pairs: ReadonlyArray<ChannelPair>, readonly band: Optional<Band> }

export type BandSignals = { readonly first: Float32Array, readonly second: Float32Array, readonly hopFrames: int }

/** One hit of the first channel and how the second one follows it. */
export type RelationHit = {
    readonly frame: int
    readonly bar: int
    readonly beat: number
    readonly peakFrame: int
    readonly tailEndFrame: int
    readonly tailCut: boolean
    readonly onsetFrame: Optional<int>
    readonly gapMs: Nullable<number>
    readonly sharedDb: Nullable<number>
    readonly sumDb: Nullable<number>
    readonly duckDb: Nullable<number>
}

export type RelationReading = { readonly pair: ChannelPair, readonly band: Band, readonly signals: BandSignals, readonly hits: ReadonlyArray<RelationHit> }

const EnvelopeMs = 12
const HopMs = 1
const HitFloorDb = 30
const OnsetDb = 12
const MinSumMs = 3
const MaxWorst = 3
const MinDipDb = 6
const AttackDb = 6

// Two channels in time: hits of the first, its tail end, the second's onset after it, gap or overlap, shared energy, phase
export namespace ChannelRelation {
    export const FullBand: Band = [20, 20000]
    export const LowBand: Band = [30, 120]
    export const TailDb = 20
    export const MaxPairs = 4

    /** Mono and band-limited, filtered forward and backward so it keeps the timing (no group delay). */
    export const bandLimit = (channels: AudioMetrics.Channels, sampleRate: number, [lowHz, highHz]: Band): Float32Array => {
        const mono = MeasureMath.mono(channels)
        const stages = [
            ...(lowHz > FullBand[0] ? [new BiquadCoeff().setHighpassParams(lowHz / sampleRate)] : []),
            ...(highHz < Math.min(FullBand[1], 0.45 * sampleRate) ? [new BiquadCoeff().setLowpassParams(highHz / sampleRate)] : [])
        ]
        if (stages.length === 0) {return mono}
        const pass = (): void => stages.forEach(coeff => new BiquadMono().process(coeff, mono, mono, 0, mono.length))
        pass()
        mono.reverse()
        pass()
        return mono.reverse()
    }

    /** Peak-hold amplitude per hop over a centred window (long enough to bridge a 30 Hz half cycle). */
    export const envelope = (signal: Float32Array, sampleRate: number, hopFrames: int): Float32Array => {
        const count = Math.ceil(signal.length / hopFrames)
        const reach = Math.round(EnvelopeMs / 2000 * sampleRate)
        const result = new Float32Array(count)
        for (let hop = 0; hop < count; hop++) {
            const center = hop * hopFrames
            let peak = 0.0
            for (let index = Math.max(0, center - reach); index < Math.min(signal.length, center + reach); index++) {
                const value = Math.abs(signal[index])
                if (value > peak) {peak = value}
            }
            result[hop] = peak
        }
        return result
    }

    export const envelopeDb = (signal: Float32Array, sampleRate: number, hopFrames: int): Float32Array =>
        envelope(signal, sampleRate, hopFrames).map(value => MeasureMath.amplitudeDb(value))

    export const hopFramesOf = (sampleRate: number): int => Math.max(1, Math.round(HopMs / 1000 * sampleRate))

    export const signalsOf = (first: AudioMetrics.Channels, second: AudioMetrics.Channels, sampleRate: number, band: Band): BandSignals =>
        ({first: bandLimit(first, sampleRate, band), second: bandLimit(second, sampleRate, band), hopFrames: hopFramesOf(sampleRate)})

    /** Local maxima at least minHops apart and after a dip, within HitFloorDb of the loudest. */
    export const peaksOf = (envelope: Float32Array, minHops: int): ReadonlyArray<int> => {
        const loudest = envelope.reduce((max, value) => Math.max(max, value), MeasureMath.FloorDb)
        const floor = loudest - HitFloorDb
        const peaks: Array<int> = []
        let lowest = Number.POSITIVE_INFINITY
        for (let hop = 1; hop < envelope.length - 1; hop++) {
            const value = envelope[hop]
            lowest = Math.min(lowest, value)
            if (value < floor || value < envelope[hop - 1] || value < envelope[hop + 1]) {continue}
            const last = peaks.at(-1)
            if (isDefined(last) && (hop - last < minHops || lowest > value - MinDipDb)) {
                if (value > envelope[last] && hop - last < minHops) {peaks[peaks.length - 1] = hop}
                continue
            }
            peaks.push(hop)
            lowest = value
        }
        return peaks
    }

    const energy = (signal: Float32Array, from: int, to: int): number => {
        let sum = 0.0
        for (let index = from; index < to; index++) {sum += signal[index] * signal[index]}
        return sum
    }

    export const locate = (frame: int, barStartFrames: ReadonlyArray<int>, firstBar: int, beatFrames: number): { bar: int, beat: number } => {
        let index = 0
        while (index + 1 < barStartFrames.length && barStartFrames[index + 1] <= frame) {index++}
        const start = barStartFrames[index] ?? 0
        return {bar: firstBar + index, beat: 1 + Math.floor(Math.max(0, frame - start) / beatFrames * 4) / 4}
    }

    /** One reading per hit of the first channel (hits at least half a beat apart). */
    export const measure = (signals: BandSignals, sampleRate: number, barStartFrames: ReadonlyArray<int>, firstBar: int,
                            beatFrames: number): ReadonlyArray<RelationHit> => {
        const {first, second, hopFrames} = signals
        const firstEnv = envelopeDb(first, sampleRate, hopFrames)
        const secondEnv = envelopeDb(second, sampleRate, hopFrames)
        const reach = Math.round(EnvelopeMs / 2 / HopMs)
        // the window sees an attack before it happens; its -6 dB point lies about two thirds of the reach early
        const lead = Math.round(reach * 2 / 3)
        const toMs = (hops: number): number => hops * hopFrames / sampleRate * 1000
        const peaks = peaksOf(firstEnv, Math.max(1, Math.round(beatFrames * 0.5 / hopFrames)))
        const riseStart = (peak: int, floor: int): int => {
            let hop = peak
            while (hop > floor && firstEnv[hop - 1] > firstEnv[peak] - AttackDb && firstEnv[hop - 1] <= firstEnv[hop]) {hop--}
            return hop
        }
        return peaks.map((peak, index): RelationHit => {
            const firstPeak = firstEnv[peak]
            const start = Math.min(peak, riseStart(peak, peaks[index - 1] ?? 0) + lead)
            const nextPeak = peaks[index + 1]
            const end = isDefined(nextPeak) ? Math.min(nextPeak, riseStart(nextPeak, peak) + lead) : firstEnv.length
            let fall = peak
            while (fall < end && firstEnv[fall] > firstPeak - TailDb) {fall++}
            const tailCut = fall >= end
            const tail = tailCut ? end : Math.max(peak, fall - reach)
            let secondPeak = MeasureMath.FloorDb
            for (let hop = start; hop < end; hop++) {secondPeak = Math.max(secondPeak, secondEnv[hop])}
            const audible = secondPeak > MeasureMath.FloorDb + 10
            const onsetLevel = secondPeak - OnsetDb
            let onset: Optional<int> = undefined
            if (audible) {
                if (secondEnv[peak] >= onsetLevel) {
                    onset = start
                } else {
                    for (let hop = peak + 1; hop < end; hop++) {
                        if (secondEnv[hop] >= onsetLevel) {
                            onset = Math.min(end - 1, hop + reach)
                            break
                        }
                    }
                }
            }
            let shared = 0.0, total = 0.0
            for (let hop = start; hop < end; hop++) {
                const firstPower = 10 ** (firstEnv[hop] / 10), secondPower = 10 ** (secondEnv[hop] / 10)
                shared += Math.min(firstPower, secondPower)
                total += firstPower + secondPower
            }
            let sumDb: Nullable<number> = null
            if (isDefined(onset) && toMs(tail - onset) >= MinSumMs) {
                const from = Math.max(start, onset) * hopFrames, to = Math.min(first.length, tail * hopFrames)
                let both = 0.0
                for (let frame = from; frame < to; frame++) {
                    const sum = first[frame] + second[frame]
                    both += sum * sum
                }
                const parts = energy(first, from, to) + energy(second, from, to)
                sumDb = parts > 1e-12 ? 10 * Math.log10(Math.max(both, 1e-20) / parts) : null
            }
            const frame = start * hopFrames
            const {bar, beat} = locate(frame, barStartFrames, firstBar, beatFrames)
            return {
                frame, bar, beat, peakFrame: peak * hopFrames, tailEndFrame: tail * hopFrames, tailCut,
                onsetFrame: isDefined(onset) ? onset * hopFrames : undefined,
                gapMs: isDefined(onset) ? toMs(onset - tail) : null,
                sharedDb: audible && total > 0.0 ? 10 * Math.log10(Math.max(shared, 1e-20) / total) : null,
                sumDb,
                duckDb: audible ? secondEnv[peak] - secondPeak : null
            }
        })
    }

    export const read = (first: AudioMetrics.Channels, second: AudioMetrics.Channels, pair: ChannelPair, band: Band,
                         sampleRate: number, barStartFrames: ReadonlyArray<int>, firstBar: int, beatFrames: number): RelationReading => {
        const signals = signalsOf(first, second, sampleRate, band)
        return {pair, band, signals, hits: measure(signals, sampleRate, barStartFrames, firstBar, beatFrames)}
    }

    const {round} = MeasureMath

    // the deepest overlap first, then the deepest cancellation
    export const worst = (hits: ReadonlyArray<RelationHit>, count: int = MaxWorst): ReadonlyArray<RelationHit> =>
        [...hits].filter(hit => (hit.gapMs ?? 0) < 0 || (hit.sumDb ?? 0) < -1)
            .sort((first, second) => (first.gapMs ?? 0) - (second.gapMs ?? 0) || (first.sumDb ?? 0) - (second.sumDb ?? 0))
            .slice(0, count)

    export const bandLabel = ([lowHz, highHz]: Band): string =>
        lowHz <= FullBand[0] && highHz >= FullBand[1] ? "full" : `${lowHz}-${highHz} Hz`

    export const summarize = ({pair: [first, second], band, hits}: RelationReading, sampleRate: number): JsonObject => {
        const head = {pair: [first, second], band: bandLabel(band)}
        if (hits.length === 0) {return {...head, hits: 0, note: `no hits found in '${first}'`}}
        const toMs = (frames: number): number => frames / sampleRate * 1000
        const followed = hits.filter(hit => isDefined(hit.gapMs))
        const sums = hits.map(hit => hit.sumDb).filter((value): value is number => isDefined(value))
        const cut = hits.filter(hit => hit.tailCut).length
        return MeasureMath.compact({
            ...head, hits: hits.length,
            tailMs: MeasureMath.medianOf(hits.map(hit => toMs(hit.tailEndFrame - hit.frame)), 0),
            tailRunsIntoNextHit: cut > 0 ? cut : undefined,
            onsetMs: followed.length > 0 ? MeasureMath.medianOf(followed.map(hit => toMs((hit.onsetFrame ?? hit.frame) - hit.frame)), 0) : null,
            gapMs: followed.length > 0 ? MeasureMath.spread(followed.map(hit => hit.gapMs), 0) : null,
            overlapping: followed.filter(hit => (hit.gapMs ?? 0) < 0).length,
            sharedDb: MeasureMath.medianOf(hits.map(hit => hit.sharedDb), 1),
            sumDb: sums.length > 0 ? MeasureMath.spread(sums, 1) : undefined,
            duckDb: MeasureMath.medianOf(hits.map(hit => hit.duckDb), 1),
            hitsWithoutSecond: hits.length > followed.length ? hits.length - followed.length : undefined,
            worst: worst(hits).map((hit): JsonValue => MeasureMath.compact({
                at: `${hit.bar}.${round(hit.beat, 2)}`, gapMs: round(hit.gapMs, 0), sumDb: round(hit.sumDb, 1)
            }))
        })
    }

    export const Legend = "relations (per 'relate' pair [first, second] in 'band', default full): hits are the first channel's"
        + ` peaks; tailMs from a hit until the first falls ${TailDb} dB below its peak; onsetMs from the hit to the second rising`
        + ` within ${OnsetDb} dB of its peak in that span (0 = it already sounds at the hit); gapMs = onset minus tail end`
        + " (negative = overlap, 'overlapping' counts them); sharedDb = energy both share vs their total (-3 identical, below"
        + " -20 clean); sumDb = both summed vs their separate energies over the overlap (0 unrelated, +3 in phase, negative"
        + " cancellation); duckDb = the second at the hit's peak vs its own peak in that span (ducking depth); worst lists"
        + " bar.beat. Example: relate [[\"Kick\", \"Bass\"]] with band [30, 120] checks a kick tail against the bass after it."
}
