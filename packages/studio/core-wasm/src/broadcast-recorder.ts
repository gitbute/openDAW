import {int, UUID} from "@opendaw/lib-std"
import type {RecordedBroadcast} from "@opendaw/studio-adapters"
import type {EngineExports} from "./engine-exports"

type Recording = {
    readonly uuid: string
    readonly keys: ReadonlyArray<number>
    readonly width: int
    readonly values: Array<number>
    pointer: int
    alive: boolean
}

const PackageFloat = 0
const PackageFloatArray = 1
const EntryBytes = 48

// Records the broadcast slots of chosen devices once per rendered quantum, for an offline render to report their meters.
export class BroadcastRecorder {
    readonly #engine: EngineExports
    readonly #memory: WebAssembly.Memory
    readonly #uuids: ReadonlySet<string>
    readonly #quantumFrames: int
    readonly #recordings: Map<string, Recording>
    #generation: int = -1
    #quanta: int = 0

    constructor(engine: EngineExports, memory: WebAssembly.Memory, uuids: ReadonlyArray<string>, quantumFrames: int) {
        this.#engine = engine
        this.#memory = memory
        this.#uuids = new Set(uuids)
        this.#quantumFrames = quantumFrames
        this.#recordings = new Map()
    }

    record(): void {
        this.#sync()
        const buffer = this.#memory.buffer
        this.#recordings.forEach(recording => {
            const {width, values, pointer, alive} = recording
            const missing = this.#quanta * width - values.length
            for (let index = 0; index < missing; index++) {values.push(NaN)}
            if (!alive) {
                for (let index = 0; index < width; index++) {values.push(NaN)}
                return
            }
            const view = new Float32Array(buffer, pointer, width)
            for (let index = 0; index < width; index++) {values.push(view[index])}
        })
        this.#quanta++
    }

    report(): ReadonlyArray<RecordedBroadcast> {
        return Array.from(this.#recordings.values()).map(({uuid, keys, width, values}) => {
            const padded = new Float32Array(this.#quanta * width).fill(NaN)
            padded.set(values.slice(0, padded.length))
            return {uuid, keys, width, quantumFrames: this.#quantumFrames, values: padded}
        })
    }

    #sync(): void {
        const generation = this.#engine.broadcast_generation()
        if (generation === this.#generation) {return}
        this.#generation = generation
        this.#recordings.forEach(recording => recording.alive = false)
        const count = this.#engine.broadcast_count()
        for (let index = 0; index < count; index++) {
            const recordPtr = this.#engine.input_reserve(EntryBytes)
            if (this.#engine.broadcast_entry(index, recordPtr) === 0) {continue}
            const buffer = this.#memory.buffer
            const uuid = UUID.toString(new Uint8Array(buffer, recordPtr, 16).slice())
            if (!this.#uuids.has(uuid)) {continue}
            const record = new DataView(buffer, recordPtr, EntryBytes)
            const packageType = record.getUint32(16, true)
            if (packageType !== PackageFloat && packageType !== PackageFloatArray) {continue}
            const keys = Array.from({length: record.getUint32(28, true)}, (_unused, position) => record.getUint16(32 + position * 2, true))
            const key = `${uuid}/${keys.join(".")}`
            const width = record.getUint32(24, true)
            const existing = this.#recordings.get(key)
            const recording: Recording = existing ?? {uuid, keys, width, values: [], pointer: 0, alive: false}
            recording.pointer = record.getUint32(20, true)
            recording.alive = recording.width === width
            this.#recordings.set(key, recording)
        }
    }
}
