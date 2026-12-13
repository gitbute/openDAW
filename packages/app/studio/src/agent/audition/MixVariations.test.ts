import {PluginBoxes} from "@opendaw/studio-adapters"
import {Float32Field, SchemaBox} from "@opendaw/lib-box"
import {asInstanceOf} from "@opendaw/lib-std"
import {describe, expect, it} from "vitest"
import {isDefined, Option, Terminable, UUID} from "@opendaw/lib-std"
import {NoteEventBox} from "@opendaw/studio-boxes"
import type {ScriptHostProtocol} from "@opendaw/studio-scripting"
import type {Project, ProjectEnv} from "@opendaw/studio-core"
import type {AgentRender} from "@/agent/listen/AgentRender"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

// studio-core extends AudioWorkletNode at module load, so these are imported after the stub above
const {AuditionSandbox} = await import("./AuditionSandbox")
const {MixVariations} = await import("./MixVariations")

const createEnv = (): ProjectEnv => ({
    audioContext: undefined, audioWorklets: undefined, soundfontManager: undefined, sampleService: undefined,
    soundfontService: undefined,
    sampleManager: {
        getOrCreate: (uuid: UUID.Bytes) => ({
            get data() {return Option.None},
            get peaks() {return Option.None},
            get uuid() {return uuid},
            get state() {return {type: "idle"} as const},
            invalidate() {},
            subscribe: () => Terminable.Empty
        }),
        record: () => {}, invalidate: () => {}, remove: () => {}, register: () => Terminable.Empty
    }
}) as unknown as ProjectEnv

const unavailable = (): Promise<never> => Promise.reject(new Error("not available in tests"))

const host: ScriptHostProtocol = {
    openProject: () => {}, applyUpdates: () => {}, hasProject: () => Promise.resolve(false), fetchProject: unavailable,
    showInfo: () => Promise.resolve(), addSample: unavailable, listSamples: unavailable, renderMixdown: unavailable,
    saveFile: unavailable, fetchPreset: unavailable, fetchTubularVoice: unavailable, fetchAddition: unavailable,
    queryWclap: unavailable
}

const plugins = (project: Project, name: string) => project.boxGraph.boxes()
    .filter((box): box is SchemaBox => box instanceof SchemaBox && box.name === name)

const boxesOf = <T>(source: Project, type: new (...args: never[]) => T): ReadonlyArray<T> =>
    source.boxGraph.boxes().filter((box): box is T & typeof box => box instanceof type)

const sourceProject = (): Promise<Project> => AuditionSandbox.build(host, createEnv(), {
    sound: {device: "Vaporisateur", preset: undefined, code: undefined, params: [{path: "cutoff", value: 2000}]},
    effects: [{device: "Reverb", code: undefined, params: []}],
    notes: [{pitch: 36, position: 0, duration: 2, velocity: 1}, {pitch: 36, position: 4, duration: 2, velocity: 1}],
    bpm: 145, bars: 1
})

