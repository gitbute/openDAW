import {int, Nullable, UUID} from "@opendaw/lib-std"
import type {AudioUnitBoxAdapter} from "@opendaw/studio-adapters"
import {WclapDeviceBox} from "@opendaw/studio-boxes"
import type {DynamicsReading, ReductionSeries} from "./DynamicsMeter"

// a WebCLAP compressor or limiter, metered from its unit's output with the device on against bypassed
export type AudioMeteredDevice = {
    readonly uuid: string
    readonly unitUuid: string
    readonly unit: string
    readonly device: string
    readonly limiter: boolean
}

export type MeteredUnit = { readonly unit: AudioUnitBoxAdapter, readonly label: string }

const DynamicsName = /limit|compress|dynamic|maxim|clipper|leveler|glue|squash|\bcomp\b/i
const LimiterName = /limit|maxim|clipper/i
const WindowFrames = 1024
const SilentDb = -80.0
const ReducingDb = -0.5
// the least reduced share of windows sets the device's static gain (makeup, drive)
const StaticQuantile = 0.9

const round = (value: number): Nullable<number> => Number.isFinite(value) ? Math.round(value * 10) / 10 + 0.0 : null

export namespace WclapDynamics {
    export const isDynamics = (name: string): boolean => DynamicsName.test(name)

    export const devicesOf = (units: ReadonlyArray<MeteredUnit>): ReadonlyArray<AudioMeteredDevice> =>
        units.flatMap(({unit, label}) => unit.audioEffects.mapOr(effects => effects.adapters(), []).flatMap(effect => {
            const box = effect.box
            if (!(box instanceof WclapDeviceBox) || !box.enabled.getValue()) {return []}
            const name = box.label.getValue()
            if (!isDynamics(name) && !isDynamics(box.clapId.getValue())) {return []}
            return [{
                uuid: UUID.toString(box.address.uuid), unitUuid: UUID.toString(unit.uuid), unit: label,
                device: `${name} #${box.index.getValue() + 1}`, limiter: LimiterName.test(name) || LimiterName.test(box.clapId.getValue())
            }]
        }))

    const windowDb = (channels: ReadonlyArray<Float32Array>, from: int, to: int): number => {
        let sum = 0.0, count = 0
        channels.forEach(channel => {
            for (let index = from; index < Math.min(to, channel.length); index++) {sum += channel[index] * channel[index]}
            count += Math.max(0, Math.min(to, channel.length) - from)
        })
        return count > 0 && sum > 0.0 ? 10 * Math.log10(sum / count) : Number.NEGATIVE_INFINITY
    }

    /** Output level with the device against bypassed per window, the static gain removed (NaN while silent). */
    export const reduction = (on: ReadonlyArray<Float32Array>, off: ReadonlyArray<Float32Array>,
                              musicalFrames: int): { readonly reductionDb: Float32Array, readonly staticGainDb: number } => {
        const windows = Math.ceil(musicalFrames / WindowFrames)
        const change = Float32Array.from({length: windows}, (_value, window) => {
            const from = window * WindowFrames, to = Math.min(musicalFrames, from + WindowFrames)
            const offDb = windowDb(off, from, to)
            return offDb > SilentDb ? windowDb(on, from, to) - offDb : NaN
        })
        const finite = Array.from(change).filter(value => Number.isFinite(value)).sort((left, right) => left - right)
        const staticGainDb = finite.length > 0 ? finite[Math.min(finite.length - 1, Math.floor(finite.length * StaticQuantile))] : 0.0
        return {reductionDb: change.map(value => Number.isFinite(value) ? Math.min(0.0, value - staticGainDb) : NaN), staticGainDb}
    }

    export const series = (device: AudioMeteredDevice, reductionDb: Float32Array): ReductionSeries =>
        ({unit: device.unit, device: device.device, kind: device.limiter ? "Limiter" : "Compressor", quantumFrames: WindowFrames, reductionDb})

    export const read = (device: AudioMeteredDevice, reductionDb: Float32Array, staticGainDb: number,
                         barStartFrames: ReadonlyArray<int>, musicalFrames: int): DynamicsReading => {
        const stats = (from: int, to: int) => {
            let sum = 0.0, count = 0, reducing = 0, deepest = 0.0
            for (let window = from; window < Math.min(to, reductionDb.length); window++) {
                const value = reductionDb[window]
                if (!Number.isFinite(value)) {continue}
                sum += value
                count++
                if (value < ReducingDb) {reducing++}
                deepest = Math.min(deepest, value)
            }
            return {mean: count > 0 ? sum / count : NaN, deepest: count > 0 ? deepest : NaN, share: count > 0 ? reducing / count : NaN}
        }
        const whole = stats(0, reductionDb.length)
        return {
            unit: device.unit, device: device.device,
            grAvgDb: round(whole.mean), grMaxDb: round(whole.deepest),
            reducingShare: Number.isFinite(whole.share) ? Math.round(whole.share * 100) / 100 : null,
            grPerBar: barStartFrames.map((start, index) => round(stats(Math.floor(start / WindowFrames),
                Math.ceil((barStartFrames[index + 1] ?? musicalFrames) / WindowFrames)).mean)),
            staticGainDb: round(staticGainDb) ?? 0,
            measuredFrom: "the unit's output with the plugin against bypassed (static gain removed)"
        }
    }
}
