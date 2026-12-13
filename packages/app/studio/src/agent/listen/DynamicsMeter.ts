import {int, isDefined, Nullable, Optional, UUID} from "@opendaw/lib-std"
import type {Box} from "@opendaw/lib-box"
import type {RecordedBroadcast} from "@opendaw/studio-adapters"
import {EffectDeviceSchemaBox, PointerField} from "@opendaw/lib-box"
import {PluginBoxes} from "@opendaw/studio-adapters"

export type MeteredDevice = {
    readonly uuid: string
    readonly unit: string
    readonly device: "Compressor" | "Maximizer"
    readonly position: int
    readonly sidechain: Optional<string>
}

export type DynamicsReading = {
    readonly unit: string
    readonly device: string
    readonly sidechain?: string
    readonly grAvgDb: Nullable<number>
    readonly grMaxDb: Nullable<number>
    readonly reducingShare: Nullable<number>
    readonly grPerBar: ReadonlyArray<Nullable<number>>
    readonly outputPeakDb?: Nullable<number>
    readonly staticGainDb?: number
    readonly measuredFrom?: string
}

// gain reduction in dB per render quantum (NaN while the device is silent or absent)
export type ReductionSeries = {
    readonly unit: string
    readonly device: string
    readonly kind: MeteredDevice["device"] | "Limiter"
    readonly quantumFrames: int
    readonly reductionDb: Float32Array
}

// reduction below this counts as working
const ReducingDb = -0.5
// a compressor's detector below this is silence, not part of the average
const SilentInputDb = -80.0

const round = (value: number): Nullable<number> => Number.isFinite(value) ? Math.round(value * 10) / 10 : null

export namespace DynamicsMeter {
    export const devicesOf = (boxes: ReadonlyArray<Box>, ownerOf: (uuid: string) => Optional<string>,
                              labelOfUnit: (box: Box) => Optional<string>): ReadonlyArray<MeteredDevice> =>
        boxes.flatMap((box): ReadonlyArray<MeteredDevice> => {
            if (!(box instanceof EffectDeviceSchemaBox)) {return []}
            const compressor = box.name === "CompressorDeviceBox"
            if (!compressor && box.name !== "MaximizerDeviceBox") {return []}
            if (!box.enabled.getValue()) {return []}
            const uuid = UUID.toString(box.address.uuid)
            const unit = ownerOf(uuid) ?? "a composite"
            const field = compressor ? PluginBoxes.fieldAt(box, "sideChain") : undefined
            const sidechain = field instanceof PointerField
                ? field.targetVertex.mapOr(vertex => labelOfUnit(vertex.box), undefined) : undefined
            return [{uuid, unit, device: compressor ? "Compressor" : "Maximizer", position: box.index.getValue(), sidechain}]
        }).sort((first, second) => first.unit.localeCompare(second.unit) || first.position - second.position)

    export const series = (devices: ReadonlyArray<MeteredDevice>, recorded: ReadonlyArray<RecordedBroadcast>,
                           musicalFrames: int): ReadonlyArray<ReductionSeries> =>
        devices.flatMap((device): ReadonlyArray<ReductionSeries> => {
            const editor = recorded.find(entry => entry.uuid === device.uuid && entry.keys.length === 1 && entry.keys[0] === 0)
            if (!isDefined(editor)) {return []}
            const {width, values, quantumFrames} = editor
            const compressor = device.device === "Compressor" && width >= 3
            const quanta = Math.min(Math.floor(values.length / width), Math.ceil(musicalFrames / quantumFrames))
            const reductionDb = new Float32Array(quanta)
            for (let quantum = 0; quantum < quanta; quantum++) {
                const reduction = values[quantum * width + (compressor ? 1 : 0)]
                const silent = compressor && !(values[quantum * width] > SilentInputDb)
                reductionDb[quantum] = Number.isFinite(reduction) && !silent ? Math.min(0.0, reduction) : NaN
            }
            return [{unit: device.unit, device: `${device.device} #${device.position + 1}`, kind: device.device, quantumFrames, reductionDb}]
        })

    // Compressor editor values at [0]: input, reduction, output in dB; Maximizer reduction at [0]
    export const read = (devices: ReadonlyArray<MeteredDevice>, recorded: ReadonlyArray<RecordedBroadcast>,
                         barStartFrames: ReadonlyArray<int>, musicalFrames: int): ReadonlyArray<DynamicsReading> =>
        devices.flatMap((device): ReadonlyArray<DynamicsReading> => {
            const editor = recorded.find(entry => entry.uuid === device.uuid && entry.keys.length === 1 && entry.keys[0] === 0)
            if (!isDefined(editor)) {return []}
            const {width, values, quantumFrames} = editor
            const compressor = device.device === "Compressor" && width >= 3
            const quanta = Math.min(Math.floor(values.length / width), Math.ceil(musicalFrames / quantumFrames))
            const reductionAt = (quantum: int): number => values[quantum * width + (compressor ? 1 : 0)]
            const active = (quantum: int): boolean => Number.isFinite(reductionAt(quantum))
                && (!compressor || values[quantum * width] > SilentInputDb)
            const stats = (from: int, to: int) => {
                let sum = 0.0, count = 0, reducing = 0, deepest = 0.0
                for (let quantum = from; quantum < to; quantum++) {
                    if (!active(quantum)) {continue}
                    const reduction = Math.min(0.0, reductionAt(quantum))
                    sum += reduction
                    count++
                    if (reduction < ReducingDb) {reducing++}
                    deepest = Math.min(deepest, reduction)
                }
                return {mean: count > 0 ? sum / count : NaN, deepest: count > 0 ? deepest : NaN, share: count > 0 ? reducing / count : NaN}
            }
            const whole = stats(0, quanta)
            const bars = barStartFrames.map((start, index) => {
                const end = barStartFrames[index + 1] ?? musicalFrames
                return round(stats(Math.floor(start / quantumFrames), Math.min(quanta, Math.ceil(end / quantumFrames))).mean)
            })
            let outputPeak = Number.NEGATIVE_INFINITY
            if (compressor) {for (let quantum = 0; quantum < quanta; quantum++) {outputPeak = Math.max(outputPeak, values[quantum * width + 2])}}
            return [{
                unit: device.unit,
                device: `${device.device} #${device.position + 1}`,
                ...(isDefined(device.sidechain) ? {sidechain: device.sidechain} : {}),
                grAvgDb: round(whole.mean),
                grMaxDb: round(whole.deepest),
                reducingShare: Number.isFinite(whole.share) ? Math.round(whole.share * 100) / 100 : null,
                grPerBar: bars,
                ...(compressor ? {outputPeakDb: round(outputPeak)} : {})
            }]
        })
}
