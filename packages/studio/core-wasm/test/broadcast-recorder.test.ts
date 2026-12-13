// The offline renderer's meter recording: a compressor and a maximizer on a hot synth report their gain reduction
// quantum by quantum without any UI subscription, other devices are not recorded.
import {describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {ApparatDeviceBox, AudioUnitBox, CaptureMidiBox, NoteEventBox, NoteEventCollectionBox, NoteRegionBox, TrackBox} from "@opendaw/studio-boxes"
import {DeviceFields, Float32Field} from "@opendaw/lib-box"
import {PluginDevices, ProjectSkeleton, ScriptCompiler, TrackType} from "@opendaw/studio-adapters"
import {BroadcastRecorder} from "../src/broadcast-recorder"
import {loadFullEngine} from "./helpers/load-full-engine"
import {connectSyncToEngine} from "./helpers/connect-sync"

const SYNTH = `class Processor {
    voices = []
    noteOn(pitch, velocity, cent, id) { this.voices.push({id, phase: 0, freq: 220 * Math.pow(2, (pitch - 69) / 12)}) }
    noteOff(id) { this.voices = this.voices.filter(voice => voice.id !== id) }
    process(output, block) {
        const [left, right] = output
        for (const voice of this.voices) {
            for (let i = block.s0; i < block.s1; i++) {
                const value = Math.sin(voice.phase * Math.PI * 2) * 0.9
                left[i] += value; right[i] += value
                voice.phase += voice.freq / sampleRate
            }
        }
    }
}`

describe("broadcast recorder", () => {
    it("records compressor and maximizer gain reduction per quantum", async () => {
        const {boxGraph: source, mandatoryBoxes: {rootBox, primaryAudioBusBox}} =
            ProjectSkeleton.empty({createOutputMaximizer: false, createDefaultUser: false})
        source.beginTransaction()
        const unit = AudioUnitBox.create(source, UUID.generate(), box => {
            box.collection.refer(rootBox.audioUnits); box.output.refer(primaryAudioBusBox.input); box.index.setValue(1)
        })
        unit.capture.refer(CaptureMidiBox.create(source, UUID.generate()))
        const apparat = ApparatDeviceBox.create(source, UUID.generate(), box => {
            box.host.refer(unit.input); box.code.setValue("// @apparat js 1 1\n" + SYNTH)
        })
        const compressor = PluginDevices.createEffect(source, "CompressorDeviceBox", UUID.generate(), box => {
            box.host.refer(unit.audioEffects); box.index.setValue(0); DeviceFields.typed(box, "threshold", Float32Field).setValue(-40)
        })
        const gate = PluginDevices.createEffect(source, "GateDeviceBox", UUID.generate(), box => {
            box.host.refer(unit.audioEffects); box.index.setValue(1); DeviceFields.typed(box, "threshold", Float32Field).setValue(-60)
        })
        const maximizer = PluginDevices.createEffect(source, "MaximizerDeviceBox", UUID.generate(), box => {
            box.host.refer(unit.audioEffects); box.index.setValue(2); DeviceFields.typed(box, "threshold", Float32Field).setValue(-24)
        })
        const track = TrackBox.create(source, UUID.generate(), box => {
            box.type.setValue(TrackType.Notes); box.enabled.setValue(true); box.index.setValue(0); box.target.refer(unit); box.tracks.refer(unit.tracks)
        })
        const events = NoteEventCollectionBox.create(source, UUID.generate())
        NoteEventBox.create(source, UUID.generate(), box => {
            box.events.refer(events.events); box.position.setValue(0); box.duration.setValue(100_000); box.pitch.setValue(60); box.velocity.setValue(1.0); box.cent.setValue(0)
        })
        NoteRegionBox.create(source, UUID.generate(), box => {
            box.regions.refer(track.regions); box.events.refer(events.owners); box.position.setValue(0); box.duration.setValue(100_000); box.loopDuration.setValue(100_000)
        })
        source.endTransaction()
        new Function(ScriptCompiler.wrap({headerTag: "apparat", registryName: "apparatProcessors", functionName: "apparat"}, UUID.toString(apparat.address.uuid), 1, SYNTH))()
        const {engine, memory} = await loadFullEngine()
        const sync = connectSyncToEngine(engine, memory, source)
        await sync.settle(); engine.bind(); await sync.settle()
        engine.set_metronome_enabled(0)
        engine.stop(); engine.play()
        const recorder = new BroadcastRecorder(engine, memory, [compressor, maximizer].map(box => UUID.toString(box.address.uuid)), 128)
        for (let quantum = 0; quantum < 60; quantum++) {
            engine.render()
            recorder.record()
        }
        const recorded = recorder.report()
        expect(recorded.some(entry => entry.uuid === UUID.toString(gate.address.uuid)), "only the requested devices").toBe(false)
        const editorOf = (uuid: UUID.Bytes) => recorded.find(entry => entry.uuid === UUID.toString(uuid) && entry.keys.join() === "0")
        const compressorEditor = editorOf(compressor.address.uuid)
        expect(compressorEditor?.width).toBe(3)
        expect(compressorEditor?.values.length).toBe(60 * 3)
        const lastReduction = compressorEditor?.values[59 * 3 + 1] ?? 0
        expect(lastReduction, "a hot signal over -40 dB is reduced").toBeLessThan(-3)
        const maximizerReduction = editorOf(maximizer.address.uuid)
        expect(maximizerReduction?.width).toBe(1)
        expect(Math.min(...Array.from(maximizerReduction?.values ?? [])), "the maximizer reduces").toBeLessThan(-0.5)
    }, 120000)
})
