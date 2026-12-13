import {beforeAll, describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {PresetEncoder, PresetHeader} from "@opendaw/studio-adapters"
import {WclapInstrumentBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {createFixture, impl, installStockScripts, sample} from "./Fixture"
import type {Korpus} from "../PluginApi"
import {AnyAudioEffect, AnyInstrument, AnyMIDIEffect, InstrumentAudioUnit, WclapDevice, WclapInstrument} from "../Api"
import {InstrumentAudioUnitImpl} from "../impl/AudioUnits"
import {Facade} from "../impl/Common"

beforeAll(installStockScripts)

// What WclapParameters.reconcile writes once the engine reports the loaded plugin's parameters
const reportParameters = (device: unknown, params: ReadonlyArray<{ label: string, min: number, max: number, value: number, flags?: number }>) => {
    const box = (device as Facade<WclapInstrumentBox>).box
    const graph = box.graph
    graph.beginTransaction()
    params.forEach(({label, min, max, value, flags}, index) => WclapParameterBox.create(graph, UUID.generate(), param => {
        param.owner.refer(box.parameters)
        param.label.setValue(label)
        param.clapId.setValue(index)
        param.min.setValue(min)
        param.max.setValue(max)
        param.defaultValue.setValue(value)
        param.value.setValue(value)
        param.flags.setValue(flags ?? 0)
    }))
    graph.endTransaction()
}

describe("openDAW.add", () => {
    it("adds stock instruments to the project and stock effects to a unit's chain", async () => {
        const {api, project} = createFixture()
        const korpus = await api.add("stock:Korpus", project)
        expect(korpus.key).toBe("Korpus")
        const unit = korpus.audioUnit as InstrumentAudioUnit
        await api.add("stock:Delay", unit)
        await api.add("stock:Reverb", unit, 0)
        await api.add("stock:Arpeggio", unit)
        expect(unit.audioEffects.map(effect => effect.key)).toEqual(["Reverb", "Delay"])
        expect(unit.midiEffects.map(effect => effect.key)).toEqual(["Arpeggio"])
        await expect(api.add("stock:Delay", project)).rejects.toThrow(/is an effect/)
        await expect(api.add("stock:Nano", unit)).rejects.toThrow(/is an instrument/)
        await expect(api.add("stock:Nope", project)).rejects.toThrow(/no stock device/)
        await expect(api.add("stock:Wclap", project)).rejects.toThrow(/wclap:<clapId>/)
        await expect(api.add("sample:abc", project)).rejects.toThrow(/samples are not devices/)
        await expect(api.add("foo:bar", project)).rejects.toThrow(/unknown id/)
    })

    it("installs WebCLAP instruments, audio and note effects the host resolved", async () => {
        const {api, host, project} = createFixture()
        host.additions.set("wclap:com.test.synth", {type: "wclap", role: "instrument", url: "opfs:/wclap/a", clapId: "com.test.synth", name: "Test Synth"})
        host.additions.set("wclap:com.test.fx", {type: "wclap", role: "audio-effect", url: "opfs:/wclap/b", clapId: "com.test.fx", name: "Test FX"})
        host.additions.set("wclap:com.test.notes", {type: "wclap", role: "midi-effect", url: "opfs:/wclap/c", clapId: "com.test.notes", name: "Notes"})
        const synth = await api.add("wclap:com.test.synth", project) as WclapInstrument
        expect(synth.key).toBe("Wclap")
        expect(synth.clapId).toBe("com.test.synth")
        expect(synth.url).toBe("opfs:/wclap/a")
        expect(synth.label).toBe("Test Synth")
        expect(() => synth.parameters).toThrow(/has no parameters yet: await device.ready()/)
        expect(() => synth.parameter("Cutoff")).toThrow(/has no parameters yet: await device.ready()/)
        const unit = synth.audioUnit
        const fx = await api.add("wclap:com.test.fx", unit)
        const notes = await api.add("wclap:com.test.notes", unit)
        expect([fx.key, notes.key]).toEqual(["Wclap", "WclapMidi"])
        expect((fx as unknown as WclapDevice).clapId).toBe("com.test.fx")
        expect(unit.audioEffects.map(effect => effect.label)).toEqual(["Test FX"])
        expect(unit.midiEffects.map(effect => effect.label)).toEqual(["Notes"])
        await expect(api.add("wclap:com.test.fx", project)).rejects.toThrow(/is an effect/)
        expect(() => unit.addAudioEffect("Wclap")).toThrow(/openDAW.add/)
        expect(() => project.addInstrumentUnit("Wclap")).toThrow(/openDAW.add/)
    })

    it("installs community scripts into their host device", async () => {
        const {api, host, project} = createFixture()
        const code = "// @param drive 0.5\nclass Processor { process() {} }"
        host.additions.set("community:fuzz", {type: "script", device: "Werkstatt", code, name: "Fuzz"})
        host.additions.set("community:organ", {type: "script", device: "Apparat", code, name: "Organ"})
        const organ = await api.add("community:organ", project)
        expect(organ.key).toBe("Apparat")
        const fuzz = await api.add("community:fuzz", organ.audioUnit)
        expect(fuzz.key).toBe("Werkstatt")
        if (fuzz.key !== "Werkstatt") {throw new Error("expected Werkstatt")}
        expect(fuzz.label).toBe("Fuzz")
        expect(fuzz.parameters.map(parameter => parameter.label)).toEqual(["drive"])
        expect(fuzz.code).toContain("class Processor")
    })

    it("adds presets as new units or into a chain, and soundfonts as players", async () => {
        const {api, host, project} = createFixture()
        const scratch = createFixture().project
        const source = scratch.addInstrumentUnit("Neon", {label: "DL RHODES4"})
        const delay = source.addAudioEffect("Delay", {feedback: 0.7})
        host.additions.set("preset:lead", {type: "preset", preset: {
            uuid: "lead", name: "Lead", category: "instrument", buffer: PresetEncoder.encode((source as InstrumentAudioUnitImpl).box) as ArrayBuffer
        }})
        const addition = host.additions.get("preset:lead")
        if (addition?.type === "preset") {host.presets.set("lead", addition.preset)}
        host.additions.set("preset:echo", {type: "preset", preset: {
            uuid: "echo", name: "Echo", category: "audio-effect",
            buffer: PresetEncoder.encodeEffects([(delay as unknown as Facade).box], PresetHeader.ChainKind.Audio) as ArrayBuffer
        }})
        host.additions.set("soundfont:piano", {type: "soundfont", uuid: "0aab1f52-7d7a-4f0b-9c2d-3e6f7a8b9c0d", name: "Piano"})
        const lead = await api.add("preset:lead", project)
        expect(lead.key).toBe("Neon")
        const unit = lead.audioUnit
        expect(unit.label).toBe("Lead")
        expect(unit.noteTracks).toHaveLength(1)
        unit.addAudioEffect("Reverb")
        const keys = project.addInstrumentUnit("Vaporisateur", {label: "Keys"})
        await api.applyPreset(keys, "preset:lead")
        expect(keys.label).toBe("Keys")
        const plain = project.addInstrumentUnit("Vaporisateur")
        await api.applyPreset(plain, "lead")
        expect(plain.label).toBe("DL RHODES4")
        const echo = await api.add("preset:echo", unit, 0)
        expect(echo.key).toBe("Delay")
        expect(unit.audioEffects.map(effect => effect.key)).toEqual(["Delay", "Reverb"])
        const piano = await api.add("soundfont:piano", project)
        expect(piano.key).toBe("Soundfont")
        if (piano.key !== "Soundfont") {throw new Error("expected Soundfont")}
        expect(piano.file?.name).toBe("Piano")
        await expect(api.add("preset:echo", project)).rejects.toThrow(/is an effect/)
    })

    // live run 2026-12-01: a loop over Sampler preset ids read `.instrument` of the result and failed with
    // "Cannot read properties of undefined (reading 'groups')": add returns the instrument, its unit is `.audioUnit`
    it("adds several Sampler presets from a list of string ids, typed as instruments with their unit", async () => {
        const {api, host, project} = createFixture()
        const scratch = createFixture().project
        const ids: Array<string> = []
        for (const name of ["Balafon", "Conga", "Cowbells"]) {
            const sampler = scratch.addInstrumentUnit("Sampler", {label: name}).instrument
            sampler.addZone(sample(`${name} Low`), {keyLow: 0, keyHigh: 59})
            sampler.addZone(sample(`${name} High`), {keyLow: 60, group: sampler.addGroup({label: "Hits", roundRobin: 2})})
            const id = `preset:${name.toLowerCase()}`
            host.additions.set(id, {type: "preset", preset: {
                uuid: name, name, category: "instrument",
                buffer: PresetEncoder.encode((sampler.audioUnit as InstrumentAudioUnitImpl).box) as ArrayBuffer
            }})
            ids.push(id)
        }
        const out: Record<string, unknown> = {}
        for (const id of ids) {
            const added: AnyInstrument = await api.add(id, project)
            if (added.key !== "Sampler") {throw new Error(`expected a Sampler, got ${added.key}`)}
            const unit: InstrumentAudioUnit = added.audioUnit
            expect(unit.instrument).toBe(added)
            out[unit.label] = {groups: added.groups.map(group => [group.label, group.roundRobin]), zones: added.zones.length}
        }
        expect(out).toEqual({
            Balafon: {groups: [["Group 1", 0], ["Hits", 2]], zones: 2},
            Conga: {groups: [["Group 1", 0], ["Hits", 2]], zones: 2},
            Cowbells: {groups: [["Group 1", 0], ["Hits", 2]], zones: 2}
        })
        const reverb: AnyAudioEffect | AnyMIDIEffect = await api.add(String("stock:Reverb"), project.audioUnits[0])
        expect(reverb.key).toBe("Reverb")
    })
})

describe("WebCLAP parameters", () => {
    it("lists, sets and automates the parameters a loaded plugin reported", async () => {
        const {api, host, project} = createFixture()
        host.additions.set("wclap:com.test.synth", {type: "wclap", role: "instrument", url: "opfs:/wclap/a", clapId: "com.test.synth", name: "Synth"})
        const synth = await api.add("wclap:com.test.synth", project) as WclapInstrument
        reportParameters(synth, [
            {label: "Cutoff", min: 20, max: 20000, value: 1000},
            {label: "Resonance", min: 0, max: 1, value: 0.2},
            {label: "Gone", min: 0, max: 1, value: 0, flags: 1 << 2}
        ])
        expect(synth.parameters.map(({label, min, max, defaultValue}) => ({label, min, max, defaultValue}))).toEqual([
            {label: "Cutoff", min: 20, max: 20000, defaultValue: 1000},
            {label: "Resonance", min: 0, max: 1, defaultValue: expect.closeTo(0.2)}
        ])
        synth.parameter("cutoff").value = 440
        expect(synth.parameter("Cutoff").value).toBe(440)
        expect(() => synth.parameter("Drive")).toThrow(/Paths: Cutoff, Resonance/)
        const lane = synth.audioUnit.addValueTrack(synth.parameter("Cutoff"), "value")
        const info = lane.parameterInfo
        expect(info.min).toBe(20)
        expect(info.max).toBe(20000)
        expect(info.toNormalized(20000)).toBeCloseTo(1)
        lane.addRegion({position: 0, duration: 3840}).addEvent({position: 0, nativeValue: 10010})
        expect(lane.regions[0].events[0].value).toBeCloseTo(0.5)
        expect(impl(project).validate()).toBeUndefined()
    })

    it("reads projects holding WebCLAP devices and Korpus", async () => {
        const {api, host, project} = createFixture()
        host.additions.set("wclap:com.test.fx", {type: "wclap", role: "audio-effect", url: "opfs:/wclap/b", clapId: "com.test.fx", name: "FX"})
        const korpus = project.addInstrumentUnit("Korpus", {label: "Body"}, {exciter: 2, objectB: 1, tuneB: 7.02})
        const instrument: Korpus = korpus.instrument
        expect([instrument.exciter, instrument.objectB, instrument.tuneB]).toEqual([2, 1, expect.closeTo(7.02)])
        korpus.addValueTrack(instrument, "intensity")
        await api.add("wclap:com.test.fx", korpus)
        project.openInStudio()
        const reloaded = await api.getProject()
        const body = reloaded.findInstrumentUnit("Body")
        expect(body?.instrument.key).toBe("Korpus")
        expect(body?.audioEffects.map(effect => effect.key)).toEqual(["Wclap"])
    })
})
