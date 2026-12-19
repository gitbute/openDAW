import {describe, expect, it} from "vitest"
import {asInstanceOf, isDefined, Option, Terminable, UUID} from "@opendaw/lib-std"
import {WclapDeviceBox, WclapInstrumentBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {ProjectSkeleton} from "@opendaw/studio-adapters"
import {PPQN} from "@opendaw/lib-dsp"
import type {ScriptAddition, ScriptHostProtocol, ScriptWclapAnswer, ScriptWclapParameter, ScriptWclapQuery} from "@opendaw/studio-scripting"
import type {ProjectEnv} from "@opendaw/studio-core"

// listen's sound and probe's effects build their sandbox with WebCLAPs: the plugin's parameters come from the host's
// inspection instance, by path, label or id, a text through the plugin's parser

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

const createEnv = (): ProjectEnv => ({
    audioContext: undefined, audioWorklets: undefined, soundfontManager: undefined, sampleService: undefined,
    soundfontService: undefined,
    sampleManager: {
        getOrCreate: (uuid: UUID.Bytes) => ({
            get data() {return Option.None}, get peaks() {return Option.None}, get uuid() {return uuid},
            get state() {return {type: "idle"} as const}, invalidate() {}, subscribe: () => Terminable.Empty
        }),
        record: () => {}, invalidate: () => {}, remove: () => {}, register: () => Terminable.Empty
    }
}) as unknown as ProjectEnv

const Synth: ReadonlyArray<ScriptWclapParameter> = [
    {id: 10, name: "Cutoff", module: "Filter", flags: 0, min: 20, max: 20000, defaultValue: 1000, value: 1000, text: "1000 Hz", steps: []},
    {id: 11, name: "Decay", module: "Envelope 1", flags: 0, min: 0, max: 5, defaultValue: 0.2, value: 0.2, text: "0.2 s", steps: []},
    {id: 12, name: "Decay", module: "Envelope 2", flags: 0, min: 0, max: 5, defaultValue: 0.2, value: 0.2, text: "0.2 s", steps: []}
]
const Compressor: ReadonlyArray<ScriptWclapParameter> = [
    {id: 1, name: "Threshold", module: "", flags: 0, min: 0, max: 1, defaultValue: 0.5, value: 0.5, text: "-32.0", steps: []}
]
const Empty: ScriptWclapAnswer = {parameters: [], presets: [], texts: [], value: null, state: null}

const Additions: Readonly<Record<string, ScriptAddition>> = {
    "wclap:com.test.synth": {type: "wclap", role: "instrument", url: "opfs:/wclaps/synth", clapId: "com.test.synth", name: "Synth"},
    "wclap:com.test.comp": {type: "wclap", role: "audio-effect", url: "opfs:/wclaps/comp", clapId: "com.test.comp", name: "Comp"}
}

const unavailable = (): Promise<never> => Promise.reject(new Error("not available in tests"))

const host: ScriptHostProtocol = {
    openProject: () => {}, applyUpdates: () => {}, hasProject: () => Promise.resolve(false), fetchProject: unavailable,
    showInfo: () => Promise.resolve(), addSample: unavailable, listSamples: unavailable, renderMixdown: unavailable,
    saveFile: unavailable, fetchPreset: unavailable, fetchTubularVoice: unavailable,
    fetchAddition: async (id: string) => Additions[id] ?? Promise.reject(new Error(`unknown ${id}`)),
    queryWclap: async (query: ScriptWclapQuery): Promise<ScriptWclapAnswer> => {
        const parameters = query.clapId === "com.test.synth" ? Synth : Compressor
        switch (query.type) {
            case "describe":
                return {...Empty, parameters, presets: ["Leads/Sync Pluck"]}
            case "texts":
                return {...Empty, texts: query.values.map(({value}) => String(value))}
            case "parse":
                return {...Empty, value: query.text === "-18 dB" ? 0.3 : null}
            case "preset":
                expect(query.name).toBe("Leads/Sync Pluck")
                return {...Empty, state: new Int8Array([7]), parameters: parameters.map(parameter => ({...parameter, value: 3000}))}
        }
    }
}

const {SoundSandbox} = await import("./SoundSandbox")
const {MixVariations} = await import("./MixVariations")
const {InspectProject} = await import("@/agent/inspect/InspectProject")
const {ProjectImpl} = await import("@opendaw/studio-scripting")

describe("WebCLAP sandboxes", () => {
    it("reads back a preset override by exact module path at stored precision", async () => {
        const value = 0.612345
        const project = await SoundSandbox.build(host, createEnv(), {
            sound: {
                device: "wclap:com.test.synth", preset: "Leads/Sync Pluck", code: undefined,
                params: [{path: "Envelope 2/Decay", value}]
            },
            effects: [], notes: [], bpm: 120, bars: 1
        })
        const result = await InspectProject.create(() => project).execute({
            focus: SoundSandbox.UnitLabel, controls: ["Envelope 2/Decay", "Filter/Cutoff"]
        })
        expect(result.ok).toBe(true)
        const first = result.content[0]
        if (first.type !== "inputText") {throw new Error("Expected stored values as text")}
        expect(JSON.parse(first.text)).toMatchObject({
            plugins: [{
                device: "wclap:com.test.synth", controls: expect.arrayContaining([
                    {id: 12, path: "Envelope 2/Decay", value: expect.closeTo(value, 6)},
                    {id: 10, path: "Filter/Cutoff", value: 3000}
                ])
            }]
        })
        expect(first.text).not.toContain("Envelope 1/Decay")
        project.terminate()
    })

    it("loads a full patch path together with a replacement phrase on the project copy", async () => {
        const notes = [{pitch: 60, position: 0, duration: 4, velocity: 1}]
        const source = await SoundSandbox.build(host, createEnv(), {
            sound: {device: "wclap:com.test.synth", preset: undefined, code: undefined, params: []},
            effects: [], notes, bpm: 120, bars: 1
        })
        const before = new Uint8Array(source.toArrayBuffer())
        const copy = await MixVariations.build(host, createEnv(), source, SoundSandbox.UnitLabel,
            {device: undefined, preset: "Leads/Sync Pluck", code: undefined, params: []}, [],
            {startPpqn: 0, endPpqn: PPQN.Bar, notes: [{...notes[0], pitch: 67}]})
        const preview = new ProjectImpl(host, ProjectSkeleton.decode(copy.toArrayBuffer()), "Preview")
        const unit = preview.findInstrumentUnit(SoundSandbox.UnitLabel, "Wclap")
        expect(unit?.instrument.parameter("Cutoff").value).toBe(3000)
        const active = unit?.noteTracks.flatMap(track => track.regions.filter(region => !region.mute))
        expect(active).toMatchObject([{events: [{pitch: 67}]}])
        expect(new Uint8Array(source.toArrayBuffer())).toEqual(before)
        copy.terminate()
        source.terminate()
    })
    it("builds a WebCLAP sound with a preset, params by path, label and id, and a WebCLAP effect with a text value", async () => {
        const project = await SoundSandbox.build(host, createEnv(), {
            sound: {
                device: "wclap:com.test.synth", preset: "Leads/Sync Pluck", code: undefined,
                params: [{path: "Envelope 2/Decay", value: 1.5}, {path: "11", value: 0.5}, {path: "cutoff", value: 440}]
            },
            effects: [{device: "wclap:com.test.comp", code: undefined, params: [{path: "Threshold", value: "-18 dB"}]}],
            notes: [{pitch: 60, position: 0, duration: 4, velocity: 1}], bpm: 120, bars: 1
        })
        const boxes = project.boxGraph.boxes()
        const synth = asInstanceOf(boxes.find(box => box instanceof WclapInstrumentBox), WclapInstrumentBox)
        expect([synth.url.getValue(), synth.clapId.getValue(), [...synth.pluginState.getValue()]]).toEqual(["opfs:/wclaps/synth", "com.test.synth", [7]])
        const valueOf = (owner: WclapInstrumentBox | WclapDeviceBox, id: number): number => asInstanceOf(owner.parameters.pointerHub.incoming()
            .map(({box}) => box).find(box => box instanceof WclapParameterBox && box.clapId.getValue() === id), WclapParameterBox).value.getValue()
        expect([valueOf(synth, 10), valueOf(synth, 11), valueOf(synth, 12)]).toEqual([440, 0.5, 1.5])
        const comp = asInstanceOf(boxes.find(box => box instanceof WclapDeviceBox), WclapDeviceBox)
        expect(valueOf(comp, 1)).toBeCloseTo(0.3)
        project.terminate()
    })

    it("names the ambiguous label and the unreadable text", async () => {
        const spec = (path: string, value: number | string) => ({
            sound: {device: "wclap:com.test.synth", preset: undefined, code: undefined, params: [{path, value}]},
            effects: [], notes: [], bpm: 120, bars: 1
        })
        await expect(SoundSandbox.build(host, createEnv(), spec("Decay", 1))).rejects.toThrow(/"Envelope 1\/Decay" \(id 11\)/)
        await expect(SoundSandbox.build(host, createEnv(), spec("Cutoff", "loud"))).rejects.toThrow(/cannot read 'loud'/)
    })

    it("collects unknown and doubled paths as warnings when asked", async () => {
        const warnings: Array<string> = []
        const project = await SoundSandbox.build(host, createEnv(), {
            sound: {
                device: "wclap:com.test.synth", preset: undefined, code: undefined,
                params: [{path: "Play Mode", value: 1}, {path: "cutoff", value: 440}, {path: "Filter/Cutoff", value: 880}]
            },
            effects: [], notes: [], bpm: 120, bars: 1
        }, warnings)
        expect(warnings).toHaveLength(2)
        expect(warnings[0]).toMatch(/No parameter 'Play Mode'.*\(skipped, the render ran without it\)/)
        expect(warnings[1]).toMatch(/'cutoff' and 'Filter\/Cutoff' both set/)
        project.terminate()
    })
})
