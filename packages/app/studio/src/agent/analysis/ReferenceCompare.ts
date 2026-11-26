import {int, isDefined} from "@opendaw/lib-std"
import {AudioMetrics} from "@opendaw/lib-dsp"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"
import {ChannelRelation} from "./ChannelRelation"
import {MeasureMath} from "./descriptors/dsp/MeasureMath"

export type ReferenceAudio = { readonly name: string, readonly channels: ReadonlyArray<Float32Array>, readonly sampleRate: number }

type Profile = {
    readonly loudness: AudioMetrics.Loudness
    readonly balance: ReadonlyMap<number, number>
    readonly width: ReadonlyMap<number, number>
    readonly lowPulseDb: number
}

const OctaveCenters: ReadonlyArray<number> = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
const PulseIntervalSeconds = 0.3
const DipCapShare = 0.5
const SilentBandDb = -90
const EmptyBandDb = -59
const QuietBandDb = -40

const {round} = MeasureMath

const octaveOf = (hz: number): number => OctaveCenters.reduce((best, center) =>
    Math.abs(Math.log2(hz / center)) < Math.abs(Math.log2(hz / best)) ? center : best, OctaveCenters[0])

const label = (hz: number): string => hz < 1000 ? String(Math.round(hz)) : `${hz / 1000}k`

export namespace ReferenceCompare {
    export const MaxSeconds = 600

    /** Power per octave in dB relative to the track's total, so two tracks compare regardless of their loudness. */
    export const balance = (bands: ReadonlyArray<AudioMetrics.Band>): ReadonlyMap<number, number> => {
        const power = new Map<number, number>()
        bands.forEach(({centerHz, db}) => {
            const octave = octaveOf(centerHz)
            power.set(octave, (power.get(octave) ?? 0.0) + 10 ** (db / 10))
        })
        const total = Array.from(power.values()).reduce((sum, value) => sum + value, 0.0)
        return new Map(OctaveCenters.filter(center => power.has(center))
            .map(center => [center, MeasureMath.ratioDb(power.get(center) ?? 0.0, total)]))
    }

    /** Low-band (30-120 Hz) energy of the pulses (hit to the first dip after it) against the energy between them, in dB. */
    export const lowPulseDb = (channels: AudioMetrics.Channels, sampleRate: number): number => {
        const hopFrames = ChannelRelation.hopFramesOf(sampleRate)
        const envelope = ChannelRelation.envelopeDb(ChannelRelation.bandLimit(channels, sampleRate, ChannelRelation.LowBand), sampleRate, hopFrames)
        const peaks = ChannelRelation.peaksOf(envelope, Math.round(PulseIntervalSeconds * sampleRate / hopFrames))
        if (peaks.length < 2) {return NaN}
        let pulse = 0.0, between = 0.0
        peaks.forEach((peak, index) => {
            const next = peaks[index + 1] ?? envelope.length
            const cap = peak + Math.round((next - peak) * DipCapShare)
            let dip = peak + 1
            while (dip < cap && !(envelope[dip] < envelope[dip - 1] && envelope[dip] <= envelope[dip + 1] && envelope[dip] < envelope[peak] - 6)) {dip++}
            let start = peak
            while (start > 0 && envelope[start - 1] < envelope[start] && envelope[start - 1] > envelope[peak] - 20) {start--}
            for (let hop = start; hop < next; hop++) {
                const power = 10 ** (envelope[hop] / 10)
                if (hop < dip) {pulse += power} else {between += power}
            }
        })
        return MeasureMath.ratioDb(pulse, between)
    }

    export const profile = (channels: AudioMetrics.Channels, sampleRate: number): Profile => {
        const loudness = AudioMetrics.loudness(channels, sampleRate)
        const spectrum = AudioMetrics.spectrum(channels, sampleRate)
        const stereo = channels.length > 1 ? AudioMetrics.stereoBands(channels, sampleRate) : []
        return {
            loudness, balance: balance(spectrum),
            width: new Map(stereo.filter(band => band.db > SilentBandDb).map(band => [octaveOf(band.centerHz), band.widthDb])),
            lowPulseDb: lowPulseDb(channels, sampleRate)
        }
    }

    const pair = (mix: number, reference: number, digits: int = 1): JsonValue => [round(mix, digits), round(reference, digits)]

    export const compare = (mixChannels: AudioMetrics.Channels, mixSampleRate: number, reference: ReferenceAudio): JsonObject => {
        const limit = Math.round(MaxSeconds * reference.sampleRate)
        const refChannels = reference.channels.map(channel => channel.length > limit ? channel.subarray(0, limit) : channel)
        const mix = profile(mixChannels, mixSampleRate)
        const ref = profile(refChannels, reference.sampleRate)
        const balanceDb = Object.fromEntries(OctaveCenters.flatMap(center => {
            const ours = mix.balance.get(center), theirs = ref.balance.get(center)
            return isDefined(ours) && isDefined(theirs) && Math.max(ours, theirs) > EmptyBandDb ? [[label(center), round(ours - theirs, 1)]] : []
        }))
        const audible = (center: number): boolean =>
            (mix.balance.get(center) ?? EmptyBandDb) > QuietBandDb && (ref.balance.get(center) ?? EmptyBandDb) > QuietBandDb
        const widthDb = Object.fromEntries(OctaveCenters.flatMap(center => {
            const ours = mix.width.get(center), theirs = ref.width.get(center)
            return isDefined(ours) && isDefined(theirs) && audible(center) ? [[label(center), pair(ours, theirs, 0)]] : []
        }))
        const {loudness: ours} = mix, {loudness: theirs} = ref
        return MeasureMath.compact({
            sample: reference.name,
            seconds: round(MeasureMath.frameCount(refChannels) / reference.sampleRate, 0),
            lufs: pair(ours.integratedLufs, theirs.integratedLufs),
            truePeakDbtp: pair(ours.truePeakDbtp, theirs.truePeakDbtp),
            crestDb: pair(ours.crestDb, theirs.crestDb),
            lra: pair(ours.loudnessRangeLu, theirs.loudnessRangeLu),
            maxShortTermLufs: pair(ours.maxShortTermLufs, theirs.maxShortTermLufs),
            lowPulseDb: Number.isFinite(mix.lowPulseDb) || Number.isFinite(ref.lowPulseDb) ? pair(mix.lowPulseDb, ref.lowPulseDb) : undefined,
            balanceDb,
            widthDb: Object.keys(widthDb).length > 0 ? widthDb : undefined
        })
    }

    export const Legend = "reference compares the rendered bars with the whole reference sample: [mix, reference] pairs; balanceDb"
        + " = mix minus reference per octave, each relative to its own total level (+ = the mix has more there); lowPulseDb ="
        + " 30-120 Hz energy of the pulses (hit to the first dip) vs between them, measured the same way on both (in"
        + " four-on-the-floor music: kick vs bass); widthDb = side vs"
        + " mid energy per octave (-120 mono, 0 uncorrelated)."
}