describe("MixVariations", () => {
    it("swaps the unit's instrument in a copy, keeping its notes and effects, the source untouched", async () => {
        const source = await sourceProject()
        const copy = await MixVariations.build(host, createEnv(), source, AuditionSandbox.UnitLabel,
            {device: "Nano", preset: undefined, code: undefined, params: []})
        expect(plugins(copy, "NanoDeviceBox")).toHaveLength(1)
        expect(plugins(copy, "VaporisateurDeviceBox")).toHaveLength(0)
        expect(boxesOf(copy, NoteEventBox)).toHaveLength(2)
        expect(plugins(copy, "ReverbDeviceBox")).toHaveLength(1)
        expect(plugins(source, "VaporisateurDeviceBox")).toHaveLength(1)
        expect(plugins(source, "NanoDeviceBox")).toHaveLength(0)
    })
    it("auditions sample and community catalogue ids on the same existing part", async () => {
        const source = await sourceProject()
        const uuid = UUID.toString(UUID.generate())
        const library: ScriptHostProtocol = {
            ...host,
            listSamples: async () => [{uuid, name: "Test", duration: 0.4, bpm: 0, sample_rate: 44100, origin: "openDAW"}],
            fetchAddition: async () => ({type: "script", device: "Apparat", name: "Voice", code: "class Processor { process() {} }"})
        }
        for (const [device, box] of [[`sample:${uuid}`, "NanoDeviceBox"], ["community:voice", "ApparatDeviceBox"]]) {
            const copy = await MixVariations.build(library, createEnv(), source, AuditionSandbox.UnitLabel,
                {device, preset: undefined, code: undefined, params: []})
            expect(copy.boxGraph.boxes().some(entry => entry.name === box)).toBe(true)
            expect(boxesOf(copy, NoteEventBox)).toHaveLength(2)
            expect(plugins(copy, "ReverbDeviceBox")).toHaveLength(1)
            copy.terminate()
        }
        expect(plugins(source, "VaporisateurDeviceBox")).toHaveLength(1)
        source.terminate()
    })
    it("changes parameters of the current instrument and refuses unknown units and instruments", async () => {
        const source = await sourceProject()
        const copy = await MixVariations.build(host, createEnv(), source, AuditionSandbox.UnitLabel,
            {device: undefined, preset: undefined, code: undefined, params: [{path: "cutoff", value: 500}]})
        expect(asInstanceOf(PluginBoxes.fieldAt(plugins(copy, "VaporisateurDeviceBox")[0], "cutoff"), Float32Field).getValue()).toBe(500)
        expect(asInstanceOf(PluginBoxes.fieldAt(plugins(source, "VaporisateurDeviceBox")[0], "cutoff"), Float32Field).getValue()).toBe(2000)
        await expect(MixVariations.build(host, createEnv(), source, "Kick", {device: "Nano", preset: undefined, code: undefined, params: []}))
            .rejects.toThrow(/no instrument unit/)
        await expect(MixVariations.build(host, createEnv(), source, AuditionSandbox.UnitLabel, {device: "Moog", preset: undefined, code: undefined, params: []}))
            .rejects.toThrow(/Unknown instrument/)
    })
    it("scales one unit's stem and its share of the mix", () => {
        const bass = new Float32Array([0.1, 0.2]), lead = new Float32Array([0.3, 0.3])
        const mix = new Float32Array([0.4, 0.5])
        const render = {
            mix: [mix, mix], stems: [{label: "Bass", channels: [bass, bass]}, {label: "Lead", channels: [lead, lead]}]
        } as unknown as AgentRender
        const matched = MixVariations.matchUnit(render, "bass", 2)
        expect(Array.from(matched.mix[1])).toEqual([0.5, 0.7].map(value => expect.closeTo(value, 5)))
        expect(Array.from(matched.stems[0].channels[0])).toEqual([0.2, 0.4].map(value => expect.closeTo(value, 5)))
        expect(matched.stems[1]).toBe(render.stems[1])
        expect(MixVariations.matchUnit(render, "Pad", 2)).toBe(render)
        const louder = MixVariations.matchMix(render, 2)
        expect(Array.from(louder.mix[0])).toEqual([0.8, 1.0].map(value => expect.closeTo(value, 5)))
        expect(Array.from(louder.stems[1].channels[0])).toEqual([0.6, 0.6].map(value => expect.closeTo(value, 5)))
    })
    it("parses variations and rejects empty or duplicate ones", () => {
        expect(MixVariations.parse({unit: "Bass", variations: [{label: "a", device: "wclap:org.surge-synth-team.surge-xt"}]}).result().variations[0])
            .toMatchObject({kind: "sound", sound: {device: "wclap:org.surge-synth-team.surge-xt"}})
        expect(MixVariations.parse({unit: "Reverb", variations: [{label: "without", mute: true}, {label: "b", preset: "x"}]}).result().variations)
            .toEqual([{kind: "mute", label: "without"}, expect.objectContaining({kind: "sound", label: "b"})])
        expect(MixVariations.parse({unit: "Bass", variations: [{label: "a", mute: true, preset: "x"}]}).failureReason()).toMatch(/of their own/)
        expect(MixVariations.parse({unit: "Bass", variations: [{label: "a", mute: "yes"}]}).failureReason()).toMatch(/true or false/)
        expect(MixVariations.parse({unit: "Bass", variations: [{label: "a", mute: false}]}).failureReason()).toMatch(/changes nothing/)
        expect(MixVariations.parse({unit: "Bass", variations: [{label: "a", preset: "x"}, {label: "a", preset: "y"}]}).failureReason()).toMatch(/taken/)
        expect(MixVariations.parse({unit: "", variations: []}).isFailure()).toBe(true)
    })
})
