import {PluginBoxes} from "@opendaw/studio-adapters"
import {EffectDeviceSchemaBox, PointerField} from "@opendaw/lib-box"
import {asInstanceOf} from "@opendaw/lib-std"
import {describe, expect, it} from "vitest"
import ts from "typescript"
import {Arrays, isDefined, Option, panic, Provider, Terminable, UUID} from "@opendaw/lib-std"
import {PPQN} from "@opendaw/lib-dsp"
import {AudioUnitBoxAdapter, InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {AgentScriptExecutor, ScriptHostProtocol} from "@opendaw/studio-scripting"
import type {Project} from "@opendaw/studio-core"
import {ScriptCompilation, ScriptCompiler} from "@/script/ScriptCompiler"
import {AgentScriptRunner} from "./AgentScriptRunner"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

const sampleManager = () => ({
    getOrCreate: (uuid: UUID.Bytes) => ({
        get data() {return Option.None}, get peaks() {return Option.None}, get uuid() {return uuid},
        get state() {return {type: "idle"} as const}, invalidate() {}, subscribe: () => Terminable.Empty
    }), record: () => {}, invalidate: () => {}, remove: () => {}, register: () => Terminable.Empty
})

// Bass has an insert sidechained from Drums, ducks Pad through Pad's compressor and owns a region
const setup = async () => {
    const {Project, EffectFactories} = await import("@opendaw/studio-core")
    const skeleton = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
    const project = Project.fromSkeleton({
        audioContext: undefined, audioWorklets: undefined, sampleManager: sampleManager(),
        soundfontManager: undefined, sampleService: undefined, soundfontService: undefined
    } as never, skeleton)
    const {api} = project
    project.editing.modify(() => {
        const drums = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Drums"})
        const bass = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Bass"})
        const compressor = api.insertEffect(bass.audioUnitBox.audioEffects, EffectFactories.Compressor)
        asInstanceOf(PluginBoxes.fieldAt(asInstanceOf(compressor, EffectDeviceSchemaBox), "sideChain"), PointerField).refer(drums.audioUnitBox)
        const pad = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Pad"})
        const duck = api.insertEffect(pad.audioUnitBox.audioEffects, EffectFactories.Compressor)
        asInstanceOf(PluginBoxes.fieldAt(asInstanceOf(duck, EffectDeviceSchemaBox), "sideChain"), PointerField).refer(bass.audioUnitBox)
        const region = api.createNoteRegion({trackBox: bass.trackBox, position: 0, duration: PPQN.Bar, name: "Riff"})
        api.createNoteEvent({owner: region, position: 0, duration: PPQN.SemiQuaver, pitch: 36})
    })
    const host: ScriptHostProtocol = {
        openProject: () => panic("unexpected"), applyUpdates: () => panic("unexpected"), hasProject: async () => true,
        fetchProject: async () => ({buffer: ProjectSkeleton.encode(project.boxGraph) as ArrayBuffer, name: "Live"}),
        showInfo: async () => {}, addSample: () => panic("unexpected"), listSamples: async () => [],
        renderMixdown: () => panic("unexpected"), saveFile: () => panic("unexpected"), fetchPreset: () => panic("unexpected"),
        fetchTubularVoice: () => panic("unexpected"), fetchAddition: () => panic("unexpected")
    }
    return {project, executor: new AgentScriptExecutor(host)}
}

const Migrate = [
    "const project = await openDAW.getProject()",
    "const old = project.findInstrumentUnit('Bass')",
    "if (old === null) {throw new Error('no bass')}",
    "const fresh = project.addInstrumentUnit('Nano', {label: 'Bass (new)'})",
    "const source = old.noteTracks[0].regions[0]",
    "const region = fresh.noteTracks[0].addRegion({position: 0, duration: source.duration})",
    "source.events.forEach(event => region.addEvent({position: event.position, duration: event.duration, pitch: event.pitch}))",
    "old.remove()",
    "fresh.label = 'Bass'"
].join("\n")

const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, sourceMap: true, moduleDetection: ts.ModuleDetectionKind.Force
}

const transpile = async (code: string): Promise<ScriptCompilation> => {
    const {outputText, sourceMapText} = ts.transpileModule(code, {compilerOptions, fileName: "main.ts"})
    return {diagnostics: [], output: ScriptCompiler.toOutput([{name: "main.js", text: outputText}, {name: "main.js.map", text: sourceMapText ?? ""}])}
}

const runnerFor = (project: Project, executor: AgentScriptExecutor, routing?: Provider<string>): AgentScriptRunner => new AgentScriptRunner({
    compile: transpile, routing,
    execute: (js, context) => executor.executeAgentScript(js, context),
    target: () => Option.wrap({boxGraph: project.boxGraph, editing: project.editing, loadScriptDevices: () => {}}),
    context: () => ({sampleRate: 48000, baseFrequency: 440}),
    discardUnusedSamples: async () => {},
    settlePlugins: async () => [],
    terminate: () => {}
})

