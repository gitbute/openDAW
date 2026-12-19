import {describe, expect, it, vi} from "vitest"
import {Arrays, asInstanceOf, EmptyExec, isDefined, Option, panic, UUID} from "@opendaw/lib-std"
import {InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {WclapInstrumentBox} from "@opendaw/studio-boxes"
import {AgentScriptExecutor} from "@opendaw/studio-scripting"
import type {Project} from "@opendaw/studio-core"
import {AgentJson, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {AgentScriptRunner} from "@/agent/script/AgentScriptRunner"
import type {AgentRenderRequest} from "./AgentRender"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {Reflect.set(globalThis, "AudioWorkletNode", class {})}

const {Project: StudioProject} = await import("@opendaw/studio-core")
const {AgentRenderer} = await import("./AgentRenderer")
const {CompareProjectChanges} = await import("./CompareProjectChanges")

const bars = {from: 2, to: 2}
const change = {
    label: "Drums",
    code: [
        "const project = await openDAW.getProject()",
        "const group = project.addGroupUnit({label: 'Drums'})",
        "for (const unit of project.instrumentUnits) unit.output = group",
        "group.addAudioEffect('Compressor')"
    ].join("\n")
}

const setup = () => {
    const project = StudioProject.fromSkeleton(Object.create(null),
        ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false}))
    project.editing.modify(() => {
        project.api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Bass"})
        project.api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Lead"})
        project.timelineBox.bpm.setValue(120)
    })
    const trackId = UUID.toString(AgentRenderer.stemLabels(project)[1].unit.uuid)
    const unavailable = (): never => panic("Unexpected host call")
    const presets: Array<string> = []
    const executor = new AgentScriptExecutor({
        openProject: unavailable, applyUpdates: unavailable, hasProject: async () => true,
        fetchProject: async () => ({buffer: asInstanceOf(project.toArrayBuffer(), ArrayBuffer), name: "Live"}),
        showInfo: unavailable, showDialog: unavailable, addSample: unavailable, listSamples: unavailable,
        renderMixdown: unavailable, saveFile: unavailable, fetchPreset: unavailable, fetchTubularVoice: unavailable,
        fetchAddition: async () => ({
            type: "wclap", role: "instrument", url: "opfs:/wclaps/test", clapId: "test.synth", name: "Test"
        }),
        queryWclap: async query => {
            if (query.type === "preset") {presets.push(query.name)}
            return {parameters: [], presets: [], texts: [], value: null, state: new Int8Array([7, 4])}
        }
    })
    const execute = vi.spyOn(executor, "executeAgentScript")
    const cleanup = vi.fn(async () => {})
    const runner = new AgentScriptRunner({
        compile: async js => ({diagnostics: [], output: Option.wrap({js, sourceMap: Option.None})}),
        execute: (js, context) => executor.executeAgentScript(js, context),
        target: () => Option.wrap({boxGraph: project.boxGraph, editing: project.editing, loadScriptDevices: EmptyExec}),
        context: () => ({sampleRate: 48000, baseFrequency: 440}),
        discardUnusedSamples: cleanup, settlePlugins: async () => [], terminate: EmptyExec
    })
    const retain = vi.spyOn(runner, "retainCandidate")
    const state = {silentStem: false, silentMix: false, onRender: EmptyExec}
    const checksums: Array<Int8Array> = []
    const render = vi.fn((copy: Project, request: AgentRenderRequest, signal?: AbortSignal) => {
        expect(copy).not.toBe(project)
        checksums.push(copy.boxGraph.checksum())
        state.onRender()
        const level = checksums.length === 1 ? 0.1 : 0.2
        return AgentRenderer.render(copy, request, signal, {
            engine: async (_source, configuration, _start, frames) =>
                Array.from({length: 2 * Object.keys(configuration.stems ?? {}).length}, (_, channel) =>
                    new Float32Array(frames).map((_sample, frame) =>
                        (channel < 2 ? state.silentMix : state.silentStem) ? 0 : level * Math.sin(frame * 0.03)))
        })
    })
    const tool = CompareProjectChanges.create({
        project: () => project, render, supportsImages: () => false, analyze: unavailable
    }, runner)
    return {tool, project, trackId, state, runner, execute, cleanup, checksums, retain, render, presets}
}

