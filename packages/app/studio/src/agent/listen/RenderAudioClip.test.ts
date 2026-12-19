import {describe, expect, it} from "vitest"
import {DefaultObservableValue, isDefined, Optional} from "@opendaw/lib-std"
import {ConstantTempoMap, WavFile} from "@opendaw/lib-dsp"
import type {AgentToolResult, JsonObject} from "@/agent/AgentTool"
import type {SignatureEvent} from "@opendaw/studio-adapters"
import type {Project} from "@opendaw/studio-core"
import {AgentRender, type AgentRenderRequest} from "./AgentRender"
import {BarRange, RenderTimeline} from "./RenderTimeline"
import type {RenderAudioClipDeps} from "./RenderAudioClip"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

// studio-core extends AudioWorkletNode at module load, so it is imported after the stub above
const {RenderAudioClip} = await import("./RenderAudioClip")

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

const createDeps = (overrides: Partial<RenderAudioClipDeps> = {}): RenderAudioClipDeps => ({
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

describe("render_audio_clip", () => {
    it("has an object schema and describes the playback format", () => {
        const tool = RenderAudioClip.create(createDeps())
        expect(tool.name).toBe("render_audio_clip")
        expect(tool.resource).toBe("project")
        expect(tool.inputSchema.type).toBe("object")
        expect(tool.description).toContain("24 kHz mono 16-bit WAV")
        expect(tool.description).toContain('browse_library({kind:"sample",source:"user"})')
        expect(tool.description).toContain("sample:<uuid>")
    })

    it("rejects malformed arguments before rendering", async () => {
        const tool = RenderAudioClip.create(createDeps())
        const malformed: ReadonlyArray<JsonObject> = [{bars: {from: 1}}, {bars: {from: 4, to: 2}}, {stems: "Bass"}, {stems: [1]}]
        for (const args of malformed) {
            const result = await tool.execute(args)
            expect(result.ok).toBe(false)
        }
    })

    it("renders the mix as the 24 kHz mono WAV the model hears and reports range, loudness and format", async () => {
        requests.length = 0
        const result = await RenderAudioClip.create(createDeps()).execute({bars: {from: 1, to: 2}})
        expect(result.ok).toBe(true)
        expect(requests).toEqual([{bars: {from: 1, to: 2}, stems: "none", dynamics: false}])
        expect(payloadOf(result)).toMatchObject({
            heard: "mix", bars: {from: 1, to: 2}, seconds: 4, bpm: 120,
            format: {container: "wav", sampleRate: 24_000, channels: 1, bitDepth: 16}
        })
        expect(payloadOf(result).lufs).toBeTypeOf("number")
        expect(payloadOf(result)).not.toHaveProperty("check")
        const audio = decodedAudio(result)
        expect(audio.sampleRate).toBe(24_000)
        expect(audio.numberOfChannels).toBe(1)
        expect(audio.numberOfFrames).toBe(4 * 24_000)
        expect(audio.frames[0][48_000]).toBeCloseTo(0.5, 3)
    })

    it("sums the requested stems and flags a stem that reaches another requested one", async () => {
        requests.length = 0
        const result = await RenderAudioClip.create(createDeps()).execute({bars: {from: 1, to: 1}, stems: ["Bass", "Lead", "Bus", "Bass"]})
        expect(requests[0].stems).toEqual(["Bass", "Lead", "Bus"])
        const payload = payloadOf(result)
        expect(payload.heard).toEqual(["Bass", "Lead", "Bus"])
        expect(JSON.stringify(payload.notes)).toContain("'Bass' also reaches Bus")
        const audio = decodedAudio(result)
        expect(audio.frames[0][12_000]).toBeCloseTo(0.8125, 3)
    })

    it("reports silent stems", async () => {
        const result = await RenderAudioClip.create(createDeps()).execute({bars: {from: 1, to: 1}, stems: ["Pad"]})
        expect(JSON.stringify(payloadOf(result).notes)).toContain("'Pad' is silent here")
    })

    it("refuses ranges longer than the limit without rendering", async () => {
        requests.length = 0
        const result = await RenderAudioClip.create(createDeps()).execute({bars: {from: 1, to: 40}})
        expect(result.ok).toBe(false)
        expect(requests).toEqual([])
        const [first] = result.content
        expect(first.type === "inputText" ? first.text : "").toContain(`more than ${RenderAudioClip.MaxSeconds} s`)
    })

    it("validates the new options before rendering", () => {
        expect(RenderAudioClip.parseArguments({stems: ["Bass"], without: ["Lead"]}).failureReason()).toMatch(/do not combine/)
        expect(RenderAudioClip.parseArguments({beats: {start: -1, length: 2}}).failureReason()).toMatch(/'beats'/)
        expect(RenderAudioClip.parseArguments({preRoll: 9}).failureReason()).toMatch(/'preRoll'/)
        expect(RenderAudioClip.parseArguments({reference: "track.wav"}).failureReason()).toMatch(/sample:<uuid>/)
        expect(RenderAudioClip.parseArguments({reference: "a".repeat(36)}).failureReason()).toMatch(/sample:<uuid>/)
        expect(RenderAudioClip.parseArguments({reference: "https://example.org/track.wav"}).failureReason()).toMatch(/sample:<uuid>/)
        expect(RenderAudioClip.parseArguments({referenceAt: 3}).failureReason()).toMatch(/needs a 'reference'/)
        expect(RenderAudioClip.parseArguments({}).result()).toEqual({
            bars: undefined, beats: undefined, stems: [], without: [], preRoll: RenderAudioClip.DefaultPreRoll, reference: undefined, referenceAt: 0
        })
    })

    // each bar holds its own number / 10, so the heard bars show where the clip was cut
    const barRender = (request: AgentRenderRequest): AgentRender => {
        const render = fakeRender(request)
        const from = render.bars.from
        const value = (frame: number) => 0.1 * (from + render.barStartFrames.filter(start => start <= frame).length - 1)
        const channel = Float32Array.from({length: AgentRender.frameCount(render)}, (_value, frame) => value(frame))
        return {...render, mix: [channel, channel]}
    }

    it("renders a pre-roll bar before the range and cuts it off", async () => {
        requests.length = 0
        const deps = createDeps({render: async (_project: Project, request: AgentRenderRequest) => {
            requests.push(request)
            return barRender(request)
        }})
        const result = await RenderAudioClip.create(deps).execute({bars: {from: 3, to: 4}})
        expect(requests[0].bars).toEqual({from: 2, to: 4})
        expect(payloadOf(result)).toMatchObject({bars: {from: 3, to: 4}, seconds: 4, preRollBars: 1})
        const audio = decodedAudio(result)
        expect(audio.numberOfFrames).toBe(4 * 24_000)
        expect(audio.frames[0][24_000]).toBeCloseTo(0.3, 3)
        expect(audio.frames[0][72_000]).toBeCloseTo(0.4, 3)
        requests.length = 0
        await RenderAudioClip.create(deps).execute({bars: {from: 3, to: 4}, preRoll: 0})
        await RenderAudioClip.create(deps).execute({bars: {from: 1, to: 2}})
        expect(requests.map(request => request.bars)).toEqual([{from: 3, to: 4}, {from: 1, to: 2}])
    })

    it("cuts a window of quarter notes out of the bars", async () => {
        const deps = createDeps({render: async (_project: Project, request: AgentRenderRequest) => barRender(request)})
        const result = await RenderAudioClip.create(deps).execute({bars: {from: 2, to: 3}, beats: {start: 3, length: 2}})
        expect(payloadOf(result)).toMatchObject({beats: {start: 3, length: 2}, seconds: 1})
        const audio = decodedAudio(result)
        expect(audio.numberOfFrames).toBe(24_000)
        expect(audio.frames[0][6_000]).toBeCloseTo(0.2, 3)
        expect(audio.frames[0][18_000]).toBeCloseTo(0.3, 3)
        const past = await RenderAudioClip.create(deps).execute({bars: {from: 2, to: 3}, beats: {start: 6, length: 4}})
        expect(past.ok).toBe(false)
    })

    it("renders the mix without units from a copy it terminates afterwards", async () => {
        const removed: Array<ReadonlyArray<string>> = []
        let terminated = 0
        const copy = {terminate: () => terminated++} as unknown as Project
        const targets: Array<Project> = []
        const deps = createDeps({
            buildWithout: (_source: Project, units: ReadonlyArray<string>) => {
                removed.push(units)
                return copy
            },
            render: async (target: Project, request: AgentRenderRequest) => {
                targets.push(target)
                return fakeRender(request)
            }
        })
        const result = await RenderAudioClip.create(deps).execute({bars: {from: 1, to: 1}, without: ["Lead", "Pad"]})
        expect(removed).toEqual([["Lead", "Pad"]])
        expect(targets).toEqual([copy])
        expect(terminated).toBe(1)
        expect(payloadOf(result).heard).toEqual({mixWithout: ["Lead", "Pad"]})
        const failing = await RenderAudioClip.create(createDeps({buildWithout: () => {throw new Error("'Nope' is no unit")}}))
            .execute({without: ["Nope"]})
        expect(failing.ok).toBe(false)
    })

    it("adds a reference clip of the same length, both at the loudness of the quieter one", async () => {
        const sine = (amplitude: number, sampleRate: number, seconds: number) => Float32Array.from({length: Math.round(sampleRate * seconds)},
            (_value, index) => amplitude * Math.sin(2 * Math.PI * 1000 * index / sampleRate))
        const deps = createDeps({
            render: async (_project: Project, request: AgentRenderRequest) => {
                const render = fakeRender(request)
                const channel = sine(0.5, SampleRate, AgentRender.frameCount(render) / SampleRate)
                return {...render, mix: [channel, channel]}
            },
            loadReference: async (uuid: string) => {
                expect(uuid).toBe("0b5fc2a3-36f2-4c55-9d0a-7f1e2a4b5c6d")
                const channel = sine(0.1, 44_100, 10)
                return {name: "Ref", channels: [channel, channel], sampleRate: 44_100}
            }
        })
        const result = await RenderAudioClip.create(deps).execute({bars: {from: 1, to: 1}, reference: "sample:0b5fc2a3-36f2-4c55-9d0a-7f1e2a4b5c6d", referenceAt: 5})
        expect(result.ok).toBe(true)
        expect(result.content.filter(item => item.type === "inputAudio")).toHaveLength(2)
        const clips = payloadOf(result).clips as ReadonlyArray<JsonObject>
        expect(clips.map(clip => [clip.audio, clip.label])).toEqual([[0, "project"], [1, "Ref"]])
        expect(clips[0].gainDb).toBeCloseTo(-14, 0)
        expect(clips[1]).toMatchObject({gainDb: 0, at: 5})
        const past = await RenderAudioClip.create(deps).execute({bars: {from: 1, to: 1}, reference: "0b5fc2a3-36f2-4c55-9d0a-7f1e2a4b5c6d", referenceAt: 30})
        expect(past.ok).toBe(false)
        const unavailable = await RenderAudioClip.create(createDeps()).execute({reference: "0b5fc2a3-36f2-4c55-9d0a-7f1e2a4b5c6d"})
        expect(unavailable.ok).toBe(false)
    })
})
