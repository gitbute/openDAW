import {PluginBoxes} from "@opendaw/studio-adapters"
import {Float32Field, SchemaBox, BooleanField, PointerField} from "@opendaw/lib-box"
import {asInstanceOf} from "@opendaw/lib-std"
import {describe, expect, it, vi} from "vitest"
import {isDefined, Option, Terminable, UUID} from "@opendaw/lib-std"
import {PPQN, WavFile} from "@opendaw/lib-dsp"
import {AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {ApparatDeviceBox, NoteEventBox} from "@opendaw/studio-boxes"
import type {ScriptHostProtocol} from "@opendaw/studio-scripting"
import type {Project, ProjectEnv} from "@opendaw/studio-core"
import type {AgentRenderEngine} from "@/agent/listen/AgentRenderer"
import type {ListenView} from "@/agent/listen/ListenViews"
import {SoundPreviewSpec} from "./SoundPreviewSpec"

// The real offline engine needs a Worker + wasm (browser only): these tests inject a fake engine that derives its
// output from the sandbox project it receives, so they check the sandbox, the variations, the analysis and errors.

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

const unavailable = (): Promise<never> => Promise.reject(new Error("not available in tests"))

const host: ScriptHostProtocol = {
    openProject: () => {}, applyUpdates: () => {}, hasProject: () => Promise.resolve(false), fetchProject: unavailable,
    showInfo: () => Promise.resolve(), addSample: unavailable, listSamples: unavailable, renderMixdown: unavailable,
    saveFile: unavailable, fetchPreset: unavailable, fetchTubularVoice: unavailable, fetchAddition: unavailable,
    queryWclap: unavailable
}

type Captured = {
    frames: number, notes: number, cutoff: number, effects: ReadonlyArray<string>, apparatCode: string, decays: ReadonlyArray<number>
}

const plugins = (project: Project, name: string) => project.boxGraph.boxes()
    .filter((box): box is SchemaBox => box instanceof SchemaBox && box.name === name)

const boxesOf = <T>(source: Project, type: new (...args: never[]) => T): ReadonlyArray<T> =>
    source.boxGraph.boxes().filter((box): box is T & typeof box => box instanceof type)

// A sine whose amplitude is the Vaporisateur cutoff / 10000 (0.5 for anything else); Apparat code containing
// 'throw' reports a runtime error and renders silence, 'NaN' puts NaNs into the output.
const fakeEngine = (captured: Array<Captured>): AgentRenderEngine =>
    async (source, configuration, _startPpqn, numberOfFrames, sampleRate, _abort, onDeviceMessage) => {
        const cutoff = plugins(source, "VaporisateurDeviceBox").map(box => asInstanceOf(PluginBoxes.fieldAt(box, "cutoff"), Float32Field).getValue())[0] ?? 5000
        const apparat = boxesOf(source, ApparatDeviceBox).at(0)
        const apparatCode = apparat?.code.getValue() ?? ""
        captured.push({
            frames: numberOfFrames, notes: boxesOf(source, NoteEventBox).length, cutoff, apparatCode,
            effects: source.boxGraph.boxes().filter(box => box.name === "ReverbDeviceBox").map(box => box.name),
            decays: plugins(source, "ReverbDeviceBox").map(box => asInstanceOf(PluginBoxes.fieldAt(box, "decay"), Float32Field).getValue())
        })
        const throws = apparatCode.includes("throw")
        if (throws && isDefined(apparat)) {onDeviceMessage(UUID.toString(apparat.address.uuid), "Runtime error: Error: boom")}
        const amplitude = throws ? 0.0 : cutoff / 10000
        const pairs = Object.keys(configuration.stems ?? {}).length
        return Array.from({length: pairs * 2}, () => Float32Array.from({length: numberOfFrames}, (_value, index) =>
            apparatCode.includes("NaN") && index % 1000 === 0 ? NaN : amplitude * Math.sin(2 * Math.PI * 220 * index / sampleRate)))
    }

// studio-core extends AudioWorkletNode at module load, so the tool is imported after the stub above
const {LegacyAudition} = await import("@/agent/listen/LegacyAudition")
const {SoundSource} = await import("./SoundSource")
const {PreviewSounds} = await import("./PreviewSounds")
const {WclapInspection} = await import("@/agent/catalog/WclapInspection")

const textOf = (result: AgentToolResult): string =>
    result.content.map(item => item.type === "inputText" ? item.text : "").join("")

const payloadOf = (result: AgentToolResult): JsonObject => JSON.parse(textOf(result))

const variationsOf = (result: AgentToolResult): ReadonlyArray<JsonObject> => {
    const {variations} = payloadOf(result)
    return Array.isArray(variations) ? variations.filter((entry): entry is JsonObject =>
        typeof entry === "object" && isDefined(entry) && !Array.isArray(entry)) : []
}

const ValidApparat = [
    "// @param gain 0.5 0 1",
    "class Processor {",
    "    noteOn(pitch, velocity, cent, id) {}",
    "    noteOff(id) {}",
    "    process(output, block) {}",
    "}"
].join("\n")

const createTool = (captured: Array<Captured>, renderView?: (title: string) => Promise<string>, supportsImages = true,
                    engine: AgentRenderEngine = fakeEngine(captured)) => {
    const views: ReadonlyArray<ListenView> = isDefined(renderView)
        ? [{key: "spectrogram", summary: "test", render: ({title}) => renderView(title ?? "")}] : []
    return LegacyAudition.create({
        project: () => {throw new Error("no project in sound tests")}, analyze: () => ({}),
        supportsImages: () => supportsImages, sandbox: {host, env: createEnv, engine}, ...(views.length > 0 ? {views} : {})
    })
}

describe("sound preview schema and arguments", () => {
    it("fills defaults: the base sound alone, 2 bars of quarters at 120 bpm", () => {
        const parsed = SoundPreviewSpec.parseArguments({sound: {device: "Nano"}}).result()
        expect(parsed.variations).toEqual([{label: "base", sound: {device: "Nano", preset: undefined, code: undefined, params: []}, effects: []}])
        expect([parsed.bpm, parsed.bars, parsed.pattern]).toEqual([120, 2, "quarters"])
        expect(parsed.notes.map(note => note.position)).toEqual([0, 4, 8, 12, 16, 20, 24, 28])
        expect(parsed.notes.every(note => note.pitch === 48)).toBe(true)
    })
    it("merges variation params over the base, replaces code and restarts on another device", () => {
        const parsed = SoundPreviewSpec.parseArguments({
            sound: {device: "Apparat", code: "A", params: [{path: "gain", value: 0.5}, {path: "drive", value: 2}]},
            variations: [
                {label: "hot", params: [{path: "drive", value: 8}]},
                {label: "alt", code: "B"},
                {label: "vapo", device: "Vaporisateur", params: [{path: "cutoff", value: 900}]}
            ]
        }).result()
        const [hot, alt, vapo] = parsed.variations
        expect(hot.sound).toEqual({device: "Apparat", preset: undefined, code: "A", params: [{path: "gain", value: 0.5}, {path: "drive", value: 8}]})
        expect(alt.sound.code).toBe("B")
        expect(alt.sound.params).toHaveLength(2)
        expect(vapo.sound).toEqual({device: "Vaporisateur", preset: undefined, code: undefined, params: [{path: "cutoff", value: 900}]})
    })
    it("converts notes in 16th steps and builds the patterns inside the rendered bars", () => {
        const parsed = SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, soundBars: 1, notes: [{pitch: 36, position: 2.5, duration: 1}]}).result()
        expect(parsed.notes).toEqual([{pitch: 36, position: 2.5, duration: 1, velocity: 0.8}])
        expect(parsed.pattern).toBeUndefined()
        const sustain = SoundPreviewSpec.patternNotes("sustain", 36, 2)
        expect(sustain).toEqual([{pitch: 36, position: 0, duration: 24, velocity: 0.8}])
        expect(SoundPreviewSpec.patternNotes("16ths", 36, 2)).toHaveLength(32)
        expect(SoundPreviewSpec.patternNotes("chords", 36, 2).filter(note => note.position === 16).map(note => note.pitch)).toEqual([48, 51, 55, 58])
        SoundPreviewSpec.Patterns.forEach(pattern => SoundPreviewSpec.patternNotes(pattern, 60, 4)
            .forEach(note => expect(note.position + note.duration, pattern).toBeLessThanOrEqual(64)))
    })
    it("reads notes written in PPQN as PPQN when they do not fit the 16th steps", () => {
        const parsed = SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, soundBars: 1,
            notes: [{pitch: 36, position: 0, duration: 240}, {pitch: 36, position: 960, duration: 480}]}).result()
        expect(parsed.notes.map(note => [note.position, note.duration])).toEqual([[0, 1], [4, 2]])
        const steps = SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, soundBars: 1, notes: [{pitch: 36, position: 3, duration: 1}]}).result()
        expect(steps.notes[0].position).toBe(3)
    })
    it("reads MIDI velocities and points out PPQN positions", () => {
        const parsed = SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, notes: [{pitch: 36, position: 0, duration: 1, velocity: 100}]}).result()
        expect(parsed.notes[0].velocity).toBeCloseTo(100 / 127, 6)
        expect(SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, notes: [{pitch: 36, position: 240, duration: 1}]}).failureReason())
            .toMatch(/looks like PPQN/)
        expect(SoundPreviewSpec.parseArguments({sound: {device: "Nano"}, soundBars: 1, notes: [{pitch: 36, position: 7200, duration: 240}]}).failureReason())
            .toMatch(/looks like PPQN/)
    })
    it("rejects invalid requests with a helpful message", () => {
        const failure = (args: JsonObject): string => SoundPreviewSpec.parseArguments(args).failureReason()
        expect(failure({})).toMatch(/'sound' is required/)
        expect(failure({sound: {}})).toMatch(/neither a 'device' nor a 'preset'/)
        expect(failure({sound: {device: "Tape"}})).toMatch(/cannot play a sound/)
        expect(failure({sound: {device: "Nano"}, soundBars: 5})).toMatch(/'soundBars' must be an integer 1..4/)
        expect(failure({sound: {device: "Nano"}, pattern: "16ths", notes: [{pitch: 60, position: 0, duration: 1}]})).toMatch(/either 'notes' or 'pattern'/)
        expect(failure({sound: {device: "Nano"}, pattern: "polka"})).toMatch(/'pattern' must be one of/)
        const notes = [{pitch: 60, position: 16, duration: 1}]
        expect(failure({sound: {device: "Nano"}, soundBars: 1, notes})).toMatch(/after the 1 rendered bar.*16th steps/)
        expect(failure({sound: {device: "Nano", notes}})).toMatch(/beside 'sound'/)
        expect(failure({variations: [{label: "a", device: "Nano", notes}]})).toMatch(/top level/)
        expect(failure({sound: {device: "Nano"}, variations: [{label: "a"}, {label: "a"}]})).toMatch(/Duplicate variation label 'a'/)
        expect(failure({sound: {device: "Nano"}, variations: Array.from({length: 5}, (_value, index) => ({label: `v${index}`}))}))
            .toMatch(/at most 4/)
        expect(failure({sound: {device: "Nano", params: [{path: "release", value: {}}]}})).toMatch(/number, boolean, string or null/)
        expect(failure({sound: {device: "Nano", params: [{path: "release"}]}})).toMatch(/number, boolean, string or null/)
        expect(SoundPreviewSpec.parseArguments({sound: {device: "Vaporisateur", params: [{path: "noise.volume", value: null}]}})
            .result().variations[0].sound.params).toEqual([{path: "noise.volume", value: -Infinity}])
    })
})

