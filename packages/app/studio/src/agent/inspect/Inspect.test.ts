import {PluginBoxes} from "@opendaw/studio-adapters"
import {BooleanField, EffectDeviceSchemaBox, Float32Field, Int32Field, PointerField} from "@opendaw/lib-box"
import {describe, expect, it} from "vitest"
import {asInstanceOf, isDefined, Option, Terminable, UUID} from "@opendaw/lib-std"
import {PPQN} from "@opendaw/lib-dsp"
import {AudioBusFactory, PluginDevices, InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {
    AudioUnitBox,
    AuxSendBox,
    MarkerBox,
    SignatureEventBox,
    ValueRegionBox,
    WclapDeviceBox,
    WclapParameterBox,
    WerkstattParameterBox,
    WerkstattSidechainBox
} from "@opendaw/studio-boxes"
import {WclapPresetMemory} from "@/agent/catalog/WclapPresetMemory"
import {AudioSendRouting, AudioUnitType, Colors} from "@opendaw/studio-enums"
import type {AgentToolResult, JsonObject} from "@/agent/AgentTool"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

const sampleManager = () => ({
    getOrCreate: (uuid: UUID.Bytes) => ({
        get data() {return Option.None}, get peaks() {return Option.None}, get uuid() {return uuid},
        get state() {return {type: "idle"} as const}, invalidate() {}, subscribe: () => Terminable.Empty
    }), record: () => {}, invalidate: () => {}, remove: () => {}, register: () => Terminable.Empty
})

const Bar = PPQN.Bar
const Sixteenth = PPQN.SemiQuaver
const {Project, EffectFactories} = await import("@opendaw/studio-core")
const {InspectProject} = await import("./index")

const setup = async () => {
    const skeleton = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
    const project = Project.fromSkeleton({
        audioContext: undefined, audioWorklets: undefined, sampleManager: sampleManager(),
        soundfontManager: undefined, sampleService: undefined, soundfontService: undefined
    } as never, skeleton)
    const {api, boxGraph, timelineBox} = project
    const leadTrack = project.editing.modify(() => {
        timelineBox.bpm.setValue(124)
        timelineBox.durationInPulses.setValue(Bar * 8)
        MarkerBox.create(boxGraph, UUID.generate(), box => {
            box.position.setValue(Bar * 4)
            box.label.setValue("Drop")
            box.track.refer(timelineBox.markerTrack.markers)
        })
        const drums = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Drums"})
        const bass = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Bass"})
        const bass2 = api.createInstrument(InstrumentFactories.Vaporisateur, {name: "Bass"})
        bass2.instrumentBox.label.setValue("Bass")
        const script = api.createInstrument(InstrumentFactories.Apparat, {name: "Lead"})
        script.instrumentBox.code.setValue("// @param cutoff 0.5\n// @param drive\nclass Processor {}")
        WerkstattParameterBox.create(boxGraph, UUID.generate(), box => {
            box.owner.refer(script.instrumentBox.parameters)
            box.label.setValue("cutoff")
            box.value.setValue(0.25)
        })
        WerkstattSidechainBox.create(boxGraph, UUID.generate(), box => {
            box.owner.refer(script.instrumentBox.sideChains)
            box.label.setValue("key")
            box.source.refer(drums.audioUnitBox)
        })
        api.insertEffect(bass.audioUnitBox.audioEffects, EffectFactories.Delay)
        const plate = WclapDeviceBox.create(boxGraph, UUID.generate(), box => {
            box.host.refer(drums.audioUnitBox.audioEffects)
            box.label.setValue("Acme Plate")
            box.clapId.setValue("com.acme.plate")
            box.pluginState.setValue(new Int8Array([1, 2, 3]))
        })
        WclapPresetMemory.remember(new Int8Array([1, 2, 3]), "Vocal Plate")
        const mix = (label: string, value: number) => WclapParameterBox.create(boxGraph, UUID.generate(), box => {
            box.owner.refer(plate.parameters)
            box.label.setValue(label)
            box.max.setValue(1)
            box.defaultValue.setValue(0.5)
            box.value.setValue(value)
        })
        mix("Mix", 0.25).clapId.setValue(42)
        mix("Size", 0.5).clapId.setValue(-2)
        const compressor = api.insertEffect(bass2.audioUnitBox.audioEffects, EffectFactories.Compressor)
        asInstanceOf(PluginBoxes.fieldAt(asInstanceOf(compressor, EffectDeviceSchemaBox), "sideChain"), PointerField).refer(drums.audioUnitBox)
        const reverb = AudioBusFactory.create(project.skeleton, "Reverb", "AudioBus", AudioUnitType.Aux, Colors.blue)
        AuxSendBox.create(boxGraph, UUID.generate(), box => {
            box.routing.setValue(AudioSendRouting.Pre)
            box.sendGain.setValue(-6)
            box.audioUnit.refer(bass.audioUnitBox.auxSends)
            box.targetBus.refer(reverb.input)
        })
        bass.audioUnitBox.mute.setValue(true)
        const region = api.createNoteRegion({trackBox: bass.trackBox, position: 0, duration: Bar * 2, loopDuration: Bar, name: "Riff"})
        api.createNoteEvent({owner: region, position: 0, duration: Sixteenth, pitch: 36})
        api.createNoteEvent({owner: region, position: Sixteenth * 4, duration: Sixteenth * 3, pitch: 36, velocity: 0.5})
        api.createNoteEvent({owner: region, position: Sixteenth * 8, duration: Sixteenth, pitch: 43, velocity: 0.8})
        const drumRegion = api.createNoteRegion({trackBox: drums.trackBox, position: Bar * 4, duration: Bar})
        api.createNoteEvent({owner: drumRegion, position: 0, duration: Sixteenth, pitch: 36})
        api.createNoteEvent({owner: drumRegion, position: Sixteenth * 2 + 10, duration: Sixteenth, pitch: 42})
        return script.trackBox
    }).unwrap()
    return {project, leadTrack}
}

const textOf = (result: AgentToolResult): string =>
    result.content.map(item => item.type === "inputText" ? item.text : "").join("")

const jsonOf = (result: AgentToolResult): JsonObject => JSON.parse(textOf(result))

describe("inspect_project", () => {
    it("summarises timeline, units, chains, mixer and regions", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        expect(tool.name).toBe("inspect_project")
        expect(tool.resource).toBeUndefined()
        const result = await tool.execute({})
        expect(result.ok).toBe(true)
        const snapshot = jsonOf(result)
        expect(snapshot).toMatchObject({
            bpm: 124, signature: "4/4", lengthBars: 8,
            loop: {enabled: false, from: "1.1", to: "5.1"},
            markers: [{at: "5.1", label: "Drop"}]
        })
        const units = snapshot.units as ReadonlyArray<JsonObject>
        expect(units.map(unit => unit.label)).toEqual(["Drums", "Bass", "Bass #2", "Lead", "Reverb", "Output"])
        expect(units.map(unit => unit.kind)).toEqual(["instrument", "instrument", "instrument", "instrument", "aux", "output"])
        const [drums, bass, bass2, lead] = units
        expect(bass).toMatchObject({
            instrument: {type: "Vaporisateur"},
            audioFx: [{type: "Delay"}],
            mixer: {volume: 0, panning: 0, mute: true, sends: [{to: "Reverb", amount: -6, mode: "pre"}]},
            tracks: [{type: "notes", regions: [{at: "1.1", len: "2.0", label: "Riff", notes: 3, loop: "1.0"}]}]
        })
        expect(bass2).toMatchObject({audioFx: [{type: "Compressor", sidechain: ["Drums"]}]})
        expect(drums).toMatchObject({tracks: [{regions: [{at: "5.1", len: "1.0", notes: 2}]}]})
        expect(drums.audioFx).toEqual([{
            type: "Wclap", plugin: {name: "Acme Plate", clapId: "com.acme.plate", preset: "Vocal Plate", parameters: 2, changed: ["Mix=0.25"]}
        }])
        expect(lead).toMatchObject({instrument: {type: "Apparat", sidechain: ["key <- Drums"], script: {params: {cutoff: expect.any(String), drive: 0}}}})
        expect(JSON.stringify(snapshot).includes("params\":{\"")).toBe(true)
        expect(textOf(result).length).toBeLessThan(6000)
    })

    it("follows stable unit ids through duplicate labels and reports group inputs separately from sends", async () => {
        const {project} = await setup()
        const [, bass, other] = project.rootBoxAdapter.audioUnits.adapters()
        const id = UUID.toString(other.uuid)
        const tool = InspectProject.create(() => project)
        expect(jsonOf(await tool.execute({focus: id}))).toMatchObject({units: [{label: "Bass #2", id}]})
        expect(textOf(await tool.execute({unit: UUID.toString(bass.uuid)}))).toContain("6 notes")
        project.editing.modify(() => {
            const group = AudioBusFactory.create(project.skeleton, "Low End", "AudioBus", AudioUnitType.Bus, Colors.blue)
            bass.box.output.refer(group.input)
            other.box.output.refer(group.input)
        })
        expect(jsonOf(await tool.execute({})).routing).toMatchObject({
            master: {label: "Output", inputs: expect.arrayContaining(["Low End", "Reverb"]), chain: []},
            groups: [{label: "Low End", inputs: ["Bass", "Bass #2"]}],
            returns: [{label: "Reverb", sendsFrom: ["Bass"]}]
        })
    })

    it("limits focused automation to the requested bars and expands looped points", async () => {
        const {project} = await setup()
        const [drums] = project.rootBoxAdapter.audioUnits.adapters()
        project.editing.modify(() => {
            const lane = project.api.createAutomationTrack(drums.box, drums.box.volume)
            const region = project.api.createTrackRegion(lane, 0, Bar * 3).unwrap("automation")
            asInstanceOf(region, ValueRegionBox).loopDuration.setValue(Bar)
        })
        const tool = InspectProject.create(() => project)
        const focus = UUID.toString(drums.uuid)
        expect((await tool.execute({focus, bars: {from: 3, to: 2}})).ok).toBe(false)
        const snapshot = jsonOf(await tool.execute({focus, bars: {from: 2, to: 2}}))
        expect(snapshot).toMatchObject({units: [{tracks: [
            {type: "notes", regions: []},
            {type: "automation", regions: [{points: [{at: "2.1", normalized: expect.any(Number)}]}]}
        ]}]})
    })

    it("reads the library projection only on an empty project overview", async () => {
        const {project} = await setup()
        const library = {plugins: [{id: "wclap:com.acme.instrument"}]}
        const calls: Array<JsonObject> = []
        const tool = InspectProject.create(() => project, undefined, () => {
            calls.push(library)
            return library
        })
        expect(jsonOf(await tool.execute({})).library).toBeUndefined()
        expect(project.editing.undo()).toBe(true)
        expect(jsonOf(await tool.execute({focus: "Output"})).library).toBeUndefined()
        expect(jsonOf(await tool.execute({})).library).toEqual(library)
        expect(calls).toHaveLength(1)
    })

    it("summarizes regions per track in large projects and keeps focus detailed", async () => {
        const {project} = await setup()
        project.editing.modify(() => {
            Array.from({length: 8}, (_, unitIndex) => {
                const {trackBox} = project.api.createInstrument(InstrumentFactories.Vaporisateur, {name: `Synth ${unitIndex}`})
                Array.from({length: 40}, (_, index) => project.api.createNoteRegion({
                    trackBox, position: Bar * index, duration: Bar, name: index % 2 === 0 ? "Verse" : `Fill ${index}`
                }))
            })
        })
        const tool = InspectProject.create(() => project)
        const text = textOf(await tool.execute({}))
        expect(text.length).toBeLessThanOrEqual(8_100)
        const snapshot = JSON.parse(text)
        expect(snapshot.note).toContain("focus=")
        const synth = (snapshot.units as ReadonlyArray<JsonObject>).find(unit => unit.label === "Synth 0")
        const [track] = synth?.tracks as ReadonlyArray<JsonObject>
        expect(track.regions).toEqual({count: 40, span: "1.1-41.1", labels: ["Verse", "Fill 1", "Fill 3", "Fill 5", "Fill 7", "Fill 9", "Fill 11", "Fill 13"], moreLabels: 13})
        const focused = jsonOf(await tool.execute({focus: "Synth 0"}))
        const [unit] = focused.units as ReadonlyArray<JsonObject>
        const [focusedTrack] = unit.tracks as ReadonlyArray<JsonObject>
        expect(focusedTrack.regions).toHaveLength(40)
    })

    it("reads selected WebCLAP values by exact path or unsigned ID without including tracks", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const focus = UUID.toString(project.rootBoxAdapter.audioUnits.adapters()[0].uuid)
        const byName = jsonOf(await tool.execute({focus, controls: ["Mix", "Unknown"]}))
        expect(byName).toMatchObject({
            id: focus, label: "Drums", plugins: [{
                device: "wclap:com.acme.plate", controls: [{id: 42, path: "Mix", value: 0.25}]
            }], missing: ["Unknown"]
        })
        expect(byName.units).toBeUndefined()
        const byId = jsonOf(await tool.execute({focus: "Drums", controls: ["4294967294"]}))
        expect(byId).toMatchObject({plugins: [{controls: [{id: 4294967294, path: "Size", value: 0.5}]}]})
        expect(byId.missing).toBeUndefined()
        for (const controls of [[], [""], [42], Array(17).fill("Mix")]) {
            expect((await tool.execute({focus, controls})).ok).toBe(false)
        }
        expect((await tool.execute({controls: ["Mix"]})).ok).toBe(false)
        expect((await tool.execute({focus, bars: {from: 1, to: 2}, controls: ["Mix"]})).ok).toBe(false)
        expect((await tool.execute({focus: "Bass", controls: ["Mix"]})).ok).toBe(false)
        project.terminate()
    })

    it("includes all device parameters for a focused unit", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const snapshot = jsonOf(await tool.execute({focus: "bass #2"}))
        const units = snapshot.units as ReadonlyArray<JsonObject>
        expect(units).toHaveLength(1)
        const [unit] = units
        expect(unit.label).toBe("Bass #2")
        const [compressor] = unit.audioFx as ReadonlyArray<JsonObject>
        expect(Object.keys(compressor.params as JsonObject).length).toBeGreaterThan(3)
        const instrument = unit.instrument as JsonObject
        expect(Object.keys(instrument.params as JsonObject).length).toBeGreaterThan(3)
    })

    it("fails on unknown focus and reports signature changes", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const failure = await tool.execute({focus: "Nope"})
        expect(failure.ok).toBe(false)
        expect(textOf(failure)).toContain("Bass #2")
        project.editing.modify(() => SignatureEventBox.create(project.boxGraph, UUID.generate(), box => {
            box.events.refer(project.timelineBox.signatureTrack.events)
            box.relativePosition.setValue(2)
            box.nominator.setValue(7)
            box.denominator.setValue(8)
            box.index.setValue(0)
        }))
        const snapshot = jsonOf(await tool.execute({}))
        expect(snapshot.signatureChanges).toEqual([{bar: 3, signature: "7/8"}])
    })
})

