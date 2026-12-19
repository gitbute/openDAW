import {PluginBoxes} from "@opendaw/studio-adapters"
import {EffectDeviceSchemaBox, PointerField} from "@opendaw/lib-box"
import {asInstanceOf} from "@opendaw/lib-std"
import {afterEach, describe, expect, it, vi} from "vitest"
import {Errors, isDefined, Option, Terminable, UUID} from "@opendaw/lib-std"
import {PPQN} from "@opendaw/lib-dsp"
import {AudioBusFactory, ExportConfiguration, InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {AudioSinkDeviceBox, AuxSendBox, WclapDeviceBox} from "@opendaw/studio-boxes"
import {AudioUnitType, Colors, IconSymbol} from "@opendaw/studio-enums"
import type {Project, ProjectEnv} from "@opendaw/studio-core"
import type {AgentRenderEngine} from "./AgentRenderer"

// The real offline engine needs a Worker + wasm (browser only), so these tests inject a fake engine and check
// everything around it: labels, the stem configuration, the render window, the untouched live project and warnings.

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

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

const createProject = async (): Promise<Project> => {
    const {Project} = await import("@opendaw/studio-core")
    const project = Project.fromSkeleton(createEnv(), ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false}))
    project.editing.modify(() => {
        ;["Bass", "Keys", "Bass"].forEach((label, index) => {
            const {instrumentBox, trackBox} = project.api.createAnyInstrument(InstrumentFactories.Vaporisateur)
            instrumentBox.label.setValue(label)
            if (index < 2) {project.api.createNoteRegion({trackBox, position: 0, duration: 4 * PPQN.Bar})}
        })
        project.timelineBox.loopArea.enabled.setValue(true)
        project.timelineBox.bpm.setValue(120)
    })
    return project
}

type Captured = { configuration: ExportConfiguration, startPpqn: number, frames: number, loopEnabled: boolean }

const fakeEngine = (captured: Array<Captured>, level: (stemIndex: number) => number,
                    message?: (source: Project) => [string, string]): AgentRenderEngine =>
    async (source, configuration, startPpqn, numberOfFrames, _sampleRate, _abort, onDeviceMessage) => {
        captured.push({configuration, startPpqn, frames: numberOfFrames, loopEnabled: source.timelineBox.loopArea.enabled.getValue()})
        if (isDefined(message)) {onDeviceMessage(...message(source))}
        const pairs = Object.keys(configuration.stems ?? {}).length
        return Array.from({length: pairs * 2}, (_value, index) => new Float32Array(numberOfFrames).fill(level(Math.floor(index / 2))))
    }

// studio-core extends AudioWorkletNode at module load, so it is imported after the stub above
const {AgentRenderer} = await import("./AgentRenderer")
const {ListenRequest} = await import("./ListenRequest")