describe("sound notes and focus", () => {
    it("turns the requested notes into frames, one per start, chords by their lowest pitch", () => {
        const notes = SoundSource.notesOf([
            {pitch: 52, position: 4, duration: 2, velocity: 0.8}, {pitch: 48, position: 4, duration: 3, velocity: 0.8},
            {pitch: 36, position: 0, duration: 1, velocity: 0.8}
        ], 120, 48_000, 96_000)
        expect(notes).toEqual([
            {index: 1, startFrame: 0, endFrame: 24_000, offFrame: 6_000, pitch: 36},
            {index: 2, startFrame: 24_000, endFrame: 96_000, offFrame: 42_000, pitch: 48}
        ])
    })
    it("describes each variation's sound and zooms into one note", async () => {
        const titles: Array<string> = []
        const result = await createTool([], async title => {
            titles.push(title)
            return "data:image/png;base64,x"
        }).execute({sound: {device: "Nano"}, pattern: "quarters", soundBars: 1, focus: {note: 2}, views: ["spectrogram"]})
        expect(result.ok).toBe(true)
        expect(payloadOf(result).focus).toEqual({note: 2, fromSeconds: 0.5, toSeconds: 1})
        const [base] = variationsOf(result)
        expect(base.sound).toMatchObject({notes: {count: 1, list: [{note: 2, startSeconds: 0.5, pitch: 48}]}})
        expect(titles).toHaveLength(1)
        const missing = await createTool([]).execute({sound: {device: "Nano"}, pattern: "quarters", soundBars: 1, focus: {note: 9}})
        expect(missing.ok).toBe(false)
        expect(textOf(missing)).toMatch(/focus.note 9 does not exist; the sound has 4 note/)
    })
})

