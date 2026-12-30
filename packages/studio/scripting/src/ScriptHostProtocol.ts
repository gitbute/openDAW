import type {PluginPresetFile} from "@opendaw/studio-adapters"
import {AudioData, ppqn, seconds} from "@opendaw/lib-dsp"
import {UpdateTask} from "@opendaw/lib-box"
import {BoxIO} from "@opendaw/studio-boxes"
import {int, Nullable} from "@opendaw/lib-std"
import {DialogField, Sample} from "./Api"

export type DialogValue = string | number | boolean
export type DialogRequest = { headline: string, okText: string, fields: ReadonlyArray<DialogField> }

export type ScriptPresetCategory =
    "instrument" | "audio-effect" | "midi-effect" | "audio-unit" | "audio-effect-chain" | "midi-effect-chain"

export type ScriptPreset = {
    readonly uuid: string
    readonly name: string
    readonly category: ScriptPresetCategory
    readonly buffer: ArrayBuffer
}

export type ScriptDeviceRole = "instrument" | "audio-effect" | "midi-effect"

// A catalogue id the host resolved for openDAW.add: the script creates the boxes itself
export type ScriptAddition =
    | { readonly type: "odplug", readonly id: string, readonly role: ScriptDeviceRole, readonly file?: PluginPresetFile }
    | { readonly type: "preset", readonly preset: ScriptPreset }
    | { readonly type: "soundfont", readonly uuid: string, readonly name: string }
    | { readonly type: "wclap", readonly role: ScriptDeviceRole, readonly url: string, readonly clapId: string, readonly name: string }
    | { readonly type: "script", readonly device: "Apparat" | "Werkstatt" | "Spielwerk", readonly code: string, readonly name: string }

export type ScriptWclapStep = { readonly value: number, readonly text: string }
export type ScriptWclapValue = { readonly id: number, readonly value: number }

// A parameter as the plugin reports and shows it, `flags` the clap_param_info_flags bits
export type ScriptWclapParameter = {
    readonly id: number, readonly name: string, readonly module: string, readonly flags: number,
    readonly min: number, readonly max: number, readonly defaultValue: number, readonly value: number,
    readonly text: string, readonly steps: ReadonlyArray<ScriptWclapStep>
}

// Asked of a plugin instance the studio loads for the script, apart from the project's engine
export type ScriptWclapQuery =
    | { readonly type: "describe", readonly url: string, readonly clapId: string, readonly state: Int8Array }
    | { readonly type: "texts", readonly url: string, readonly clapId: string, readonly values: ReadonlyArray<ScriptWclapValue> }
    | { readonly type: "parse", readonly url: string, readonly clapId: string, readonly id: number, readonly text: string }
    | { readonly type: "preset", readonly url: string, readonly clapId: string, readonly name: string }

// describe: parameters and presets; texts: one per value; parse: value; preset: the state and parameters it loads
export type ScriptWclapAnswer = {
    readonly parameters: ReadonlyArray<ScriptWclapParameter>
    readonly presets: ReadonlyArray<string>
    readonly texts: ReadonlyArray<Nullable<string>>
    readonly value: Nullable<number>
    readonly state: Nullable<Int8Array>
}

export type MixdownRange ={ readonly from: ppqn, readonly to: ppqn, readonly tail: seconds }

// A validated Project.mixdown call: units travel as audio unit uuids
export type MixdownRequest = {
    readonly sampleRate: int
    readonly units?: ReadonlyArray<string>
    readonly range?: MixdownRange
}

export interface ScriptHostProtocol {
    readonly schemaOnlyOdplugs?: boolean
    openProject(buffer: ArrayBufferLike, name?: string): void
    // Replays a script's edits onto the open project as one undoable step. `checksum` is the graph the
    // script started from, so the host can refuse when the project changed in the meantime.
    applyUpdates(updates: ReadonlyArray<UpdateTask<BoxIO.TypeMap>>, checksum: Int8Array): void
    hasProject(): Promise<boolean>
    fetchProject(): Promise<{ buffer: ArrayBuffer, name: string }>
    showInfo(headline: string, message: string): Promise<void>
    // Resolves with one value per field that is no section, in field order, or null when cancelled
    showDialog(request: DialogRequest): Promise<Nullable<ReadonlyArray<DialogValue>>>
    addSample(data: AudioData, name: string, bpm?: number): Promise<Sample>
    listSamples(): Promise<ReadonlyArray<Sample>>
    renderMixdown(buffer: ArrayBufferLike, request: MixdownRequest): Promise<AudioData>
    saveFile(buffer: ArrayBuffer, fileName: string, mimeType: string): Promise<void>
    fetchPreset(uuid: string): Promise<ScriptPreset>
    fetchTubularVoice(cartridge: string, voice: int | string): Promise<Uint8Array>
    fetchAddition(id: string, preset?: string): Promise<ScriptAddition>
    queryWclap(query: ScriptWclapQuery): Promise<ScriptWclapAnswer>
}