describe("AgentRenderer", () => {
    afterEach(() => vi.useRealTimers())
    it("renders mix and disambiguated stems in one pass over exactly the requested bars", async () => {
        const project = await createProject()
        const captured: Array<Captured> = []
        const render = await AgentRenderer.render(project, {bars: {from: 2, to: 3}, stems: "all"}, undefined,
            {engine: fakeEngine(captured, index => 0.1 * (index + 1)), sampleRate: 48_000})
        expect(captured).toHaveLength(1)
        const [{configuration, startPpqn, frames, loopEnabled}] = captured
        expect(startPpqn).toBe(PPQN.Bar)
        expect(frames).toBe(4 * 48_000)
        expect(loopEnabled, "the render copy has the loop area disabled").toBe(false)
        expect(project.timelineBox.loopArea.enabled.getValue(), "the live project is untouched").toBe(true)
        const keys = Object.keys(configuration.stems ?? {})
        expect(keys[0]).toBe(UUID.toString(project.primaryAudioUnitBox.address.uuid))
        expect(Object.values(configuration.stems ?? {}).map(stem => stem.fileName)).toEqual(["Mix", "Bass", "Keys", "Bass #2"])
        expect(render.mix[0][0]).toBeCloseTo(0.1, 6)
        expect(render.stems.map(stem => stem.label)).toEqual(["Bass", "Keys", "Bass #2"])
        expect(render.stems[2].channels[0][0]).toBeCloseTo(0.4, 6)
        expect(render.barStartFrames).toEqual([0, 2 * 48_000])
        expect(render.durationSeconds).toBe(4)
        expect(render.startSeconds).toBe(2)
        expect(render.bars).toEqual({from: 2, to: 3})
        expect(render.warnings).toEqual([])
        project.terminate()
    })
    it("renders only the mix for stems 'none' and the whole arrangement by default", async () => {
        const project = await createProject()
        const captured: Array<Captured> = []
        const render = await AgentRenderer.render(project, {}, undefined,
            {engine: fakeEngine(captured, () => 0.5), sampleRate: 48_000})
        expect(Object.keys(captured[0].configuration.stems ?? {})).toHaveLength(1)
        expect(render.bars).toEqual({from: 1, to: 4})
        expect(render.stems).toEqual([])
        project.terminate()
    })
    it("records which units feed which and warns about live mute and solo", async () => {
        const project = await createProject()
        project.editing.modify(() => {
            const group = AudioBusFactory.create(project.skeleton, "Group", IconSymbol.AudioBus, AudioUnitType.Bus, Colors.orange)
            const echo = AudioBusFactory.create(project.skeleton, "Echo", IconSymbol.AudioBus, AudioUnitType.Aux, Colors.blue)
            const [bass, keys] = project.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)
            bass.box.output.refer(group.input)
            AuxSendBox.create(project.boxGraph, UUID.generate(), box => {
                box.audioUnit.refer(keys.box.auxSends)
                box.targetBus.refer(echo.input)
            })
            keys.box.mute.setValue(true)
            bass.box.solo.setValue(true)
        })
        const render = await AgentRenderer.render(project, {bars: {from: 1, to: 1}, stems: "all"}, undefined,
            {engine: fakeEngine([], index => index <= 1 ? 0.5 : 0), sampleRate: 48_000})
        const feeds = Object.fromEntries(render.stems.map(({label, feeds}) => [label, feeds]))
        expect(feeds).toEqual({Bass: ["Group"], Keys: ["Echo"], "Bass #2": [], Group: [], Echo: []})
        expect(render.warnings.some(warning => warning.includes("muted units: Keys"))).toBe(true)
        expect(render.warnings.some(warning => warning.includes("soloed units: Bass."))).toBe(true)
        expect(render.warnings.some(warning => warning.includes("is silent (peak")), "silenced units are expected to be silent").toBe(false)
        project.terminate()
    })
    it("treats units routed into a bus by a Sink device as feeding it, so masking skips the pair", async () => {
        const {ListenAnalysis} = await import("@/agent/analysis/ListenAnalysis")
        const project = await createProject()
        project.editing.modify(() => {
            const drumBus = AudioBusFactory.create(project.skeleton, "Drum Bus", IconSymbol.AudioBus, AudioUnitType.Bus, Colors.orange)
            const bassBus = AudioBusFactory.create(project.skeleton, "Bass Bus", IconSymbol.AudioBus, AudioUnitType.Bus, Colors.blue)
            const [kick, sub] = project.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)
            kick.box.output.defer()
            AudioSinkDeviceBox.create(project.boxGraph, UUID.generate(), box => {
                box.host.refer(kick.box.audioEffects)
                box.index.setValue(0)
                box.targetBus.refer(drumBus.input)
            })
            sub.box.output.refer(bassBus.input)
        })
        const pulse = (numberOfFrames: number): Float32Array => Float32Array.from({length: numberOfFrames}, (_value, index) =>
            Math.sin(2.0 * Math.PI * 50 * index / 48_000) * Math.exp(-(index % 24_000) / 2_400) * 0.5)
        const engine: AgentRenderEngine = async (_source, configuration, _startPpqn, numberOfFrames) =>
            Array.from({length: Object.keys(configuration.stems ?? {}).length * 2}, () => pulse(numberOfFrames))
        const render = await AgentRenderer.render(project, {bars: {from: 1, to: 4}, stems: "all"}, undefined, {engine, sampleRate: 48_000})
        expect(Object.fromEntries(render.stems.map(({label, feeds}) => [label, feeds])))
            .toEqual({Bass: ["Drum Bus"], Keys: ["Bass Bus"], "Bass #2": [], "Drum Bus": [], "Bass Bus": []})
        const masking = ListenAnalysis.analyze(render).masking
        const pairs = Array.isArray(masking) ? masking.map(entry => JSON.stringify(entry)) : []
        expect(pairs.some(entry => entry.includes("\"Bass\",\"Keys\""))).toBe(true)
        expect(pairs.some(entry => entry.includes("\"Bass\",\"Drum Bus\""))).toBe(false)
        expect(pairs.some(entry => entry.includes("\"Keys\",\"Bass Bus\""))).toBe(false)
        project.terminate()
    })
    it("builds the removal copy: the unit muted, its sends deleted and sinks disabled, the live project untouched", async () => {
        const {MixVariations} = await import("@/agent/sounds/MixVariations")
        const project = await createProject()
        project.editing.modify(() => {
            const echo = AudioBusFactory.create(project.skeleton, "Echo", IconSymbol.AudioBus, AudioUnitType.Aux, Colors.blue)
            const drumBus = AudioBusFactory.create(project.skeleton, "Drum Bus", IconSymbol.AudioBus, AudioUnitType.Bus, Colors.orange)
            const [, keys] = project.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)
            AuxSendBox.create(project.boxGraph, UUID.generate(), box => {
                box.audioUnit.refer(keys.box.auxSends)
                box.targetBus.refer(echo.input)
            })
            AudioSinkDeviceBox.create(project.boxGraph, UUID.generate(), box => {
                box.host.refer(keys.box.audioEffects)
                box.index.setValue(0)
                box.targetBus.refer(drumBus.input)
            })
        })
        const boxes = <T>(source: Project, type: new (...args: never[]) => T): ReadonlyArray<T> =>
            source.boxGraph.boxes().filter((box): box is T & typeof box => box instanceof type)
        const keysOf = (source: Project) => source.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)[1]
        const copy = MixVariations.buildMuted(project, "keys")
        expect(keysOf(copy).box.mute.getValue()).toBe(true)
        expect(boxes(copy, AuxSendBox)).toHaveLength(0)
        expect(boxes(copy, AudioSinkDeviceBox).map(box => box.enabled.getValue())).toEqual([false])
        expect(keysOf(project).box.mute.getValue()).toBe(false)
        expect(boxes(project, AuxSendBox)).toHaveLength(1)
        expect(boxes(project, AudioSinkDeviceBox).map(box => box.enabled.getValue())).toEqual([true])
        expect(() => MixVariations.buildMuted(project, "Drums")).toThrow(/'Drums' is no unit. Units: Bass, Keys, Bass #2, Echo, Drum Bus/)
        copy.terminate()
        project.terminate()
    })
    it("reports silent stems with content, script messages by unit and rejects unknown labels", async () => {
        const project = await createProject()
        const keysDevice = (source: Project): [string, string] => {
            const unit = source.rootBoxAdapter.audioUnits.adapters().find(adapter => adapter.label === "Keys")
            return [UUID.toString(unit?.input.adapter().unwrap().uuid ?? UUID.Lowest), "Runtime error: boom"]
        }
        const render = await AgentRenderer.render(project, {bars: {from: 1, to: 2}, stems: ["Keys", "Bass #2"]}, undefined,
            {engine: fakeEngine([], index => index === 0 ? 0.5 : 0), sampleRate: 48_000})
        expect(render.stems.map(stem => [stem.label, stem.silent])).toEqual([["Keys", true], ["Bass #2", true]])
        expect(render.warnings.some(warning => warning.startsWith("'Keys' is silent"))).toBe(true)
        expect(render.warnings.some(warning => warning.startsWith("'Bass #2' is silent")), "no regions, no warning").toBe(false)
        const withMessage = await AgentRenderer.render(project, {bars: {from: 1, to: 1}, stems: "none"}, undefined,
            {engine: fakeEngine([], () => 0.5, keysDevice), sampleRate: 48_000})
        expect(withMessage.warnings).toContain("Keys: Runtime error: boom")
        await expect(AgentRenderer.render(project, {stems: ["Drums"]}, undefined, {engine: fakeEngine([], () => 0)}))
            .rejects.toThrow(/Unknown stem\(s\): Drums\. Available: Bass, Keys, Bass #2/)
        project.terminate()
    })
    it("meters the gain reduction of compressors (with their sidechain) and maximizers per bar", async () => {
        const {EffectFactories} = await import("@opendaw/studio-core")
        const project = await createProject()
        const [bass, keys] = project.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)
        const {compressor, maximizer} = project.editing.modify(() => {
            const compressor = project.api.insertEffect(keys.box.audioEffects, EffectFactories.Compressor)
            asInstanceOf(PluginBoxes.fieldAt(asInstanceOf(compressor, EffectDeviceSchemaBox), "sideChain"), PointerField).refer(bass.box)
            const maximizer = project.api.insertEffect(project.primaryAudioUnitBox.audioEffects, EffectFactories.Maximizer)
            const bypassed = project.api.insertEffect(bass.box.audioEffects, EffectFactories.Compressor)
            bypassed.enabled.setValue(false)
            return {compressor, maximizer}
        }).unwrap()
        const quanta = Math.ceil(4 * 48_000 / 128)
        const requested: Array<string> = []
        const engine: AgentRenderEngine = async (_source, configuration, _start, numberOfFrames, _rate, _abort, _message, _load, broadcasts) => {
            requested.push(...broadcasts.devices)
            broadcasts.onRecorded([
                {uuid: UUID.toString(compressor.address.uuid), keys: [0], width: 3, quantumFrames: 128,
                    values: Float32Array.from({length: quanta * 3}, (_value, index) =>
                        index % 3 === 1 ? (Math.floor(index / 3) < quanta / 2 ? -6 : 0) : index % 3 === 0 ? -12 : -3)},
                {uuid: UUID.toString(maximizer.address.uuid), keys: [0], width: 1, quantumFrames: 128,
                    values: new Float32Array(quanta).fill(-2)}
            ])
            return Array.from({length: Object.keys(configuration.stems ?? {}).length * 2}, () => new Float32Array(numberOfFrames).fill(0.1))
        }
        const render = await AgentRenderer.render(project, {bars: {from: 1, to: 2}, stems: "none"}, undefined, {engine, sampleRate: 48_000})
        expect(requested).toHaveLength(2)
        const [ducking, limiter] = render.dynamics ?? []
        expect(render.dynamics?.map(reading => reading.unit), "sorted by unit").toEqual(["Keys", "Master"])
        expect(ducking).toMatchObject({unit: "Keys", device: "Compressor #1", sidechain: "Bass", grAvgDb: -3, grMaxDb: -6,
            reducingShare: 0.5, grPerBar: [-6, 0], outputPeakDb: -3})
        expect(limiter).toMatchObject({unit: "Master", device: "Maximizer #1", grAvgDb: -2, grPerBar: [-2, -2]})
        expect(JSON.stringify(ListenRequest.facts(render))).toContain("\"dynamics\"")
        project.terminate()
    })
    it("measures a WebCLAP limiter from its unit's output with the plugin on against bypassed", async () => {
        const {EffectFactories} = await import("@opendaw/studio-core")
        const project = await createProject()
        const [, keys] = project.rootBoxAdapter.audioUnits.adapters().filter(unit => !unit.isOutput)
        project.editing.modify(() => {
            const limiter = project.api.insertEffect(project.primaryAudioUnitBox.audioEffects, EffectFactories.Wclap)
            if (limiter instanceof WclapDeviceBox) {limiter.label.setValue("ZL Limiter")}
            const comp = project.api.insertEffect(keys.box.audioEffects, EffectFactories.Wclap)
            if (comp instanceof WclapDeviceBox) {comp.label.setValue("ZL Compressor")}
            const eq = project.api.insertEffect(keys.box.audioEffects, EffectFactories.Wclap)
            if (eq instanceof WclapDeviceBox) {eq.label.setValue("ZL Equalizer")}
        })
        const passes: Array<{ enabled: number, stems: ReadonlyArray<string> }> = []
        const engine: AgentRenderEngine = async (source, configuration, _start, numberOfFrames) => {
            const enabled = source.boxGraph.boxes().filter(box => box instanceof WclapDeviceBox && box.enabled.getValue()).length
            passes.push({enabled, stems: Object.values(configuration.stems ?? {}).map(stem => stem.fileName)})
            const limiting = enabled === 3
            return Array.from({length: Object.keys(configuration.stems ?? {}).length * 2}, () =>
                Float32Array.from({length: numberOfFrames}, (_value, index) => limiting && index < 2 * 48_000 ? 0.25 : 0.5))
        }
        const render = await AgentRenderer.render(project, {bars: {from: 1, to: 2}, stems: "none"}, undefined, {engine, sampleRate: 48_000})
        expect(passes.map(({enabled}) => enabled)).toEqual([3, 1])
        expect(passes[0].stems).toEqual(["Mix", `metered ${UUID.toString(keys.uuid)}`])
        expect(render.stems).toEqual([])
        const readings = render.dynamics ?? []
        expect(readings.map(({unit, device}) => `${unit} ${device}`)).toEqual(["Master ZL Limiter #1", "Keys ZL Compressor #1"])
        expect(readings[0]).toMatchObject({grAvgDb: -3, grMaxDb: -6, reducingShare: 0.5, grPerBar: [-6, 0], staticGainDb: 0})
        expect(render.reductions?.map(({kind}) => kind)).toEqual(["Limiter", "Compressor"])
        project.terminate()
    })
    it("fails with a clear message when the engine never finishes (a sample that never loads)", async () => {
        const project = await createProject()
        vi.useFakeTimers()
        const signals: Array<AbortSignal> = []
        const hanging: AgentRenderEngine = (_source, _configuration, _start, _frames, _rate, abort) => {
            if (isDefined(abort)) {signals.push(abort)}
            return new Promise(() => {})
        }
        const rendering = AgentRenderer.render(project, {bars: {from: 1, to: 4}}, undefined, {engine: hanging})
        const outcome = rendering.then(() => "resolved", (error: unknown) => error)
        await vi.advanceTimersByTimeAsync(17_000)
        expect(signals).toHaveLength(1)
        expect(signals[0].aborted).toBe(false)
        await vi.advanceTimersByTimeAsync(1_000)
        vi.useRealTimers()
        const error = await outcome
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toMatch(/^render did not finish within 18 s/)
        expect(signals[0].aborted, "the engine is told to stop").toBe(true)
        project.terminate()
    })
    it("stops a hanging render when the caller aborts", async () => {
        const project = await createProject()
        const controller = new AbortController()
        const hanging: AgentRenderEngine = () => new Promise(() => {})
        const rendering = AgentRenderer.render(project, {bars: {from: 1, to: 1}}, controller.signal, {engine: hanging})
        controller.abort()
        await expect(rendering).rejects.toSatisfy(Errors.isAbort)
        project.terminate()
    })
})