describe("sound preview rendering", () => {
    it("renders each variation in its own sandbox and reports loudness matched to the quietest", async () => {
        const captured: Array<Captured> = []
        const result = await createTool(captured).execute({
            sound: {device: "Vaporisateur", params: [{path: "cutoff", value: 2000}]},
            effects: [{device: "Reverb", params: [{path: "decay", value: 0.4}]}],
            pattern: "8ths", soundBars: 2, bpm: 120,
            variations: [{label: "dark", params: [{path: "cutoff", value: 1000}]}, {label: "mid"}, {label: "bright", params: [{path: "cutoff", value: 4000}]}]
        })
        expect(result.ok).toBe(true)
        expect(captured.map(entry => entry.cutoff).sort((left, right) => left - right)).toEqual([1000, 2000, 4000])
        expect(captured.every(entry => entry.frames === 5 * 48_000), "2 bars at 120 bpm plus the 1 s tail").toBe(true)
        expect(captured.every(entry => entry.notes === 16 && entry.effects.length === 1)).toBe(true)
        const [dark, mid, bright] = variationsOf(result)
        expect([dark.label, mid.label, bright.label]).toEqual(["dark", "mid", "bright"])
        expect(dark.gainToMatchDb).toBe(0)
        expect(Number(mid.gainToMatchDb)).toBeCloseTo(-6.0, 0)
        expect(Number(bright.gainToMatchDb)).toBeCloseTo(-12.0, 0)
        expect(Number(bright.lufs) - Number(dark.lufs)).toBeCloseTo(12.0, 0)
        expect(dark.silent).toBe(false)
        expect(payloadOf(result).loudnessMatch).toMatchObject({reference: "dark"})
        expect(result.content.filter(item => item.type === "inputImage")).toHaveLength(0)
    })
    it("varies effect params per variation and warns about variations that compare nothing", async () => {
        const captured: Array<Captured> = []
        const result = await createTool(captured).execute({
            sound: {device: "Vaporisateur"}, effects: [{device: "Reverb", params: [{path: "decay", value: 0.4}]}], soundBars: 1,
            variations: [
                {label: "short"}, {label: "long", effects: [{device: "Reverb", params: [{path: "decay", value: 0.9}]}]},
                {label: "same"}
            ]
        })
        expect(result.ok).toBe(true)
        expect(captured.map(entry => entry.decays[0]).sort()).toEqual([expect.closeTo(0.4), expect.closeTo(0.4), expect.closeTo(0.9)])
        const notes = String(payloadOf(result).notes)
        expect(notes).toContain("variations 'short' and 'same' are identical")
        expect(notes).toContain("variations 'short' and 'long' rendered the same audio")
        expect(notes).not.toContain("'short' and 'same' rendered")
    })
    it("previews a library sample on a Nano without a unit in the project", async () => {
        const uuid = UUID.toString(UUID.generate())
        const sample = {uuid, name: "Dusty Kick", duration: 0.5, bpm: 0, sample_rate: 44100}
        const captured: Array<Captured> = []
        const nanos: Array<{ sample: string, fixed: boolean, oneShot: boolean }> = []
        const engine: AgentRenderEngine = async (source, ...rest) => {
            plugins(source, "NanoDeviceBox").forEach(box => nanos.push({
                sample: asInstanceOf(PluginBoxes.fieldAt(box, "file"), PointerField).targetVertex.mapOr(vertex => UUID.toString(vertex.box.address.uuid), "none"),
                fixed: asInstanceOf(PluginBoxes.fieldAt(box, "fixedPitch"), BooleanField).getValue(), oneShot: asInstanceOf(PluginBoxes.fieldAt(box, "oneShot"), BooleanField).getValue()
            }))
            return fakeEngine(captured)(source, ...rest)
        }
        const listSamples = vi.fn(async () => [sample])
        const tool = LegacyAudition.create({
            project: () => {throw new Error("no project in sound tests")}, analyze: () => ({}), supportsImages: () => false,
            sandbox: {host: {...host, listSamples}, env: createEnv, engine}
        })
        const result = await tool.execute({sound: {device: `sample:${uuid}`}, pattern: "sustain", root: 40})
        expect(result.ok).toBe(true)
        expect(nanos).toEqual([{sample: uuid, fixed: true, oneShot: true}])
        expect(variationsOf(result)[0].hints).toBeUndefined()
        await tool.execute({variations: [{label: "a", device: `sample:${uuid}`}, {label: "b", device: "sample:nope"}]})
        expect(listSamples).toHaveBeenCalledTimes(2)
        const unknown = await tool.execute({sound: {device: "sample:nope"}})
        expect(unknown.ok).toBe(false)
        expect(String(variationsOf(unknown)[0].error)).toMatch(/Unknown sample 'sample:nope'/)
        expect(SoundPreviewSpec.parseArguments({sound: {device: `sample:${uuid}`, preset: "x"}}).failureReason()).toMatch(/takes no 'preset'/)
    })
    it("reports an Apparat that does not compile without rendering it and one that throws at runtime", async () => {
        const captured: Array<Captured> = []
        const result = await createTool(captured).execute({
            sound: {device: "Apparat", code: ValidApparat},
            variations: [
                {label: "ok", params: [{path: "gain", value: 0.25}]},
                {label: "broken", code: "class Processor { process( {"},
                {label: "throws", code: `${ValidApparat}\nthrow new Error("boom")`}
            ]
        })
        expect(result.ok).toBe(true)
        expect(captured).toHaveLength(2)
        const [ok, broken, throws] = variationsOf(result)
        expect(ok.silent).toBe(false)
        expect(ok.deviceErrors).toBeUndefined()
        expect(String(broken.error)).toMatch(/^Apparat code does not compile: /)
        expect(throws.silent).toBe(true)
        expect(throws.lufs).toBeNull()
        expect(throws.deviceErrors).toEqual(["Sound: Runtime error: Error: boom"])
        expect(payloadOf(result).loudnessMatch).toMatchObject({reference: "ok"})
    })
    it("warns about unknown params, lists what exists, and fails variations that cannot be built", async () => {
        const result = await createTool([]).execute({
            sound: {device: "Vaporisateur"},
            variations: [
                {label: "typo", params: [{path: "cutof", value: 100}]},
                {label: "apparat", device: "Apparat", code: ValidApparat, params: [{path: "gian", value: 1}]},
                {label: "nocode", device: "Apparat"},
                {label: "effect", device: "Nano", code: ValidApparat}
            ]
        })
        const [typo, apparat, nocode, effect] = variationsOf(result)
        expect(typo.error).toBeUndefined()
        expect(String(typo.warnings)).toMatch(/cutof: unknown property\. Paths of Vaporisateur: .*cutoff.* \(skipped, the render ran without it\)/)
        expect(String(apparat.warnings)).toMatch(/No parameter 'gian' declared\. Available: gain/)
        expect(String(nocode.error)).toMatch(/Apparat needs 'code'/)
        expect(String(effect.error)).toMatch(/'code' needs an Apparat instrument, the sound is Nano/)
    })
    it("counts NaN samples and keeps the metrics finite", async () => {
        const result = await createTool([]).execute({sound: {device: "Apparat", code: `${ValidApparat}\n// NaN`}})
        const [base] = variationsOf(result)
        expect(Number(base.nonFiniteSamples)).toBeGreaterThan(0)
        expect(Number.isFinite(Number(base.lufs))).toBe(true)
    })
    it("attaches one matched-loudness spectrogram per audible variation", async () => {
        const titles: Array<string> = []
        const renderView = async (title: string): Promise<string> => {
            titles.push(title)
            return `data:image/png;base64,${titles.length}`
        }
        const result = await createTool([], renderView).execute({
            sound: {device: "Vaporisateur", params: [{path: "cutoff", value: 1000}]}, views: ["spectrogram"],
            variations: [{label: "quiet"}, {label: "loud", params: [{path: "cutoff", value: 2000}]},
                {label: "silent", device: "Apparat", code: `${ValidApparat}\nthrow 1`}]
        })
        const images = result.content.filter(item => item.type === "inputImage")
        expect(images).toHaveLength(2)
        expect(titles[0]).toBe("quiet (0.0 dB)")
        expect(titles[1]).toMatch(/^loud \(-6\.\d dB\)$/)
        expect(variationsOf(result).map(entry => entry.images)).toEqual([[0], [1], undefined])
        const withoutImages = await createTool([], renderView, false).execute({sound: {device: "Nano"}, views: ["spectrogram"]})
        expect(withoutImages.content.filter(item => item.type === "inputImage")).toHaveLength(0)
        expect(payloadOf(withoutImages).notes).toEqual(["Views skipped because image output is unavailable."])
    })
    it("attaches one matched-loudness clip per audible variation when asked to hear", async () => {
        const result = await createTool([]).execute({
            sound: {device: "Vaporisateur", params: [{path: "cutoff", value: 1000}]}, hear: true,
            variations: [{label: "quiet"}, {label: "loud", params: [{path: "cutoff", value: 2000}]},
                {label: "silent", device: "Apparat", code: `${ValidApparat}\nthrow 1`}]
        })
        const clips = result.content.filter(item => item.type === "inputAudio")
        expect(clips).toHaveLength(2)
        expect(variationsOf(result).map(entry => entry.audio)).toEqual([0, 1, undefined])
        expect(JSON.stringify(payloadOf(result).notes)).toContain("24 kHz mono")
        const unheard = await createTool([]).execute({sound: {device: "Nano"}})
        expect(unheard.content.some(item => item.type === "inputAudio")).toBe(false)
    })
    it("compares browse ids directly and surfaces missing takes before the detailed results", async () => {
        const tool = createTool([])
        const variations = [{label: "stock", device: "stock:Vaporisateur"}, {label: "broken", device: "stock:NoSuch"}]
        const result = await tool.execute({variations, hear: true, soundBars: 1})
        expect(result.ok).toBe(true)
        expect(textOf(result).slice(0, 110)).toContain('"unusable":["broken"]')
        expect(payloadOf(result).clipOrder).toEqual(["stock"])
        expect(variationsOf(result)[0].sound).toBeUndefined()
        const detailed = await tool.execute({variations, hear: true, soundBars: 1, detail: "full"})
        expect(variationsOf(detailed)[0].sound).toBeDefined()
        expect(SoundPreviewSpec.parseArguments({variations: [{label: "blank"}]}).isFailure()).toBe(true)
        expect(SoundPreviewSpec.parseArguments({variations: [{label: "no", device: "stock:Tape"}]}).isFailure()).toBe(true)
    })
    it("prevents overlapping offline workers and preserves clip order", async () => {
        let running = 0
        let maxRunning = 0
        const engine: AgentRenderEngine = async (source, configuration, startPpqn, frames, sampleRate, abort, onMessage) => {
            running++
            maxRunning = Math.max(maxRunning, running)
            await new Promise(resolve => setTimeout(resolve, 5))
            running--
            return fakeEngine([])(source, configuration, startPpqn, frames, sampleRate, abort, onMessage)
        }
        const tool = createTool([], undefined, true, engine)
        const result = await tool.execute({sound: {device: "Nano"}, variations: [{label: "a"}, {label: "b"}, {label: "c"}]})
        expect(result.ok).toBe(true)
        expect(maxRunning).toBe(1)
        expect(variationsOf(result).map(entry => entry.label)).toEqual(["a", "b", "c"])
        expect(SoundSource.countNonFinite([Float32Array.of(0, NaN, Infinity)])).toBe(2)
        expect(PPQN.SemiQuaver * 16).toBe(PPQN.Bar)
    })
})