// Like the studio's views, resolves an adapter while the graph announces the pointer changes, after the unit is gone
const resolveRemovedUnits = (project: Project): Terminable => project.rootBox.audioUnits.pointerHub.subscribe({
    onAdded: () => {},
    onRemoved: pointer => {project.boxAdapters.adapterFor(pointer.box, AudioUnitBoxAdapter)}
})

const labels = (project: Project): ReadonlyArray<string> =>
    project.rootBoxAdapter.audioUnits.adapters().map(unit => unit.label)

describe("applying a edit", () => {
    it("describes the actual group, return and master routes on both apply paths and preserves the original receipt", async () => {
        const {InspectRouting} = await import("@/agent/inspect/InspectRouting")
        const {project, executor} = await setup()
        const runner = runnerFor(project, executor, () => InspectRouting.summary(project))
        const code = [
            "const p = await openDAW.getProject()",
            "const group = p.addGroupUnit({label:'Layers'})",
            "const room = p.addAuxUnit({label:'Room'})",
            "for (const label of ['Bass', 'Pad']) {",
            "    const unit = p.findInstrumentUnit(label)",
            "    unit.output = group",
            "    unit.addSend(room, {amount:-10})",
            "}"
        ].join("\n")
        const dry = await runner.run({code, apply: false})
        expect(dry.ok).toBe(true)
        expect(dry.changeSummary.some(line => line.startsWith("Routing"))).toBe(false)
        const first = await runner.run({code, apply: true, editId: "group"})
        expect(first.error).toBeNull()
        const routing = first.changeSummary.at(-1)
        expect(routing).toContain("direct to master (3)")
        expect(routing).toContain("Layers ← [Bass, Pad]")
        expect(routing).toContain("Room (2 sends)")
        const prepared = await runner.prepareCandidate([
            "const p = await openDAW.getProject()",
            "p.findInstrumentUnit('Bass').label = 'Sub'"
        ].join("\n"))
        await prepared.release()
        expect(prepared.result.error).toBeNull()
        const candidateId = runner.retainCandidate(prepared).id
        const second = await runner.run({candidateId, apply: true, editId: "rename"})
        expect(second.error).toBeNull()
        expect(second.changeSummary.at(-1)).toContain("Layers ← [Sub, Pad]")
        const retry = await runner.run({code, apply: true, editId: "group"})
        expect(retry.changeSummary).toEqual(first.changeSummary)
        expect(project.editing.undo()).toBe(true)
        expect(InspectRouting.summary(project)).toBe(routing)
        runner.terminate()
    })
    it("records a committed edit even when the routing readback fails", async () => {
        const {project, executor} = await setup()
        const runner = runnerFor(project, executor, () => panic("readback failed"))
        const result = await runner.run({code: Migrate, apply: true, editId: "migrate"})
        expect(result.applied).toBe(true)
        expect(result.notices.join(" ")).toContain("readback failed")
        const retry = await runner.run({code: Migrate, apply: true, editId: "migrate"})
        expect(retry.notices.join(" ")).toContain("Already applied")
        runner.terminate()
    })
    it("migrates a unit with dependents into one undo step", async () => {
        const {project, executor} = await setup()
        const before = project.boxGraph.checksum()
        const result = await runnerFor(project, executor).run({code: Migrate, apply: true})
        expect(result.error).toBeNull()
        expect(result.applied).toBe(true)
        expect(labels(project).filter(label => label === "Bass")).toHaveLength(1)
        expect(project.editing.undo()).toBe(true)
        expect(Arrays.equals(project.boxGraph.checksum(), before)).toBe(true)
    })
    it("leaves the project exactly as before when the replay throws, and a retry applies", async () => {
        const {project, executor} = await setup()
        const before = project.boxGraph.checksum()
        const boxes = project.boxGraph.boxes().length
        const listener = resolveRemovedUnits(project)
        const failed = await runnerFor(project, executor).run({code: Migrate, apply: true})
        listener.terminate()
        expect(failed.applied).toBe(false)
        expect(failed.ok).toBe(false)
        expect(failed.error?.message).toContain("already deleted box")
        expect(failed.error?.message).toContain("unchanged")
        expect(Arrays.equals(project.boxGraph.checksum(), before)).toBe(true)
        expect(project.boxGraph.boxes()).toHaveLength(boxes)
        expect(labels(project)).toContain("Bass")
        const retried = await runnerFor(project, executor).run({code: Migrate, apply: true})
        expect(retried.error).toBeNull()
        expect(retried.applied).toBe(true)
        expect(project.editing.undo()).toBe(true)
        expect(Arrays.equals(project.boxGraph.checksum(), before)).toBe(true)
    })
})