const read = ({content}: AgentToolResult) => {
    const first = content[0]
    if (first.type !== "inputText") {return panic("Missing comparison text")}
    const payload: JsonObject = JSON.parse(first.text)
    const candidates = payload.candidates
    if (!Array.isArray(candidates)) {return panic(first.text)}
    return {payload, candidates: candidates.filter(AgentJson.isJsonObject)}
}

describe("compare_project_changes", () => {
    it("validates swaps before rendering a preview with matched clips and no candidate", async () => {
        const {project, runner, execute, retain} = setup()
        const origin = project.boxGraph.checksum()
        const render = vi.fn((target: Project, request: AgentRenderRequest, signal?: AbortSignal) =>
            AgentRenderer.render(target, request, signal, {
                engine: async (_source, configuration, _start, frames) =>
                    Array.from({length: 2 * Object.keys(configuration.stems ?? {}).length}, () => new Float32Array(frames).fill(0.1))
            }))
        const tool = CompareProjectChanges.create({
            project: () => project, render, supportsImages: () => false, analyze: () => ({mix: {lufs: -12}})
        }, runner)
        const swap = {unit: "Bass", variations: [{label: "without", mute: true}]}
        const invalid = await tool.execute({bars, swap: {...swap, variations: [{label: "unchanged"}]}})
        expect(invalid).toMatchObject({ok: false, content: [{text: expect.stringContaining("changes nothing")}]})
        expect(render).not.toHaveBeenCalled()
        const result = await tool.execute({bars, swap, audio: true})
        expect(result.ok).toBe(true)
        expect(result.content.map(entry => entry.type)).toEqual(["inputText", "inputAudio", "inputAudio"])
        const [first] = result.content
        if (first.type !== "inputText") {return panic("Missing preview text")}
        expect(JSON.parse(first.text)).toMatchObject({
            clipOrder: ["current", "without"], variations: [{label: "current"}, {label: "without", muted: true}]
        })
        expect(render.mock.calls.map(([, request]) => request.bars)).toEqual([bars, bars])
        expect(execute).not.toHaveBeenCalled()
        expect(retain).not.toHaveBeenCalled()
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
    })
    it("explains how to compare arrangements at a new tempo without applying the proposal", async () => {
        const {tool, project, render} = setup()
        const origin = project.boxGraph.checksum()
        const faster = {label: "Faster", code: "const project = await openDAW.getProject(); project.bpm = 140"}
        const response = await tool.execute({bars, changes: [faster]})
        const {candidates: [candidate]} = read(response)
        expect(response.ok).toBe(false)
        expect(candidate.error).toContain("edit_project first")
        expect(candidate).not.toHaveProperty("id")
        expect(render).toHaveBeenCalledTimes(1)
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
    })
    it("renders one captured group proposal, survives another proposal failing and applies exactly the measured graph", async () => {
        const {tool, project, runner, execute, cleanup, checksums, render} = setup()
        const origin = project.boxGraph.checksum()
        const broken = {label: "Broken", code: "throw Error('bad patch')"}
        const response = await tool.execute({bars, changes: [broken, change], audio: true})
        const {payload, candidates: [failed, grouped]} = read(response)
        expect(response.ok).toBe(true)
        expect(failed).toMatchObject({error: expect.stringContaining("bad patch")})
        expect(failed).not.toHaveProperty("id")
        expect(grouped).toMatchObject({audio: 1, audioGainDb: -6.02, expiresAt: expect.any(String), losses: []})
        expect(payload.clipOrder).toEqual(["current", "Drums"])
        expect(response.content.map(entry => entry.type)).toEqual(["inputText", "inputAudio", "inputAudio"])
        expect(render.mock.calls.map(([, request]) => request.bars)).toEqual([bars, bars])
        expect(cleanup).toHaveBeenCalledTimes(2)
        expect(Arrays.equals(checksums[0], origin)).toBe(true)
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
        if (typeof grouped.id !== "string") {return panic("Missing candidate ID")}
        const result = await runner.run({candidateId: grouped.id, apply: true, editId: "group"})
        expect(result.applied).toBe(true)
        expect(execute).toHaveBeenCalledTimes(2)
        expect(Arrays.equals(project.boxGraph.checksum(), checksums[1])).toBe(true)
        expect(project.editing.undo()).toBe(true)
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
    })
    it("replays the exact WebCLAP patch after explicit loss acceptance and restores automation on undo", async () => {
        const {tool, runner, project, trackId, checksums, presets} = setup()
        const code = [
            "const project = await openDAW.getProject()",
            "const lead = project.findInstrumentUnit('Lead')",
            "lead.addValueTrack(lead.instrument, 'cutoff').addRegion({duration: 3840})"
        ].join("\n")
        expect((await runner.run({code, apply: true, editId: "lane"})).applied).toBe(true)
        const origin = project.boxGraph.checksum()
        const preset = "Leads/Sync \"Pluck\""
        const {candidates: [patch]} = read(await tool.execute({bars, trackId, sounds: [{device: "wclap:test.synth", preset}]}))
        expect(patch).toMatchObject({id: expect.any(String), losses: [expect.stringContaining("Automation")]})
        const {id, losses} = patch
        if (typeof id !== "string" || !Array.isArray(losses)) {return panic("Missing ID or losses")}
        expect((await runner.run({candidateId: id, apply: true, editId: "refused"})).applied).toBe(false)
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
        const applied = await runner.run({candidateId: id, apply: true, acceptLosses: losses, editId: "patch"})
        expect(applied.applied).toBe(true)
        expect(presets).toEqual([preset])
        expect(Arrays.equals(project.boxGraph.checksum(), checksums[1])).toBe(true)
        const plugin = project.boxGraph.boxes().find(box => box instanceof WclapInstrumentBox)
        expect(plugin?.pluginState.getValue()).toEqual(new Int8Array([7, 4]))
        expect(project.editing.undo()).toBe(true)
        expect(Arrays.equals(project.boxGraph.checksum(), origin)).toBe(true)
    })
    it("checks the sound's own stem even when the rest of the mix is audible", async () => {
        const {tool, trackId, state, retain} = setup()
        state.silentStem = true
        const response = await tool.execute({bars, trackId, sounds: [{device: "Vaporisateur"}]})
        const {candidates: [candidate]} = read(response)
        expect(response.content).toHaveLength(1)
        expect(candidate).toMatchObject({previewOnly: expect.stringContaining("Silent"), silent: false})
        expect(retain).not.toHaveBeenCalled()
    })
    it("keeps data inside the sound literal and withholds IDs for silent mixes", async () => {
        const {tool, trackId, state, retain} = setup()
        const preset = "\"}; throw Error('injected'); //"
        const {candidates: [failure]} = read(await tool.execute({bars, trackId, sounds: [{preset}]}))
        expect(failure.error).toContain("Unexpected host call")
        state.silentMix = true
        const {candidates: [silent]} = read(await tool.execute({bars, changes: [change]}))
        expect(silent).toMatchObject({silent: true, previewOnly: expect.stringContaining("silent")})
        expect(retain).not.toHaveBeenCalled()
    })
    it("rejects invalid combinations and over-budget passages before rendering", async () => {
        const {tool, trackId, project, render, execute} = setup()
        const sounds = [{device: "Nano"}]
        const invalid: ReadonlyArray<JsonObject> = [
            {trackId}, {sounds}, {changes: [change], trackId, sounds}, {changes: [change, change]},
            {changes: [change], bars: {from: 1, to: 9}}, {trackId, sounds: Array(4).fill(sounds[0])},
            {changes: [change], audio: "yes"}, {changes: [change], apply: true}
        ]
        for (const args of invalid) {expect((await tool.execute({bars, ...args})).ok).toBe(false)}
        project.editing.modify(() => project.timelineBox.bpm.setValue(60))
        const alternatives = ["Nano", "Vaporisateur", "Vaporisateur"].map(device => ({device}))
        expect((await tool.execute({trackId, bars: {from: 1, to: 8}, sounds: alternatives, audio: true})).ok).toBe(false)
        expect(render).not.toHaveBeenCalled()
        expect(execute).not.toHaveBeenCalled()
    })
    it("releases a cancelled preview and never offers a candidate for a changed project", async () => {
        const {tool, state, retain, cleanup, project, checksums} = setup()
        const controller = new AbortController()
        state.onRender = () => {if (checksums.length === 2) {controller.abort()}}
        await expect(tool.execute({bars, changes: [change]}, controller.signal)).rejects.toThrow()
        expect(cleanup).toHaveBeenCalledOnce()
        state.onRender = () => project.editing.modify(() => project.timelineBox.bpm.setValue(130))
        expect((await tool.execute({bars, changes: [change]})).ok).toBe(false)
        expect(retain).not.toHaveBeenCalled()
    })
})