describe("preview_sounds", () => {
    const preview = (library: ScriptHostProtocol = host) => PreviewSounds.create({
        project: () => {throw new Error("Preview read the live project")}, analyze: () => ({}),
        supportsImages: () => false, sandbox: {host: library, env: createEnv, engine: fakeEngine([])}
    })
    const bank = {device: "wclap:test"}
    const library: ScriptHostProtocol = {
        ...host,
        fetchAddition: async () => ({type: "wclap", role: "instrument", url: "opfs:/test", clapId: "test", name: "Test"}),
        queryWclap: async query => {
            if (query.type === "preset" && query.name === "Pads//Bad") {throw new Error("Unreadable patch")}
            return {presets: [], parameters: [], value: null, texts: [], state: new Int8Array([4])}
        }
    }
    it("distinguishes explicit sounds from bank pages before any render or download", async () => {
        const fetchAddition = vi.fn(library.fetchAddition)
        const tool = preview({...library, fetchAddition})
        expect(tool.description).toContain("up to 4 chosen sounds")
        expect(tool.description).toContain("up to 6 odPlug or WebCLAP patches")
        expect(tool.description).toContain("browse_library({controls:[id]})")
        expect(JSON.stringify(tool.inputSchema)).not.toContain("get_studio_docs")
        const sounds = Array.from({length: 5}, (_, index) => ({device: bank.device, preset: `Leads/${index}`}))
        const rejected = await tool.execute({sounds})
        expect(rejected.ok).toBe(false)
        expect(textOf(rejected)).toMatch(/at most 4.*same notes/)
        expect(fetchAddition).not.toHaveBeenCalled()
    })
    it("points to the plugin controls while preserving the full preset path and overrides", async () => {
        const device = bank.device
        const sound = {device, preset: "Pads//Two", params: [{path: "Filter/Cutoff", value: 0.625}]}
        const result = await preview({
            ...library, queryWclap: async query => ({
                ...await library.queryWclap(query),
                parameters: [{id: 11, name: "Cutoff", module: "Filter", flags: 0, min: 0, max: 1,
                    defaultValue: 0.5, value: 0.2, text: "0.2", steps: []}]
            })
        }).execute({sounds: [sound], soundBars: 1})
        expect(result.ok).toBe(true)
        expect(payloadOf(result)).toMatchObject({
            followUp: [{tool: "browse_library", arguments: {controls: [device]}}],
            candidates: [{sound, lufs: expect.any(Number)}]
        })
    })

    it("keeps the original levels and ordered sound settings, matching only the playback", async () => {
        const sound = (value: number) => ({device: "Vaporisateur", params: [{path: "cutoff", value}]})
        const args = {
            sounds: [sound(1000), {device: "NoSuch"}, sound(2000)], soundBars: 1,
            notes: [{pitch: 63, startStep: 2, lengthSteps: 3}], detail: "full"
        }
        const result = await preview().execute({...args, audio: true})
        expect(result.ok).toBe(true)
        expect(payloadOf(result).candidates).toMatchObject([
            {sound: sound(1000), gainToMatchDb: 0, audio: {fromSeconds: 0, toSeconds: 3},
                descriptors: {notes: {list: [{pitch: 63, startSeconds: 0.25, heldMs: 375}]}}},
            {sound: {device: "NoSuch"}, error: expect.any(String)},
            {sound: sound(2000), gainToMatchDb: -6, audio: {fromSeconds: 3, toSeconds: 6}}
        ])
        const clips = result.content.filter(item => item.type === "inputAudio")
        expect(clips).toHaveLength(1)
        const bytes = Uint8Array.from(atob(clips[0].audioUrl.split(",")[1]), character => character.charCodeAt(0))
        const {frames, sampleRate} = WavFile.decodeFloats(bytes.buffer)
        expect(frames[0]).toHaveLength(sampleRate * 6)
        const peak = (start: number) => frames[0].subarray(start, start + sampleRate)
            .reduce((level, sample) => Math.max(level, Math.abs(sample)), 0)
        expect(peak(0)).toBeCloseTo(peak(sampleRate * 3), 3)
    })
    it("pages across folders independently of enumeration order with exact reusable paths and failures", async () => {
        const paths = ["Bass/Two", "Pads//Bad", "Bass/One", "Bass/One", "Pads//Two"]
        const presets = vi.spyOn(WclapInspection, "presets").mockResolvedValue(paths)
        const tool = preview(library)
        const args = {bank, count: 2, soundBars: 1, pattern: "arp"}
        const first = await tool.execute(args)
        expect(first.ok).toBe(true)
        expect(first.content).toHaveLength(1)
        const {nextCursor, candidates, followUp} = payloadOf(first)
        expect(followUp).toEqual([{tool: "browse_library", arguments: {controls: [bank.device]}}])
        expect(candidates).toMatchObject([
            {sound: {...bank, preset: "Bass/One"}, lufs: expect.any(Number), descriptors: {envelope: expect.any(Object)}},
            {sound: {...bank, preset: "Pads//Bad"}, error: expect.stringContaining("Unreadable patch")}
        ])
        expect(nextCursor).toEqual(expect.any(String))
        presets.mockResolvedValue([...paths].reverse())
        const page = payloadOf(await tool.execute({...args, cursor: nextCursor}))
        expect(page.candidates).toMatchObject([{sound: {preset: "Bass/Two"}}, {sound: {preset: "Pads//Two"}}])
        expect(page.nextCursor).toBeUndefined()
        const scoped = {...args, bank: {...bank, folder: "Pads"}}
        expect((await tool.execute({...scoped, cursor: nextCursor})).ok).toBe(false)
        expect(payloadOf(await tool.execute(scoped)).candidates).toMatchObject([{label: "Pads//Bad"}, {label: "Pads//Two"}])
        presets.mockResolvedValue([...paths, "Bass/Four"])
        expect((await tool.execute({...args, cursor: nextCursor})).ok).toBe(false)
        presets.mockRestore()
    }, 20_000)
    it("rejects conflicting inputs and tick-like starts before loading the bank", async () => {
        const fetchAddition = vi.fn(library.fetchAddition)
        const tool = preview({...library, fetchAddition})
        for (const args of [{bank, count: 7}, {bank, sound: bank}, {bank, sounds: [bank]}, {sound: bank, cursor: "abc"},
            {bank, notes: [{pitch: 60, startStep: 240, lengthSteps: 240}]}, {bank, audio: "true"}]) {
            expect((await tool.execute(args)).ok).toBe(false)
        }
        expect(fetchAddition).not.toHaveBeenCalled()
    })
    it("bounds stalled downloads and cancels before rendering", async () => {
        const pending = Promise.withResolvers<never>()
        const tool = preview({...library, fetchAddition: () => pending.promise})
        const controller = new AbortController()
        const cancelled = tool.execute({bank}, controller.signal)
        controller.abort()
        expect((await cancelled).ok).toBe(false)
        vi.useFakeTimers()
        const timed = tool.execute({bank})
        await vi.advanceTimersByTimeAsync(40_001)
        vi.useRealTimers()
        expect(textOf(await timed)).toContain("40 s")
    })
})

