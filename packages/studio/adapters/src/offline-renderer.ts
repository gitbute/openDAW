import type {BoxSchema, Placeholder, PointerTypes} from "@opendaw/lib-box"
import {Nullable} from "@opendaw/lib-std"
import {ExportConfiguration} from "./EngineProcessorAttachment"

export interface OfflineEngineInitializeConfig {
    sampleRate: number
    numberOfChannels: number
    syncStreamBuffer: SharedArrayBuffer
    controlFlagsBuffer: SharedArrayBuffer
    project: ArrayBufferLike
    exportConfiguration?: ExportConfiguration
    variant?: Record<string, unknown> // extras for an alternative engine worker (e.g. the WASM artifacts url)
    fetchSample?: boolean // the host answers `EngineToClient.fetchSample`
    // the box schemas and placeholders of the project's plugins, the worker's realm knows none of its own
    schemas?: ReadonlyArray<BoxSchema<PointerTypes>>
    placeholders?: ReadonlyArray<Placeholder>
    profileScripts?: boolean
    // device uuids whose live telemetry (meters, gain reduction) is recorded once per render quantum
    recordBroadcasts?: ReadonlyArray<string>
}

// One telemetry package of a device, `width` floats per rendered quantum, quantum after quantum
export interface RecordedBroadcast {
    uuid: string
    keys: ReadonlyArray<number>
    width: number
    quantumFrames: number
    values: Float32Array
}

export interface ScriptDeviceLoad {
    uuid: string
    processSeconds: number
    worstQuantumSeconds: number
    overBudgetQuanta: number
}

export interface ScriptLoadReport {
    sampleRate: number
    quantumFrames: number
    renderedQuanta: number
    measuredQuanta: number
    devices: ReadonlyArray<ScriptDeviceLoad>
}

export interface OfflineEngineRenderConfig {
    silenceThresholdDb?: number
    silenceDurationSeconds?: number
    minDurationSeconds?: number
    maxDurationSeconds?: number
}

export interface OfflineEngineProtocol {
    initialize(enginePort: MessagePort, config: OfflineEngineInitializeConfig): Promise<void>
    addModule(code: string): Promise<void>
    render(config: OfflineEngineRenderConfig): Promise<Float32Array[]>
    step(samples: number): Promise<Float32Array[]>
    scriptLoad(): Promise<Nullable<ScriptLoadReport>>
    recordedBroadcasts(): Promise<ReadonlyArray<RecordedBroadcast>>
    stop(): void
}
