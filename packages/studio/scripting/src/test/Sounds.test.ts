import {describe, expect, it} from "vitest"
import {asDefined} from "@opendaw/lib-std"
import {AgentScriptExecutor} from "../agent/AgentScriptExecutor"
import {createFixture, sample} from "./Fixture"

describe("Sound helpers", () => {
    it("records a typed sound and its notes together and keeps parameter order", async () => {
        const {host, project, api} = createFixture()
        project.openInStudio()
        const result = await new AgentScriptExecutor(host).executeAgentScript(`
            const project = await openDAW.getProject()
            const unit = await openDAW.addSound(project, {device: "stock:Vaporisateur", params: [
                {path: "cutoff", value: 260}, {path: "noise.volume", value: null}, {path: "cutoff", value: 470}
            ]}, {label: "New"})
            unit.noteTracks[0].addRegion({duration: 3840}).addEvent({pitch: 57})
        `, {sampleRate: 48000, baseFrequency: 440})
        expect(result.error).toBeNull()
        expect((await api.getProject()).instrumentUnits).toHaveLength(0)
        const {updates, checksum} = asDefined(result.edits)
        host.applyUpdates(updates, checksum)
        const unit = asDefined((await api.getProject()).findInstrumentUnit("New", "Vaporisateur"))
        expect(unit.instrument.cutoff).toBe(470)
        expect(unit.instrument.noise.volume).toBe(-Infinity)
        expect(unit.noteTracks[0].regions[0].events[0].pitch).toBe(57)
    })

    it("keeps the channel, effects, sends, routing, notes and unrelated automation when applying a full preset", async () => {
        const {host, project} = createFixture()
        const source = project.addInstrumentUnit("Vaporisateur", {}, {cutoff: 670})
        source.addAudioEffect("Reverb")
        source.noteTracks[0].addRegion({duration: 3840}).addEvent({pitch: 67})
        const buffer = source.encodePreset({effects: true, timeline: true})
        host.presets.set("lead", {uuid: "lead", category: "audio-unit", name: "Preset", buffer})
        const unit = project.addInstrumentUnit("Nano", {label: "Lead"})
        const region = unit.noteTracks[0].addRegion({duration: 3840})
        const group = project.addGroupUnit()
        unit.output = group
        const send = unit.addSend(project.addAuxUnit())
        const delay = unit.addAudioEffect("Delay")
        const pitch = unit.addMIDIEffect("Pitch")
        const lane = unit.addValueTrack(delay, "feedback")
        await unit.setSound({device: "preset:lead"})
        expect(project.findInstrumentUnit("Lead", "Vaporisateur")?.instrument.cutoff).toBe(670)
        expect(unit.noteTracks[0].regions).toEqual([region])
        expect(unit.valueTracks).toEqual([lane])
        expect(unit.output).toBe(group)
        expect(unit.sends).toEqual([send])
        expect(unit.midiEffects).toEqual([pitch])
        expect(unit.audioEffects).toEqual([delay])
    })

    it("guards both Apparat parameter removal and instrument replacement", async () => {
        const {api, project} = createFixture()
        const code = "// @param gain 0.5\nclass Processor {}"
        const unit = await api.addSound(project, {device: "Apparat", code, params: [{path: "gain", value: 0.25}]})
        if (!unit.hasInstrument("Apparat")) {throw Error("Expected Apparat")}
        const gain = unit.instrument.parameter("gain")
        expect(gain.value).toBe(0.25)
        const lane = unit.addValueTrack(gain, "value")
        const lfo = project.addModulator("LFO")
        const link = lfo.assign(gain, "value")
        await expect(unit.setSound({code: "class Processor {}"})).rejects.toThrow(lane.uuid)
        await expect(unit.setSound({device: "Nano"})).rejects.toThrow(link.uuid)
        await unit.setSound({params: [{path: "gain", value: 0.75}]})
        expect(gain.value).toBe(0.75)
        expect(unit.valueTracks).toEqual([lane])
        expect(lfo.modulations).toEqual([link])
        await unit.setSound({device: "Nano"}, {acceptLosses: true})
        expect(unit.valueTracks).toHaveLength(0)
        expect(lfo.modulations).toHaveLength(0)
    })

    it("uses sample defaults before overrides and limits parameter paths to the instrument", async () => {
        const {api, project, host} = createFixture()
        const kick = sample()
        host.samples.push(kick)
        const unit = await api.addSound(project, {device: `sample:${kick.uuid}`, params: [{path: "fixedPitch", value: false}]})
        expect(unit.instrument).toMatchObject({key: "Nano", oneShot: true, fixedPitch: false, sample: kick})
        await expect(unit.setSound({params: [{path: "audioUnit.mute", value: true}]})).rejects.toThrow(/unknown property/)
        expect(unit.mute).toBe(false)
    })
})