describe("sound preview hints", () => {
    const loudness = (integratedLufs: number) => ({integratedLufs}) as unknown as Parameters<typeof SoundSource.hintsOf>[2]
    const notes = [{pitch: 48, position: 0, duration: 4, velocity: 1}]
    it("says when a preset plays octaves away from the notes or very quietly", () => {
        const low = SoundSource.hintsOf({pitch: {hz: 32.7}}, notes, loudness(-14), false)
        expect(low).toEqual([expect.stringMatching(/^plays 2 octaves below the notes/)])
        expect(SoundSource.hintsOf({pitch: {hz: 261.6}}, notes, loudness(-14), false)).toEqual([expect.stringMatching(/1 octave above/)])
        expect(SoundSource.hintsOf({pitch: {hz: 130.8}}, notes, loudness(-36), false)).toEqual([expect.stringMatching(/^quiet \(-36 LUFS\)/)])
        expect(SoundSource.hintsOf({pitch: {hz: 130.8}}, notes, loudness(-14), false)).toEqual([])
        expect(SoundSource.hintsOf({pitch: {hz: 155.6}}, notes, loudness(-14), false)).toEqual([])
        expect(SoundSource.hintsOf({}, notes, loudness(-50), true)).toEqual([])
    })
    it("leaves the octave hint out for chords and samples", () => {
        const chord = [48, 51, 55].map(pitch => ({pitch, position: 0, duration: 4, velocity: 1}))
        expect(SoundSource.hintsOf({pitch: {hz: 32.7}}, chord, loudness(-14), false)).toEqual([])
        expect(SoundSource.hintsOf({pitch: {hz: 32.7}}, notes, loudness(-14), false, false)).toEqual([])
    })
})
