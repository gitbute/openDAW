import {describe, expect, it} from "vitest"
import {PPQN} from "@opendaw/lib-dsp"
import {UUID} from "@opendaw/lib-std"
import {Box, Field} from "@opendaw/lib-box"
import {PresetEncoder, PresetHeader} from "@opendaw/studio-adapters"
import {
    AudioUnitBox,
    ModularBox,
    ModularDeviceBox,
    NoopInstrumentBox,
    RootBox,
    UnknownAudioEffectDeviceBox,
    UnknownMidiEffectDeviceBox,
    WclapDeviceBox,
    WclapInstrumentBox,
    WclapMidiEffectBox
} from "@opendaw/studio-boxes"
import {createFixture, impl} from "./Fixture"
import {Facade} from "../impl/Common"
import {InstrumentAudioUnit, Project} from "../Api"
import {PluginDevices} from "@opendaw/studio-adapters"

// Scripts cannot create these devices, so the tests build them in the box graph like a loaded project would hold them
// WebCLAP and Korpus are full devices in this fork (Wclap, WclapMidi, Korpus), only Modular, Noop and Unknown stay opaque
const boxOf = (facade: unknown): Box => (facade as Facade).box

const instrumentUnit = (project: Project, create: (host: Field) => Box): InstrumentAudioUnit => {
    const unit = project.addInstrumentUnit("Vaporisateur", {label: "Synth"})
    const {context} = impl(project)
    const unitBox = boxOf(unit) as AudioUnitBox
    context.edit(() => {
        boxOf(unit.instrument).delete()
        create(unitBox.input)
    })
    return unit
}

const wclapInstrument = (project: Project): InstrumentAudioUnit => instrumentUnit(project, host =>
    WclapInstrumentBox.create(impl(project).context.boxGraph, UUID.generate(), box => {
        box.host.refer(host)
        box.label.setValue("Plugin Synth")
    }))

