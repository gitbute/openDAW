import {describe, expect, it} from "vitest"
import {DefaultObservableValue, isDefined, Optional} from "@opendaw/lib-std"
import {ConstantTempoMap, WavFile} from "@opendaw/lib-dsp"
import {validateCodexToolboxes} from "@opendaw/studio-codex"
import type {AgentToolResult, JsonObject} from "@opendaw/studio-codex"
import type {SignatureEvent} from "@opendaw/studio-adapters"
import type {Project} from "@opendaw/studio-core"
import type {AgentRender, AgentRenderRequest} from "./AgentRender"
import {BarRange, RenderTimeline} from "./RenderTimeline"
import type {HearToolDeps} from "./HearTool"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

// studio-core extends AudioWorkletNode at module load, so it is imported after the stub above
const {createHearTool, HearTool} = await import("./HearTool")

const events: ReadonlyArray<SignatureEvent> = [{index: -1, accumulatedPpqn: 0, accumulatedBars: 0, nominator: 4, denominator: 4}]
const tempoMap = new ConstantTempoMap(new DefaultObservableValue(120))
const fakeProject = {} as unknown as Project
const SampleRate = 48_000

const fakeRender = (request: AgentRenderRequest): AgentRender => {
    const span = RenderTimeline.span(events, tempoMap, request.bars ?? {from: 1, to: 4}, SampleRate, 0)
    const constant = (value: number) => new Float32Array(span.totalFrames).fill(value)
    const stems = [
        {label: "Bass", unitUuid: "a", channels: [constant(0.25), constant(0.25)], silent: false, feeds: ["Bus"]},
        {label: "Lead", unitUuid: "b", channels: [constant(0.125), constant(0.5)], silent: false, feeds: []},
        {label: "Bus", unitUuid: "c", channels: [constant(0.25), constant(0.25)], silent: false, feeds: []},
        {label: "Pad", unitUuid: "d", channels: [constant(0), constant(0)], silent: true, feeds: []}
    ]
    const requested = request.stems
    return {
        sampleRate: SampleRate, mix: [constant(0.75), constant(0.25)], bars: span.bars,
        stems: Array.isArray(requested) ? stems.filter(stem => requested.includes(stem.label)) : [],
        startSeconds: span.startSeconds, durationSeconds: span.totalFrames / SampleRate, tailSeconds: 0,
        barStartFrames: span.barStartFrames, stepSeconds: span.stepSeconds, bpm: span.bpm, signature: span.signature,
        warnings: []
    }
}

const requests: Array<AgentRenderRequest> = []

const createDeps = (overrides: Partial<HearToolDeps> = {}): HearToolDeps => ({
    project: () => fakeProject,
    render: async (_project: Project, request: AgentRenderRequest) => {
        requests.push(request)
        return fakeRender(request)
    },
    resolveSpan: (_project: Project, bars: Optional<BarRange>) => RenderTimeline.span(events, tempoMap, bars ?? {from: 1, to: 4}, 48_000, 0),
    ...overrides
})

const payloadOf = (result: AgentToolResult): JsonObject => {
    const [first] = result.content
    if (first.type !== "inputText") {throw new Error("expected text first")}
    return JSON.parse(first.text)
}

const decodedAudio = (result: AgentToolResult) => {
    const audio = result.content.find(item => item.type === "inputAudio")
    if (!isDefined(audio) || audio.type !== "inputAudio") {throw new Error("expected audio")}
    const prefix = "data:audio/wav;base64,"
    expect(audio.audioUrl.startsWith(prefix)).toBe(true)
    const binary = atob(audio.audioUrl.slice(prefix.length))
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    return WavFile.decodeFloats(bytes.buffer)
}

describe("hear tool", () => {
    it("has a schema Codex accepts and is offered only to models that take audio", () => {
        const tool = createHearTool(createDeps())
        expect(() => validateCodexToolboxes([{namespace: "daw", description: "test", tools: [tool]}])).not.toThrow()
        expect(tool.requires).toEqual(["audio"])
        expect(tool.description).toContain("audio(line)")
    })

    it("rejects malformed arguments before rendering", async () => {
        const tool = createHearTool(createDeps())
        const malformed: ReadonlyArray<JsonObject> = [{bars: {from: 1}}, {bars: {from: 4, to: 2}}, {stems: "Bass"}, {stems: [1]}]
        for (const args of malformed) {
            const result = await tool.execute(args)
            expect(result.ok).toBe(false)
        }
    })

    it("renders the mix as the 24 kHz mono WAV the model hears and reports range, loudness and format", async () => {
        requests.length = 0
        const result = await createHearTool(createDeps()).execute({bars: {from: 1, to: 2}})
        expect(result.ok).toBe(true)
        expect(requests).toEqual([{bars: {from: 1, to: 2}, stems: "none"}])
        expect(payloadOf(result)).toMatchObject({
            heard: "mix", bars: {from: 1, to: 2}, seconds: 4, bpm: 120,
            format: {container: "wav", sampleRate: 24_000, channels: 1, bitDepth: 16}
        })
        expect(payloadOf(result).lufs).toBeTypeOf("number")
        const audio = decodedAudio(result)
        expect(audio.sampleRate).toBe(24_000)
        expect(audio.numberOfChannels).toBe(1)
        expect(audio.numberOfFrames).toBe(4 * 24_000)
        expect(audio.frames[0][48_000]).toBeCloseTo(0.5, 3)
    })

    it("sums the requested stems and flags a stem that reaches another requested one", async () => {
        requests.length = 0
        const result = await createHearTool(createDeps()).execute({bars: {from: 1, to: 1}, stems: ["Bass", "Lead", "Bus", "Bass"]})
        expect(requests[0].stems).toEqual(["Bass", "Lead", "Bus"])
        const payload = payloadOf(result)
        expect(payload.heard).toEqual(["Bass", "Lead", "Bus"])
        expect(JSON.stringify(payload.notes)).toContain("'Bass' also reaches Bus")
        const audio = decodedAudio(result)
        expect(audio.frames[0][12_000]).toBeCloseTo(0.8125, 3)
    })

    it("reports silent stems", async () => {
        const result = await createHearTool(createDeps()).execute({bars: {from: 1, to: 1}, stems: ["Pad"]})
        expect(JSON.stringify(payloadOf(result).notes)).toContain("'Pad' is silent here")
    })

    it("refuses ranges longer than the limit without rendering", async () => {
        requests.length = 0
        const result = await createHearTool(createDeps()).execute({bars: {from: 1, to: 40}})
        expect(result.ok).toBe(false)
        expect(requests).toEqual([])
        const [first] = result.content
        expect(first.type === "inputText" ? first.text : "").toContain(`more than ${HearTool.MaxSeconds} s`)
    })
})
