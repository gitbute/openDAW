import {asInstanceOf, int, isDefined, isNull, Nullable, panic, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AudioData} from "@opendaw/lib-dsp"
import {UpdateTask} from "@opendaw/lib-box"
import {BoxIO} from "@opendaw/studio-boxes"
import {
    AnyAudioEffect, AnyAudioUnit, AnyDevice, AnyInstrument, AnyMIDIEffect, Api, Apparat, AudioEffectHost, AudioEffects,
    AddSoundOptions, DialogField, DialogSpec, DialogValues, InstrumentAudioUnit, Instruments, MIDIEffects, Project,
    Sample, SoundSpec, SpielwerkEffect,
    StockAudioEffectKey, StockInstrumentKey, StockMIDIEffectKey, WclapEffect, WclapInstrument, WclapMIDIEffect,
    WerkstattEffect
} from "../Api"
import type {Soundfont, Tubular} from "../PluginApi"
import {
    DialogValue, MixdownRequest, ScriptAddition, ScriptHostProtocol, ScriptPreset, ScriptWclapAnswer, ScriptWclapQuery
} from "../ScriptHostProtocol"
import {ScriptExecutionContext} from "../ScriptExecutionProtocol"
import {ScriptRunner} from "../ScriptRunner"
import {ApiImpl} from "../impl/ApiImpl"
import {ProjectImpl} from "../impl/ProjectImpl"
import {AgentScriptEdits, AgentScriptExecutionProtocol, AgentScriptOutcome} from "./AgentScriptProtocol"
import {ScriptLogs} from "./ScriptLogs"
import {ScriptErrors} from "./ScriptErrors"
import {ScriptValues} from "./ScriptValues"

// Keeps a run's edits local: openInStudio() is buffered and committed by the studio once the script completes.
class AgentScriptSession implements ScriptHostProtocol {
    readonly schemaOnlyOdplugs = true
    readonly #remote: ScriptHostProtocol
    readonly #logs: ScriptLogs
    readonly #buffered: Array<UpdateTask<BoxIO.TypeMap>>
    #origin: Nullable<Int8Array>

    constructor(remote: ScriptHostProtocol, logs: ScriptLogs) {
        this.#remote = remote
        this.#logs = logs
        this.#buffered = []
        this.#origin = null
    }