describe("Unsupported devices", () => {
    it("reaches units with a WebCLAP, a plugin or a Noop instrument", () => {
        const {project} = createFixture()
        const wclap = wclapInstrument(project)
        const korpus = instrumentUnit(project, host => PluginDevices.createInstrument(impl(project).context.boxGraph, "KorpusDeviceBox", UUID.generate(), box => {
            box.host.refer(host)
            box.label.setValue("Body")
        }))
        const noop = instrumentUnit(project, host => NoopInstrumentBox.create(impl(project).context.boxGraph, UUID.generate(), box => {
            box.host.refer(host)
            box.label.setValue("Placeholder")
        }))
        expect(project.instrumentUnits.map(unit => unit.label)).toEqual(["Plugin Synth", "Body", "Placeholder"])
        expect(project.instrumentUnits.map(unit => unit.instrument.key)).toEqual(["Wclap", "Korpus", "Noop"])
        expect(project.findAudioUnit("Body")).toBe(korpus)
        expect(project.findByUuid(wclap.instrument.uuid)).toBe(wclap.instrument)
        expect(wclap.instrument.audioUnit).toBe(wclap)
        expect(noop.instrument.enabled).toBe(true)
    })

    it("edits label, enabled and minimized of an unsupported instrument", () => {
        const {project} = createFixture()
        const unit = wclapInstrument(project)
        unit.label = "Renamed"
        unit.instrument.enabled = false
        unit.instrument.minimized = true
        expect(unit.instrument.label).toBe("Renamed")
        expect(unit.instrument.enabled).toBe(false)
        expect(unit.instrument.minimized).toBe(true)
        expect(() => project.validate()).not.toThrow()
    })

    it("edits notes on the track of a WebCLAP unit", () => {
        const {project} = createFixture()
        const unit = wclapInstrument(project)
        const region = unit.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar})
        const note = region.addEvent({position: 0, pitch: 60, duration: PPQN.Quarter})
        expect(project.findByUuid(note.uuid)).toBe(note)
        expect(region.events.map(event => event.pitch)).toEqual([60])
    })

    it("replaces an unsupported instrument with a supported one", () => {
        const {project} = createFixture()
        const unit = wclapInstrument(project)
        const nano = unit.setInstrument("Nano")
        expect(unit.instrument).toBe(nano)
        expect(unit.noteTracks.length).toBe(1)
        expect(() => project.validate()).not.toThrow()
    })

    it("lists, moves and removes unsupported effects", () => {
        const {project} = createFixture()
        const unit = project.addInstrumentUnit("Vaporisateur")
        unit.addMIDIEffect("Pitch")
        unit.addAudioEffect("Delay")
        const {context} = impl(project)
        const {boxGraph} = context
        const unitBox = boxOf(unit) as AudioUnitBox
        context.edit(() => {
            WclapMidiEffectBox.create(boxGraph, UUID.generate(), box => {
                box.host.refer(unitBox.midiEffects)
                box.index.setValue(1)
            })
            UnknownMidiEffectDeviceBox.create(boxGraph, UUID.generate(), box => {
                box.host.refer(unitBox.midiEffects)
                box.index.setValue(2)
            })
            WclapDeviceBox.create(boxGraph, UUID.generate(), box => {
                box.host.refer(unitBox.audioEffects)
                box.index.setValue(1)
            })
            const rootBox = boxGraph.boxes().find((box): box is RootBox => box instanceof RootBox)!
            const setup = ModularBox.create(boxGraph, UUID.generate(), box => box.collection.refer(rootBox.modularSetups))
            ModularDeviceBox.create(boxGraph, UUID.generate(), box => {
                box.host.refer(unitBox.audioEffects)
                box.index.setValue(2)
                box.modularSetup.refer(setup.device)
            })
            UnknownAudioEffectDeviceBox.create(boxGraph, UUID.generate(), box => {
                box.host.refer(unitBox.audioEffects)
                box.index.setValue(3)
            })
        })
        expect(unit.midiEffects.map(effect => effect.key)).toEqual(["Pitch", "WclapMidi", "Unknown"])
        expect(unit.audioEffects.map(effect => effect.key)).toEqual(["Delay", "Wclap", "Modular", "Unknown"])
        const plugin = unit.audioEffects[1]
        expect(project.findByUuid(plugin.uuid)).toBe(plugin)
        expect(plugin.audioUnit).toBe(unit)
        plugin.move(0)
        expect(unit.audioEffects.map(effect => effect.key)).toEqual(["Wclap", "Delay", "Modular", "Unknown"])
        unit.midiEffects[2].remove()
        expect(unit.midiEffects.map(effect => effect.key)).toEqual(["Pitch", "WclapMidi"])
        expect(() => project.validate()).not.toThrow()
    })

    it("does not match a Noop unit by instrument key", () => {
        const {project} = createFixture()
        const noop = instrumentUnit(project, host => NoopInstrumentBox.create(impl(project).context.boxGraph, UUID.generate(), box => {
            box.host.refer(host)
            box.label.setValue("Placeholder")
        }))
        expect(noop.hasInstrument("Nano")).toBe(false)
        expect(project.findInstrumentUnit("Placeholder", "Nano")).toBeNull()
        expect(project.findInstrumentUnit("Placeholder")).toBe(noop)
    })

    it("replaces an unknown MIDI effect with a MIDI preset and appends an audio preset", async () => {
        const {api, host, project} = createFixture()
        const source = project.addInstrumentUnit("Vaporisateur")
        const pitch = PresetEncoder.encodeEffects([boxOf(source.addMIDIEffect("Pitch"))], PresetHeader.ChainKind.Midi) as ArrayBuffer
        const delay = PresetEncoder.encodeEffects([boxOf(source.addAudioEffect("Delay"))], PresetHeader.ChainKind.Audio) as ArrayBuffer
        host.presets.set("pitch", {uuid: "pitch", name: "Pitch", category: "midi-effect", buffer: pitch})
        host.presets.set("delay", {uuid: "delay", name: "Delay", category: "audio-effect", buffer: delay})
        const unit = project.addInstrumentUnit("Vaporisateur")
        const {context} = impl(project)
        const unitBox = boxOf(unit) as AudioUnitBox
        context.edit(() => {
            for (const index of [0, 1]) {
                UnknownMidiEffectDeviceBox.create(context.boxGraph, UUID.generate(), box => {
                    box.host.refer(unitBox.midiEffects)
                    box.index.setValue(index)
                })
            }
        })
        const created = await api.applyPreset(unit.midiEffects[0], "pitch")
        expect(created.key).toBe("Pitch")
        expect(unit.midiEffects.map(effect => effect.key)).toEqual(["Pitch", "Unknown"])
        expect((await api.applyPreset(unit.midiEffects[1], "delay")).key).toBe("Delay")
        expect(unit.midiEffects.map(effect => effect.key)).toEqual(["Pitch", "Unknown"])
        expect(unit.audioEffects.map(effect => effect.key)).toEqual(["Delay"])
        expect(() => project.validate()).not.toThrow()
    })
})
