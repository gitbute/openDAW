import {AudioData} from "@opendaw/lib-dsp"
import {ProjectSkeleton} from "@opendaw/studio-adapters"
import {int, isDefined, isNull, Nullable, panic} from "@opendaw/lib-std"
import {
    AnyAudioEffect, AnyAudioUnit, AnyDevice, AnyInstrument, AnyMIDIEffect, Api, Apparat, AudioEffectHost, AudioEffects,
    AddSoundOptions, DialogField, DialogSpec, DialogValues, InstrumentAudioUnit, Instruments, MIDIEffects, Project,
    Sample, SoundSpec, SpielwerkEffect,
    StockAudioEffectKey, StockInstrumentKey, StockMIDIEffectKey, WclapEffect, WclapInstrument, WclapMIDIEffect,
    WerkstattEffect
} from "../Api"
import type {Soundfont, Tubular} from "../PluginApi"
import {ScriptHostProtocol} from "../ScriptHostProtocol"
import {ProjectImpl} from "./ProjectImpl"
import {Guard} from "./Guard"
import {Facade} from "./Common"
import {Presets} from "./Presets"
import {Additions} from "./Additions"
import {Sounds} from "./Sounds"
import {TubularImpl} from "./devices/PluginInstrumentImpls"
import {DialogSpecs} from "./DialogSpecs"

export class ApiImpl implements Api {
    readonly #protocol: ScriptHostProtocol