    openProject(): void {
        panic("run_script edits the live project: use openDAW.getProject() instead of newProject().openInStudio()")
    }
    applyUpdates(updates: ReadonlyArray<UpdateTask<BoxIO.TypeMap>>, checksum: Int8Array): void {
        if (isNull(this.#origin)) {this.#origin = checksum}
        this.#buffered.push(...updates)
    }
    hasProject(): Promise<boolean> {return this.#remote.hasProject()}
    fetchProject(): Promise<{ buffer: ArrayBuffer, name: string }> {return this.#remote.fetchProject()}
    async showInfo(headline: string, message: string): Promise<void> {this.#logs.push(`[showInfo] ${headline}: ${message}`)}
    showDialog(): Promise<Nullable<ReadonlyArray<DialogValue>>> {
        return Promise.reject(new Error("agent scripts cannot show dialogs, pass values directly"))
    }
    addSample(data: AudioData, name: string, bpm?: number): Promise<Sample> {return this.#remote.addSample(data, name, bpm)}
    listSamples(): Promise<ReadonlyArray<Sample>> {return this.#remote.listSamples()}
    renderMixdown(buffer: ArrayBufferLike, request: MixdownRequest): Promise<AudioData> {
        return this.#remote.renderMixdown(buffer, request)
    }
    saveFile(buffer: ArrayBuffer, fileName: string, mimeType: string): Promise<void> {
        return this.#remote.saveFile(buffer, fileName, mimeType)
    }
    fetchPreset(uuid: string): Promise<ScriptPreset> {return this.#remote.fetchPreset(uuid)}
    fetchTubularVoice(cartridge: string, voice: int | string): Promise<Uint8Array> {
        return this.#remote.fetchTubularVoice(cartridge, voice)
    }
    fetchAddition(id: string, preset?: string): Promise<ScriptAddition> {
        return this.#remote.fetchAddition(id, preset)
    }
    queryWclap(query: ScriptWclapQuery): Promise<ScriptWclapAnswer> {return this.#remote.queryWclap(query)}

    takeEdits(project: ProjectImpl): Nullable<AgentScriptEdits> {
        const checksum = this.#origin ?? project.context.origin
        const updates = [...this.#buffered, ...project.context.takeUpdates()]
        return updates.length === 0 || isNull(checksum) ? null : {updates, checksum}
    }
}

type UnitState = { readonly uuid: string, readonly label: string, readonly mute: boolean, readonly solo: boolean }

const unitStates = (project: ProjectImpl): ReadonlyArray<UnitState> =>
    project.audioUnits.map(({uuid, label, mute, solo}) => ({uuid, label, mute, solo}))

export namespace AgentScriptNotices {
    /** What a run changed on units that other work does not expect: renames, solo and mute left on. */
    export const compare = (before: ReadonlyArray<UnitState>, after: ReadonlyArray<UnitState>): ReadonlyArray<string> => {
        const renamed = after.flatMap(unit => {
            const previous = before.find(entry => entry.uuid === unit.uuid)
            return isDefined(previous) && previous.label !== unit.label ? [`'${previous.label}' -> '${unit.label}'`] : []
        })
        const leftOn = (flag: "mute" | "solo"): ReadonlyArray<string> => after
            .filter(unit => unit[flag] && !(before.find(entry => entry.uuid === unit.uuid)?.[flag] ?? false))
            .map(unit => `'${unit.label}'`)
        const soloed = leftOn("solo"), muted = leftOn("mute")
        return [
            ...(renamed.length > 0 ? [`renamed units (a code '// @label' or a label assignment): ${renamed.join(", ")}; find them by the new label`] : []),
            ...(soloed.length > 0 ? [`left soloed: ${soloed.join(", ")}; every render and the user hear only them until unsoloed`] : []),
            ...(muted.length > 0 ? [`left muted: ${muted.join(", ")}; unmute them unless that is the intent (listen renders stems without muting)`] : [])
        ]
    }
}

// Every getProject() of one run returns the same copy, so all edits land in a single change set.
class AgentApi implements Api {
    readonly #api: Api
    #project: Nullable<Promise<ProjectImpl>>
    #before: ReadonlyArray<UnitState>

    constructor(protocol: ScriptHostProtocol) {
        this.#api = new ApiImpl(protocol)
        this.#project = null
        this.#before = []
    }

    get tracked(): Nullable<Promise<ProjectImpl>> {return this.#project}
    get before(): ReadonlyArray<UnitState> {return this.#before}

    newProject(name?: string): Project {return this.#api.newProject(name)}
    hasProject(): Promise<boolean> {return this.#api.hasProject()}
    getProject(): Promise<Project> {
        if (isNull(this.#project)) {
            this.#project = this.#api.getProject().then(project => {
                const scripted = asInstanceOf(project, ProjectImpl)
                this.#before = unitStates(scripted)
                return scripted
            })
        }
        return this.#project
    }
    showInfo(headline: string, message: string): Promise<void> {return this.#api.showInfo(headline, message)}
    showDialog<const F extends Record<string, DialogField>>(dialog: DialogSpec<F>): Promise<Nullable<DialogValues<F>>> {
        return this.#api.showDialog(dialog)
    }
    addSample(data: AudioData, name: string, bpm?: number): Promise<Sample> {return this.#api.addSample(data, name, bpm)}
    listSamples(): Promise<ReadonlyArray<Sample>> {return this.#api.listSamples()}
    addSound(project: Project, sound: SoundSpec, options?: AddSoundOptions): Promise<InstrumentAudioUnit> {
        return this.#api.addSound(project, sound, options)
    }
    saveFile(data: ArrayBuffer | ArrayBufferView, fileName: string, mimeType?: string): Promise<void> {
        return this.#api.saveFile(data, fileName, mimeType)
    }
    applyPreset(target: AnyAudioUnit | AnyDevice, preset: string): Promise<AnyDevice> {
        return this.#api.applyPreset(target, preset)
    }
    loadTubularVoice(target: Tubular, cartridge: string, voice: int | string): Promise<void> {
        return this.#api.loadTubularVoice(target, cartridge, voice)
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
    add(id: string, target: Project | AnyAudioUnit, index?: int): Promise<AnyDevice>
    add(id: string, target: Project | AnyAudioUnit, index?: int): Promise<AnyDevice> {return this.#api.add(id, target, index)}
    findAudioEffect<K extends keyof AudioEffects>(host: AudioEffectHost, key: K, label?: string): Nullable<AudioEffects[K]> {
        return this.#api.findAudioEffect(host, key, label)
    }
}

type Change = Pick<AgentScriptOutcome, "edits" | "invalid" | "notices">

const Unchanged: Change = {edits: null, invalid: null, notices: []}

export class AgentScriptExecutor implements AgentScriptExecutionProtocol {
    readonly #remote: ScriptHostProtocol
    readonly #lineOffset: int
    readonly #maxReturnLength: int

    constructor(remote: ScriptHostProtocol, maxReturnLength: int = 16_000) {
        this.#remote = remote
        this.#lineOffset = ScriptErrors.probeLineOffset()
        this.#maxReturnLength = maxReturnLength
    }

    async executeAgentScript(script: string, context: ScriptExecutionContext): Promise<AgentScriptOutcome> {
        const logs = new ScriptLogs()
        const session = new AgentScriptSession(this.#remote, logs)
        const api = new AgentApi(session)
        const capture = logs.capture(console)
        const result = await Promises.tryCatch(new ScriptRunner(session, api).run(script, context))
        const change = result.status === "resolved" ? await this.#collect(session, api) : Unchanged
        capture.terminate()
        return result.status === "rejected"
            ? {logs: logs.lines(), returned: "null", error: ScriptErrors.describe(result.error, this.#lineOffset), ...Unchanged}
            : {logs: logs.lines(), returned: ScriptValues.toJson(result.value, this.#maxReturnLength), error: null, ...change}
    }

    async #collect(session: AgentScriptSession, api: AgentApi): Promise<Change> {
        if (isNull(api.tracked)) {return Unchanged}
        const tracked = await Promises.tryCatch(api.tracked)
        if (tracked.status === "rejected") {return Unchanged}
        const project = tracked.value
        const edits = session.takeEdits(project)
        if (isNull(edits)) {return Unchanged}
        const validation = tryCatch(() => project.validate())
        const notices = AgentScriptNotices.compare(api.before, unitStates(project))
        return {edits, invalid: validation.status === "failure" ? ScriptValues.format(validation.error) : null, notices}
    }
}