describe("inspect_project", () => {
    it("renders looped region content as a 16th grid with merged bars", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const result = await tool.execute({unit: "Bass"})
        const lines = textOf(result).split("\n")
        expect(lines[0]).toContain("Bass · bars 1-2 · 4/4 · 6 notes")
        expect(lines.slice(1)).toEqual([
            "bars 1-2:",
            "G2/43   ........8.......",
            "C2/36   x...5--........."
        ])
    })

    it("shows a downbeat played a little early in its own bar", async () => {
        const {project, leadTrack} = await setup()
        project.editing.modify(() => {
            const region = project.api.createNoteRegion({trackBox: leadTrack, position: 0, duration: Bar * 2})
            project.api.createNoteEvent({owner: region, position: 0, duration: Sixteenth, pitch: 60})
            project.api.createNoteEvent({owner: region, position: Bar - 4, duration: Sixteenth, pitch: 60})
        })
        const tool = InspectProject.create(() => project)
        const grid = textOf(await tool.execute({unit: "Lead", bars: {from: 2, to: 2}})).split("\n")
        expect(grid.slice(1)).toEqual(["bar 2:", "C4/60   x...............", "(1 onsets off the 16th grid, 1 early (drawn on the 16th they lead))"])
        const list = textOf(await tool.execute({unit: "Lead", format: "list"})).split("\n")
        expect(list.slice(1)).toEqual(["1.1.0 60(C4) 240 1.00", "1.4.956 60(C4) 240 1.00 (early, bar 2 by 4 ticks)"])
    })

    it("lists notes with bar.beat.tick positions and marks off-grid onsets", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const list = textOf(await tool.execute({unit: "Drums", format: "list"})).split("\n")
        expect(list.slice(1)).toEqual(["5.1.0 36(C2) 240 1.00", "5.1.490 42(F#2) 240 1.00"])
        const grid = textOf(await tool.execute({unit: "Drums", bars: {from: 4, to: 5}})).split("\n")
        expect(grid.slice(1)).toEqual([
            "bar 4: rest",
            "bar 5:",
            "F#2/42  ..x-............",
            "C2/36   x...............",
            "(1 onsets off the 16th grid)"
        ])
    })

    it("shows several parts together with a shared onset row", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project)
        const lines = textOf(await tool.execute({units: ["Bass", "Drums"], bars: {from: 1, to: 5}})).split("\n")
        expect(lines[0]).toContain("Bass + Drums · bars 1-5")
        expect(lines[0]).toContain("all = which part starts a note")
        expect(lines.slice(1)).toEqual([
            "bars 1-2:",
            "[1 Bass]",
            "G2/43   ........8.......",
            "C2/36   x...5--.........",
            "[2 Drums] rest",
            "all     1...1...1.......",
            "bars 3-4: rest",
            "bar 5:",
            "[1 Bass] rest",
            "[2 Drums]",
            "F#2/42  ..x-............",
            "C2/36   x...............",
            "(1 onsets off the 16th grid)",
            "all     2.2............."
        ])
        expect((await tool.execute({units: ["Bass", "Nope"]})).ok).toBe(false)
        expect((await tool.execute({units: []})).ok).toBe(false)
    })

    it("attaches a rendered piano roll and validates arguments", async () => {
        const {project} = await setup()
        const tool = InspectProject.create(() => project,
            async (notes, range) => `data:image/png;base64,${notes.length}-${range.to - range.from}`)
        const result = await tool.execute({unit: "Bass", bars: {from: 1, to: 1}, image: true})
        expect(result.content.at(-1)).toEqual({type: "inputImage", imageUrl: `data:image/png;base64,3-${Bar}`})
        expect((await tool.execute({unit: "Nope"})).ok).toBe(false)
        expect((await tool.execute({unit: "Bass", bars: {from: 3, to: 2}})).ok).toBe(false)
        expect((await tool.execute({unit: "Bass", format: "piano"})).ok).toBe(false)
        expect(textOf(await tool.execute({unit: "Reverb"}))).toBe("Reverb: no note regions")
    })

    it("includes the hits a Euclid MIDI effect generates, with the engine's chance", async () => {
        const {project, leadTrack} = await setup()
        const {EuclidHits} = await import("./EuclidHits")
        const unit = asInstanceOf(leadTrack.tracks.targetVertex.unwrap().box, AudioUnitBox)
        project.editing.modify(() => {
            const targets = PluginDevices.projectTargets(project.boxGraph)
            const euclid = PluginDevices.createStockEffect(project.boxGraph, "EuclidDeviceBox", unit.midiEffects, 0, "Euclid", targets)
            const lane = (note: number) => PluginBoxes.append(project.boxGraph, ["EuclidLaneBox"], "EuclidLaneBox",
                PluginBoxes.fieldAt(euclid, "lanes"), box => asInstanceOf(PluginBoxes.fieldAt(box, "note"), Int32Field).setValue(note))
            lane(36)
            const hat = lane(42)
            asInstanceOf(PluginBoxes.fieldAt(hat, "chance"), Float32Field).setValue(0.5)
            asInstanceOf(PluginBoxes.fieldAt(hat, "pulsesA"), Int32Field).setValue(16)
            asInstanceOf(PluginBoxes.fieldAt(lane(50), "muteA"), BooleanField).setValue(true)
            PluginDevices.createStockEffect(project.boxGraph, "PitchDeviceBox", unit.midiEffects, 1, "Pitch", targets)
        })
        const tool = InspectProject.create(() => project)
        const lines = textOf(await tool.execute({unit: "Lead", bars: {from: 2, to: 2}})).split("\n")
        const hats = Array.from({length: 16}, (_, step) => EuclidHits.unitHash(42, 16 + step) < 0.5 ? "5" : ".").join("")
        expect(hats).not.toBe("5555555555555555")
        expect(hats).not.toBe("................")
        expect(lines.slice(1)).toEqual([
            "bar 2:",
            `F#2/42  ${hats}`,
            "C2/36   5...5...5...5...",
            `(Lead · Euclid: ${4 + [...hats].filter(symbol => symbol === "5").length} generated hits of pattern 1 included (chance as the engine plays it))`,
            "(Lead · MIDI effects after Euclid are not applied to its hits: Pitch)"
        ])
        expect(textOf(await tool.execute({unit: "Lead"})).split("\n")[0]).toContain("Lead · bars 1-5")
    })

    it("computes Euclid's chance hash exactly like device-euclid", async () => {
        const {EuclidHits} = await import("./EuclidHits")
        expect(EuclidHits.unitHash(36, 0)).toBeCloseTo(0.616934, 6)
        expect(EuclidHits.unitHash(36, 1)).toBeCloseTo(0.5231793, 6)
        expect(EuclidHits.unitHash(42, 7)).toBeCloseTo(0.21356285, 6)
        expect(EuclidHits.unitHash(60, 123)).toBeCloseTo(0.28419387, 6)
        expect(EuclidHits.unitHash(127, 99999)).toBeCloseTo(0.9098274, 6)
        expect(EuclidHits.unitHash(0, -1)).toBeCloseTo(0.17358452, 6)
    })
})