    constructor(protocol: ScriptHostProtocol) {this.#protocol = protocol}

    newProject(name?: string): Project {
        const skeleton = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
        return new ProjectImpl(this.#protocol, skeleton, isDefined(name) ? Guard.string(name, "name") : "Scripted Project")
    }

    hasProject(): Promise<boolean> {return this.#protocol.hasProject()}

    findAudioEffect<K extends keyof AudioEffects>(host: AudioEffectHost, key: K, label?: string): Nullable<AudioEffects[K]> {
        const effects = host?.audioEffects
        if (!Array.isArray(effects)) {return panic(new TypeError("findAudioEffect: expected a unit, slot or layer with audio effects"))}
        const name = isDefined(label) ? Guard.string(label, "label") : undefined
        return effects.find((effect: AnyAudioEffect): effect is AudioEffects[K] =>
            effect.key === key && (!isDefined(name) || effect.label === name)) ?? null
    }

    showInfo(headline: string, message: string): Promise<void> {
        return this.#protocol.showInfo(Guard.string(headline, "headline"), Guard.string(message, "message"))
    }

    async showDialog<const F extends Record<string, DialogField>>(dialog: DialogSpec<F>): Promise<Nullable<DialogValues<F>>> {
        const {request, names} = DialogSpecs.normalize(dialog)
        const values = await this.#protocol.showDialog(request)
        return isNull(values) ? null : DialogSpecs.collect(names, values) as DialogValues<F>
    }

    async getProject(): Promise<Project> {
        const {buffer, name} = await this.#protocol.fetchProject()
        const project = new ProjectImpl(this.#protocol, ProjectSkeleton.decode(buffer), name)
        project.context.startRecording()
        return project
    }

    async addSample(data: AudioData, name: string, bpm?: number): Promise<Sample> {
        if (typeof data !== "object" || isNull(data) || !Array.isArray(data.frames)) {
            return panic(new TypeError("addSample: expected AudioData"))
        }
        if (!(data.numberOfFrames > 0)) {return panic(new RangeError("addSample: audio data is empty"))}
        const tempo = isDefined(bpm) ? Guard.finite(bpm, "bpm") : undefined
        if (isDefined(tempo) && tempo !== 0 && (tempo < 30 || tempo > 1000)) {
            return panic(new RangeError(`addSample: bpm must be 0 (none) or within 30 to 1000, got ${tempo}`))
        }
        return this.#protocol.addSample(data, Guard.string(name, "name"), tempo)
    }

    listSamples(): Promise<ReadonlyArray<Sample>> {return this.#protocol.listSamples()}

    addSound(project: Project, sound: SoundSpec, options?: AddSoundOptions): Promise<InstrumentAudioUnit> {
        return Sounds.add(this, project, sound, options)
    }

    async saveFile(data: ArrayBuffer | ArrayBufferView, fileName: string, mimeType?: string): Promise<void> {
        const buffer = toArrayBuffer(data)
        const name = Guard.string(fileName, "fileName").trim()
        if (name.length === 0) {return panic(new RangeError("saveFile: fileName is empty"))}
        if (/[\\/]/.test(name)) {return panic(new RangeError("saveFile: fileName must not contain path separators"))}
        const type = isDefined(mimeType) ? Guard.string(mimeType, "mimeType") : "application/octet-stream"
        return this.#protocol.saveFile(buffer, name, type)
    }

    async applyPreset(target: AnyAudioUnit | AnyDevice, preset: string): Promise<AnyDevice> {
        if (!(target instanceof Facade)) {return panic(new TypeError("applyPreset: expected a unit or a device"))}
        const loaded = await this.#protocol.fetchPreset(Guard.string(preset, "preset").trim().replace(/^preset:/, ""))
        return Presets.apply(target, loaded)
    }

    add<K extends StockInstrumentKey>(id: `stock:${K}`, target: Project, index?: int): Promise<Instruments[K]>
    add<K extends StockAudioEffectKey>(id: `stock:${K}`, target: AnyAudioUnit, index?: int): Promise<AudioEffects[K]>
    add<K extends StockMIDIEffectKey>(id: `stock:${K}`, target: AnyAudioUnit, index?: int): Promise<MIDIEffects[K]>
    add(id: `wclap:${string}`, target: Project, index?: int): Promise<WclapInstrument>
    add(id: `wclap:${string}`, target: AnyAudioUnit, index?: int): Promise<WclapEffect | WclapMIDIEffect>
    add(id: `community:${string}`, target: Project, index?: int): Promise<Apparat>
    add(id: `community:${string}`, target: AnyAudioUnit, index?: int): Promise<WerkstattEffect | SpielwerkEffect>
    add(id: `soundfont:${string}`, target: Project, index?: int): Promise<Soundfont>
    add(id: `preset:${string}`, target: Project, index?: int): Promise<AnyInstrument>
    add(id: `preset:${string}`, target: AnyAudioUnit, index?: int): Promise<AnyAudioEffect | AnyMIDIEffect>
    add(id: string, target: Project, index?: int): Promise<AnyInstrument>
    add(id: string, target: AnyAudioUnit, index?: int): Promise<AnyAudioEffect | AnyMIDIEffect>
    add(id: string, target: Project | AnyAudioUnit, index?: int): Promise<AnyDevice>
    async add(id: string, target: Project | AnyAudioUnit, index?: int): Promise<AnyDevice> {
        const text = Guard.string(id, "id").trim()
        const destination = Additions.target(target)
        const position = isDefined(index) ? Guard.finite(index, "index") : undefined
        if (text.startsWith("stock:")) {return Additions.stock(text, destination, text.slice("stock:".length), position)}
        if (text.startsWith("sample:")) {
            return panic(new TypeError("add: samples are not devices, assign them: nano.sample = sample, " +
                "playfield.addSample(sample), audioTrack.addRegion(sample) (find it with openDAW.listSamples())"))
        }
        if (!Additions.HostPrefixes.some(prefix => text.startsWith(prefix))) {
            return panic(new RangeError(`add: unknown id '${text}', expected stock:, odplug:, preset:, soundfont:, wclap: or community: ids from browse`))
        }
        return Additions.apply(text, destination, await this.#protocol.fetchAddition(text), position)
    }

    async loadTubularVoice(target: Tubular, cartridge: string, voice: int | string): Promise<void> {
        if (!(target instanceof TubularImpl)) {return panic(new TypeError("loadTubularVoice: expected a Tubular instrument"))}
        const name = Guard.string(cartridge, "cartridge")
        if (typeof voice !== "string" && !Number.isInteger(voice)) {
            return panic(new TypeError("loadTubularVoice: voice must be an index or a name"))
        }
        Presets.loadTubularVoice(target, await this.#protocol.fetchTubularVoice(name, voice))
    }
}

const toArrayBuffer = (data: unknown): ArrayBuffer => {
    if (data instanceof ArrayBuffer) {return data}
    if (ArrayBuffer.isView(data)) {
        return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer
    }
    return panic(new TypeError("saveFile: expected an ArrayBuffer or a typed array"))
}
