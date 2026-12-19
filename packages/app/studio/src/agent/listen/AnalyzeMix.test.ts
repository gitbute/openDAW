import {describe, expect, it} from "vitest"
import {DefaultObservableValue, isDefined, Optional} from "@opendaw/lib-std"
import {ConstantTempoMap, PPQN} from "@opendaw/lib-dsp"
import type {AgentToolResult, JsonObject} from "@/agent/AgentTool"
import type {SignatureEvent} from "@opendaw/studio-adapters"
import type {Project} from "@opendaw/studio-core"
import type {AgentRender, AgentRenderRequest} from "./AgentRender"
import {AudioClip} from "./AudioClip"
import {BarRange, RenderTimeline} from "./RenderTimeline"
import type {RenderContext} from "./RenderContext"
import type {ListenView} from "./ListenViews"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

// studio-core extends AudioWorkletNode at module load, so it is imported after the stub above
const {ListenRequest} = await import("./ListenRequest")
const {AnalyzeMix} = await import("./AnalyzeMix")
const {LegacyAudition} = await import("./LegacyAudition")

const events: ReadonlyArray<SignatureEvent> = [{index: -1, accumulatedPpqn: 0, accumulatedBars: 0, nominator: 4, denominator: 4}]
const tempoMap = new ConstantTempoMap(new DefaultObservableValue(120))
const fakeProject = {} as unknown as Project

const fakeRender = (request: AgentRenderRequest): AgentRender => {
    const span = RenderTimeline.span(events, tempoMap, request.bars ?? {from: 1, to: 4}, 1000, 0)
    const channel = new Float32Array(span.totalFrames).fill(0.5)
    return {
        sampleRate: 1000, mix: [channel, channel], bars: span.bars,
        stems: [
            {label: "Bass", unitUuid: "a", channels: [channel, channel], silent: false, feeds: []},
            {label: "Lead", unitUuid: "b", channels: [new Float32Array(span.totalFrames), new Float32Array(span.totalFrames)], silent: true, feeds: []}
        ],
        startSeconds: span.startSeconds, durationSeconds: span.totalFrames / 1000, tailSeconds: 0,
        barStartFrames: span.barStartFrames, stepSeconds: span.stepSeconds, bpm: span.bpm, signature: span.signature,
        warnings: ["'Lead' is silent"]
    }
}

const fakeView = (key: string): ListenView => ({key, summary: `${key} view`, render: async () => `data:image/png;base64,${key}`})
const fakeViews: ReadonlyArray<ListenView> = [fakeView("spectrogram"), fakeView("loudness")]

const createDeps = (overrides: Partial<RenderContext.Dependencies> = {}): RenderContext.Dependencies => ({
    project: () => fakeProject,
    stemCount: () => 2,
    analyze: (render: AgentRender): JsonObject => ({loudness: render.bars.to}),
    views: fakeViews,
    supportsImages: () => true,
    render: async (_project: Project, request: AgentRenderRequest) => fakeRender(request),
    resolveSpan: (_project: Project, bars: Optional<BarRange>) => RenderTimeline.span(events, tempoMap, bars ?? {from: 1, to: 4}, 48_000, 0),
    ...overrides
})

const payloadOf = (result: AgentToolResult): JsonObject => {
    const [first] = result.content
    if (first.type !== "inputText") {throw new Error("expected text first")}
    return JSON.parse(first.text)
}

describe("analyze_mix and legacy audition", () => {
    it("separates measurements from auditions and makes audio opt-in", async () => {
        const analyze = AnalyzeMix.create(createDeps())
        const audition = LegacyAudition.create(createDeps())
        expect(analyze.name).toBe("analyze_mix")
        expect(analyze.resource).toBe("project")
        expect(audition.name).toBe("audition")
        expect(typeof audition.resource === "function" && audition.resource({sound: "Nano"})).toBe("sandbox")
        expect(typeof audition.resource === "function" && audition.resource({swap: {}})).toBe("project")
        expect((await analyze.execute({sound: {device: "Nano"}})).ok).toBe(false)
        expect((await audition.execute({})).ok).toBe(false)
        expect((await analyze.execute({hear: true})).ok).toBe(false)
        expect((await analyze.execute({})).content).toHaveLength(1)
    })
    it("describes a low-end pair check and how to select an imported reference", async () => {
        const tool = AnalyzeMix.create(createDeps({
            analyze: (_render, _window, _describe, {relate}) => ({relations: relate?.pairs.length ?? 0})
        }))
        expect(tool.description).toContain('browse_library({kind:"sample",source:"user"})')
        expect(tool.description).toContain('relate:[["Kick","Bass"]]')
        const result = await tool.execute({stems: ["Kick", "Bass"], relate: [["Kick", "Bass"]], band: [30, 120]})
        expect(payloadOf(result).analysis).toMatchObject({relations: 1})
    })
    it("distinguishes isolated sounds from project swaps in the schema and at execution", () => {
        const variations = [{label: "a", device: "Nano"}]
        const swap = {unit: "Bass", variations}
        const fields = ["descriptors"]
        expect(LegacyAudition.create(createDeps()).inputSchema).toMatchObject({properties: {
            fields: {description: expect.stringContaining("Only with swap")},
            notes: {description: expect.stringContaining("16th steps")}
        }})
        expect(ListenRequest.parseArguments({variations, fields}).failureReason()).toMatch(/'fields' requires 'swap'.*'detail'/)
        expect(ListenRequest.parseArguments({sound: variations[0], fields}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({variations, swap}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({swap, soundBars: 2}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({swap, notes: []}).failureReason()).toContain("swap.variations[].notes")
        expect(ListenRequest.parseArguments({swap, detail: "full"}).failureReason()).toContain("'fields'")
        expect(ListenRequest.parseArguments({swap, focus: {note: 1}}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({swap, fields: ["reference"]}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({swap, fields}).result().source).toMatchObject({kind: "project", fields})
        expect(ListenRequest.parseArguments({sound: "Nano", swap}).isFailure()).toBe(true)
    })
    it("skips stems and plugin metering for loudness alone", async () => {
        const requests: Array<AgentRenderRequest> = []
        const tool = AnalyzeMix.create(createDeps({render: async (_project, request) => {
            requests.push(request)
            return fakeRender(request)
        }}))
        expect((await tool.execute({fields: ["loudness"]})).ok).toBe(true)
        expect(requests).toMatchObject([{stems: "none", dynamics: false}])
    })
    it("keeps measured overlaps and stereo in the mix summary even with a restricted field list", async () => {
        const pair = ["Bass", "Lead"]
        const overlap = {pair, score: 0.8, bandsHz: [100, 125]}
        const tool = AnalyzeMix.create(createDeps({
            render: async (_project, request) => {
                const render = fakeRender(request)
                return {...render, stems: render.stems.map(stem => ({...stem, channels: render.mix, silent: false}))}
            },
            analyze: () => ({mix: {lufs: -13, truePeakDbtp: -2, crestDb: 10}, masking: [overlap]})
        }))
        const payload = payloadOf(await tool.execute({stems: "all", fields: ["spectrum"]}))
        expect(payload.analysis).toEqual({mix: {}})
        expect(payload.mixSummary).toMatchObject({
            lufs: -13, truePeakDbtp: -2, crestDb: 10,
            stereo: {rightMinusLeftDb: 0, correlation: 1},
            strongestSpectralOverlaps: [overlap], followUp: {relate: [pair]}
        })
    })

    it("distinguishes unmeasured masking from a measured empty result", async () => {
        const tool = AnalyzeMix.create(createDeps({
            render: async (_project, request) => ({...fakeRender(request), stems: []}),
            analyze: () => ({mix: {lufs: -13, lufsPerBar: [-14, -11, -12, -15]}, masking: []})
        }))
        const payload = payloadOf(await tool.execute({stems: "none", fields: ["loudness"]}))
        expect(payload.mixSummary).toMatchObject({
            renderedStems: 0, masking: expect.stringContaining("Unavailable"), followUp: expect.stringMatching(/bar 2.*relate/)
        })
    })

    it("releases the project queue on cancelled swap setup and disposes a late copy", async () => {
        const {AgentToolQueue} = await import("../AgentToolQueue")
        const queue = new AgentToolQueue()
        const started = Promise.withResolvers<void>()
        const copy = Promise.withResolvers<Project>()
        const controller = new AbortController()
        const renders: Array<Project> = []
        const deps = createDeps({
            buildVariation: () => {
                started.resolve()
                return copy.promise
            },
            render: async (project, request) => {
                renders.push(project)
                return fakeRender(request)
            }
        })
        const swap = {unit: "Bass", variations: [{label: "test", device: "Nano"}]}
        const waiting = queue.dispatch(LegacyAudition.create(deps), {swap}, controller.signal)
        await started.promise
        controller.abort()
        expect((await waiting).ok).toBe(false)
        expect((await queue.dispatch(AnalyzeMix.create(deps), {}, new AbortController().signal)).ok).toBe(true)
        const disposed = Promise.withResolvers<void>()
        const late = Object.create(fakeProject)
        late.terminate = disposed.resolve
        copy.resolve(late)
        await disposed.promise
        expect(renders).toEqual([fakeProject, fakeProject])
    })
    it("adds a legend for the relations, reference and descriptors an answer carries", async () => {
        const {ListenFields} = await import("./ListenFields")
        expect(ListenFields.withLegends({analysis: {relations: [{pair: ["Kick", "Bass"]}], stems: [{sound: {envelope: {attackMs: 3}}}]}}).legend)
            .toEqual({relations: expect.stringContaining("tailMs"), descriptors: expect.stringContaining("attackMs")})
        expect(ListenFields.withLegends({analysis: {reference: {sample: "Ref"}}}).legend).toEqual({reference: expect.stringContaining("balanceDb")})
        expect(ListenFields.withLegends({analysis: {mix: {lufs: -9}}}).legend).toBeUndefined()
    })
    it("parses arguments with defaults", () => {
        expect(ListenRequest.parseArguments({}).result())
            .toEqual({source: {kind: "project", bars: undefined, stems: undefined, viewOf: []}, focus: undefined, views: [], detail: "summary", hear: false})
        expect(ListenRequest.parseArguments({bars: {from: 2, to: 3}, stems: ["Bass"], views: ["loudness", "loudness"]}).result())
            .toEqual({source: {kind: "project", bars: {from: 2, to: 3}, stems: ["Bass"], viewOf: []}, focus: undefined, views: ["loudness"], detail: "summary", hear: false})
        expect(ListenRequest.parseArguments({focus: {from: 1, to: 1.5}}).result().focus).toEqual({kind: "seconds", from: 1, to: 1.5})
        expect(ListenRequest.parseArguments({detail: "full"}).result().detail).toBe("full")
        expect(ListenRequest.parseArguments({detail: "everything"}).failureReason()).toMatch(/'detail' must be/)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, detail: "full"}).result().detail).toBe("full")
        expect(ListenRequest.parseArguments({bars: {from: 0, to: 3}}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({bars: {from: 3, to: 2}}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({stems: "some"}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({views: ["waveform"]}).isFailure()).toBe(true)
        expect(ListenRequest.parseArguments({pattern: "16ths"}).failureReason()).toMatch(/'pattern' needs 'sound'/)
        expect(ListenRequest.parseArguments({focus: {note: 2}}).result().focus).toEqual({kind: "note", note: 2})
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, stems: "all"}).failureReason()).toMatch(/'stems' is for the project/)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, stems: "none"}).isSuccess()).toBe(true)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, focus: {note: 2, from: 0, to: 0}}).result().focus).toEqual({kind: "note", note: 2})
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, viewOf: ["mix"]}).failureReason()).toMatch(/'viewOf' is for the project/)
        expect(ListenRequest.parseArguments({viewOf: ["Bass", "Kick", "mix"], views: ["spectrogram", "loudness", "spectrogram"]}).result().source)
            .toMatchObject({viewOf: ["Bass", "Kick", "mix"]})
        expect(ListenRequest.parseArguments({viewOf: ["a", "b", "c", "d", "e"]}).failureReason()).toMatch(/at most 4 channels/)
        const sound = ListenRequest.parseArguments({sound: {device: "Nano"}, soundBars: 1, focus: {note: 2}}).result()
        expect(sound.source.kind).toBe("sound")
        expect(sound.views).toEqual([])
        expect(sound.focus).toEqual({kind: "note", note: 2})
    })
    it("returns analysis, render facts and images", async () => {
        const tool = AnalyzeMix.create(createDeps())
        const result = await tool.execute({bars: {from: 2, to: 3}, detail: "full", views: ["spectrogram", "loudness"]})
        expect(result.ok).toBe(true)
        const payload = payloadOf(result)
        expect(payload.analysis).toEqual({loudness: 3})
        expect(payload.range).toMatchObject({bars: {from: 2, to: 3}, durationSeconds: 4, startSeconds: 2, bpm: 120, signature: "4/4"})
        expect(payload.silentStems).toEqual(["Lead"])
        expect(payload.stemSource).toContain("already isolated")
        expect(payload.warnings).toEqual(["'Lead' is silent"])
        expect(payload.views).toEqual(["spectrogram", "loudness"])
        expect(payload.mixPeakDb).toBeCloseTo(-6, 0)
        expect(result.content.slice(1)).toEqual([
            {type: "inputImage", imageUrl: "data:image/png;base64,spectrogram"},
            {type: "inputImage", imageUrl: "data:image/png;base64,loudness"}
        ])
    })
    it("skips images for models without image input", async () => {
        const tool = AnalyzeMix.create(createDeps({supportsImages: () => false}))
        const result = await tool.execute({views: ["spectrogram"]})
        expect(result.content).toHaveLength(1)
        expect(payloadOf(result).notes).toEqual(["Views skipped because image output is unavailable."])
    })
    it("caps the range with a clear error", async () => {
        const tool = AnalyzeMix.create(createDeps())
        const result = await tool.execute({bars: {from: 1, to: 65}})
        expect(result.ok).toBe(false)
        expect(result.content[0]).toMatchObject({text: expect.stringContaining("at most 64 bars")})
        const whole = await AnalyzeMix.create(createDeps({
            resolveSpan: () => RenderTimeline.span(events, tempoMap, {from: 1, to: 100}, 48_000, 0)
        })).execute({})
        expect(whole.ok).toBe(false)
    })
    it("falls back to the mix only when stems exceed the budget, and refuses an explicit 'all'", async () => {
        const requested: Array<AgentRenderRequest> = []
        const deps = createDeps({
            stemCount: () => 200,
            render: async (_project: Project, request: AgentRenderRequest) => {
                requested.push(request)
                return fakeRender(request)
            }
        })
        const auto = await AnalyzeMix.create(deps).execute({})
        expect(auto.ok).toBe(true)
        expect(requested[0].stems).toBe("none")
        expect(JSON.stringify(payloadOf(auto).notes)).toContain("Stems skipped")
        const explicit = await AnalyzeMix.create(deps).execute({stems: "all"})
        expect(explicit.ok).toBe(false)
        expect(requested).toHaveLength(1)
    })
    it("zooms the analysis and the views into the focus window", async () => {
        const windows: Array<unknown> = []
        const durations: Array<number> = []
        const view: ListenView = {key: "spectrogram", summary: "s", render: async ({render}) => {
            durations.push(render.durationSeconds)
            return "data:image/png;base64,zoom"
        }}
        const tool = AnalyzeMix.create(createDeps({
            views: [view],
            analyze: (_render: AgentRender, window) => {
                windows.push(window)
                return {}
            }
        }))
        const result = await tool.execute({bars: {from: 1, to: 2}, views: ["spectrogram"], focus: {from: 1, to: 1.5}})
        expect(result.ok).toBe(true)
        expect(windows).toEqual([{startFrame: 1000, endFrame: 1500}])
        expect(durations).toEqual([0.5])
        expect(payloadOf(result).focus).toEqual({fromSeconds: 1, toSeconds: 1.5})
        const late = await tool.execute({bars: {from: 1, to: 2}, focus: {from: 9, to: 10}})
        expect(late.ok).toBe(false)
    })
    it("applies the stem budget to stem lists and a separate budget to the sound descriptors", async () => {
        const described: Array<boolean> = []
        const long = createDeps({
            resolveSpan: () => RenderTimeline.span(events, tempoMap, {from: 1, to: 64}, 48_000, 0),
            render: async () => fakeRender({bars: {from: 1, to: 64}}),
            analyze: (_render: AgentRender, _window, describe) => {
                described.push(describe)
                return {}
            }
        })
        const tooMany = await AnalyzeMix.create(long).execute({stems: ["Bass", "Lead", "Pad", "Keys"], views: []})
        expect(tooMany.ok).toBe(false)
        expect(tooMany.content[0]).toMatchObject({text: expect.stringContaining("exceeds the stem budget")})
        const listed = await AnalyzeMix.create(long).execute({stems: ["Bass", "Lead"], views: []})
        expect(listed.ok).toBe(true)
        expect(described).toEqual([false])
        expect(JSON.stringify(payloadOf(listed).notes)).toContain("Sound descriptors skipped")
        const short = await AnalyzeMix.create(createDeps({analyze: (_render: AgentRender, _window, describe) => {
            described.push(describe)
            return {}
        }})).execute({stems: ["Bass"], views: []})
        expect(short.ok).toBe(true)
        expect(described).toEqual([false, true])
    })
    it("caps the images of a sound call", () => {
        const variations = [{label: "a"}, {label: "b"}, {label: "c"}]
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, variations, views: ["spectrogram", "loudness"]}).isSuccess()).toBe(true)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, variations, views: ["spectrogram", "loudness", "scope"]},
            ["spectrogram", "loudness", "scope"]).failureReason()).toMatch(/exceed 8 images/)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, bars: {from: 1, to: 2}}).failureReason()).toMatch(/use 'soundBars'/)
    })
    it("draws every view for each channel in viewOf and renders those channels as stems", async () => {
        const requested: Array<AgentRenderRequest> = []
        const drawn: Array<string> = []
        const view: ListenView = {key: "scope", summary: "s", render: async ({render, title}) => {
            drawn.push(`${title}:${render.stems.length}:${render.mix[0][0]}`)
            return "data:image/png;base64,x"
        }}
        const tool = AnalyzeMix.create(createDeps({
            views: [view],
            render: async (_project: Project, request: AgentRenderRequest) => {
                requested.push(request)
                return fakeRender(request)
            }
        }))
        const result = await tool.execute({bars: {from: 1, to: 2}, stems: "none", viewOf: ["Bass", "mix", "Drums"], views: ["scope"]})
        expect(result.ok).toBe(true)
        expect(requested[0].stems).toEqual(["Bass", "Drums"])
        expect(drawn).toEqual(["Bass:0:0.5", "mix:0:0.5"])
        expect(payloadOf(result).views).toEqual(["scope:Bass", "scope:mix"])
        expect(JSON.stringify(payloadOf(result).notes)).toContain("viewOf 'Drums' is not a rendered channel")
    })
    it("zooms into one note of the first viewOf channel in the project", async () => {
        const hits = (render: AgentRender): AgentRender => {
            const channel = new Float32Array(render.mix[0].length)
            for (const start of [0, 500, 1000, 1500]) {
                for (let index = 0; index < 100; index++) {channel[start + index] = Math.sin(index * 0.5) * (1 - index / 100)}
            }
            return {...render, stems: [{label: "Kick", unitUuid: "k", channels: [channel, channel], silent: false, feeds: []}]}
        }
        const windows: Array<unknown> = []
        const tool = AnalyzeMix.create(createDeps({
            render: async (_project: Project, request: AgentRenderRequest) => hits(fakeRender(request)),
            analyze: (_render: AgentRender, window) => {
                windows.push(window)
                return {}
            }
        }))
        const result = await tool.execute({bars: {from: 1, to: 2}, viewOf: ["Kick"], focus: {note: 2}, views: []})
        expect(result.ok).toBe(true)
        expect(payloadOf(result).focus).toMatchObject({note: 2, notesOf: "Kick"})
        expect(Number(Reflect.get(Object(payloadOf(result).focus), "fromSeconds"))).toBeCloseTo(0.5, 1)
        expect(windows).toHaveLength(1)
    })
    it("reports render failures", async () => {
        const tool = AnalyzeMix.create(createDeps({render: async () => {throw new Error("Unknown stem(s): Drums")}}))
        const result = await tool.execute({stems: ["Drums"]})
        expect(result.ok).toBe(false)
        expect(result.content[0]).toMatchObject({text: "Render failed: Unknown stem(s): Drums"})
    })
    it("parses relate, band, reference, swap and fields for the project only", () => {
        const parsed = ListenRequest.parseArguments({relate: [["Kick", "Bass"]], band: [30, 120], fields: ["relations"]}).result()
        expect(parsed.source).toMatchObject({relate: {pairs: [["Kick", "Bass"]], band: [30, 120]}, band: [30, 120], fields: ["relations"]})
        expect(ListenRequest.parseArguments({relate: [["Kick"]]}).failureReason()).toMatch(/channel pairs/)
        expect(ListenRequest.parseArguments({relate: [["Kick", "kick"]]}).failureReason()).toMatch(/one channel twice/)
        expect(ListenRequest.parseArguments({band: [120, 30]}).failureReason()).toMatch(/lowHz < highHz/)
        expect(ListenRequest.parseArguments({fields: ["everything"]}).failureReason()).toMatch(/'fields' must be/)
        expect(ListenRequest.parseArguments({reference: "nope"}).failureReason()).toMatch(/sample:<uuid>/)
        expect(ListenRequest.parseArguments({sound: {device: "Nano"}, relate: [["a", "b"]]}).failureReason()).toMatch(/'relate' is for the project/)
        const uuid = "0a1b2c3d-0000-4000-8000-000000000001"
        expect(ListenRequest.parseArguments({reference: `sample:${uuid}`}).result().source).toMatchObject({reference: uuid})
        const swapped = ListenRequest.parseArguments({swap: {unit: "Bass", variations: [{label: "b", device: "Nano"}]}}).result()
        expect(swapped.views).toEqual([])
        expect(ListenRequest.parseArguments({swap: {unit: "Bass", variations: [{label: "current", device: "Nano"}]}}).failureReason()).toMatch(/taken/)
        expect(ListenRequest.parseArguments({swap: {unit: "Bass", variations: [{label: "b"}]}}).failureReason()).toMatch(/changes nothing/)
        expect(ListenRequest.overlayChannels([], {pairs: [["Kick", "Bass"], ["Kick", "Sub"]], band: undefined})).toEqual(["Kick", "Bass", "Sub"])
        expect(ListenRequest.overlayChannels(["Bass"], {pairs: [["Kick", "Bass"]], band: undefined})).toEqual(["Bass"])
        expect(ListenRequest.overlayChannels([], undefined)).toEqual(["mix"])
    })
    it("renders the relate channels as stems, draws a multi-channel view once and trims to fields", async () => {
        const requested: Array<AgentRenderRequest> = []
        const drawn: Array<ReadonlyArray<string>> = []
        const overlay: ListenView = {key: "overlay", multiChannel: true, summary: "overlay view", render: async ({channels}) => {
            drawn.push(channels ?? [])
            return "data:image/png;base64,overlay"
        }}
        const tool = AnalyzeMix.create(createDeps({
            stemCount: () => 100,
            views: [...fakeViews, overlay],
            render: async (_project: Project, request: AgentRenderRequest) => {
                requested.push(request)
                return fakeRender(request)
            },
            analyze: (_render, _window, _describe, {relate}) => ({mix: {lufs: -9, thirdOctaveDb: []}, relations: relate?.pairs.length ?? 0, masking: []})
        }))
        const result = await tool.execute({relate: [["Bass", "mix"]], band: [30, 120], views: ["overlay"], fields: ["loudness", "relations"]})
        expect(result.ok).toBe(true)
        expect(requested[0].stems).toEqual(["Bass"])
        expect(drawn).toEqual([["Bass", "mix"]])
        const payload = payloadOf(result)
        expect(payload.views).toEqual(["overlay:Bass+mix"])
        expect(payload.analysis).toEqual({mix: {lufs: -9}, relations: 1})
        expect(payload.stems).toBeUndefined()
    })
    it("compares with a loaded reference and reports a missing one", async () => {
        const uuid = "0a1b2c3d-0000-4000-8000-000000000001"
        const reference = {name: "Ref", sampleRate: 1000, channels: [new Float32Array(8000).fill(0.25), new Float32Array(8000).fill(0.25)]}
        const loaded = await AnalyzeMix.create(createDeps({loadReference: async () => reference})).execute({reference: `sample:${uuid}`, views: []})
        const analysis = payloadOf(loaded).analysis as JsonObject
        expect(analysis.reference).toMatchObject({sample: "Ref", seconds: 8})
        const missing = await AnalyzeMix.create(createDeps({loadReference: async () => {throw new Error("not found")}}))
            .execute({reference: uuid, views: []})
        expect(payloadOf(missing).notes).toEqual([`Reference sample:${uuid} could not be loaded: not found`])
    })
    it("describes optional audio in audition and refuses it for the plain project", () => {
        const tool = LegacyAudition.create(createDeps())
        expect(tool.inputSchema.properties).toMatchObject({hear: {description: expect.stringContaining("24 kHz mono")}})
        expect(ListenRequest.parseArguments({hear: true}).failureReason()).toMatch(/'hear' is for 'sound' and 'swap'/)
        expect(ListenRequest.parseArguments({hear: "yes"}).failureReason()).toMatch(/true or false/)
        expect(ListenRequest.parseArguments({swap: {unit: "Bass", variations: [{label: "b", device: "Nano"}]}, hear: true}).result().hear).toBe(true)
    })
    it("resolves phrase bounds in 3/4 before rendering and passes the patch and notes together", async () => {
        const bars = {from: 2, to: 2}
        const span = RenderTimeline.span([{...events[0], nominator: 3}], tempoMap, bars, 48_000, 0)
        const builds: Array<string> = []
        const renders: Array<Project> = []
        const tool = LegacyAudition.create(createDeps({
            resolveSpan: () => span,
            buildVariation: async (source, unit, sound, _warnings, phrase) => {
                builds.push(unit)
                expect(sound.preset).toBe("Leads/Sync")
                expect(phrase).toEqual({
                    startPpqn: 12 * PPQN.SemiQuaver, endPpqn: 24 * PPQN.SemiQuaver,
                    notes: [{pitch: 60, position: 11, duration: 1, velocity: 1}]
                })
                return source
            },
            render: async (project, request) => {
                renders.push(project)
                return fakeRender(request)
            }
        }))
        const preview = (position: number) => tool.execute({bars, swap: {unit: "Bass", variations: [{
            label: "lead", preset: "Leads/Sync", notes: [{pitch: 60, position, duration: 1, velocity: 127}]
        }]}})
        for (const position of [11.5, 12, 240]) {
            const rejected = await preview(position)
            expect(rejected.ok).toBe(false)
            expect(rejected.content[0]).toMatchObject({text: expect.stringContaining("12 16th steps")})
        }
        expect(renders).toHaveLength(0)
        expect((await preview(11)).ok).toBe(true)
        expect(builds).toEqual(["Bass"])
        expect(renders).toHaveLength(2)
    })
    it("attaches one loudness-matched clip per swap variation when asked to hear", async () => {
        const variationProject = {terminate: () => {}} as unknown as Project
        const tool = LegacyAudition.create(createDeps({
            buildVariation: async () => variationProject,
            buildMuted: () => variationProject,
            analyze: (): JsonObject => ({mix: {lufs: -10}, stems: [{label: "Bass", lufs: -12}]})
        }))
        const swap = {unit: "Bass", variations: [{label: "nano", device: "Nano"}, {label: "without", mute: true}]}
        const result = await tool.execute({bars: {from: 1, to: 2}, swap, hear: true})
        expect(result.ok).toBe(true)
        const clips = result.content.filter(item => item.type === "inputAudio")
        expect(clips).toHaveLength(3)
        expect(clips.every(item => item.type === "inputAudio" && item.audioUrl.startsWith("data:audio/wav;base64,"))).toBe(true)
        expect((payloadOf(result).variations as ReadonlyArray<JsonObject>).map(entry => entry.audio)).toEqual([0, 1, 2])
        const silent = await tool.execute({bars: {from: 1, to: 2}, swap})
        expect(silent.content.some(item => item.type === "inputAudio")).toBe(false)
        const long = await tool.execute({bars: {from: 1, to: 24}, swap, hear: true})
        expect(long.ok).toBe(false)
        const [first] = long.content
        expect(first.type === "inputText" ? first.text : "").toContain(`exceed ${ListenRequest.AudioSeconds} s of audio`)
    })
    it("shows the silent original unmatched and matches audible phrase views and clips to the quietest take", async () => {
        const drawn: Array<AgentRender> = []
        const titles: Array<string> = []
        const state = {level: 0}
        const tool = LegacyAudition.create(createDeps({
            buildVariation: async (source, _unit, _sound, _warnings, phrase) => {
                state.level = phrase?.notes[0].velocity ?? 0
                return source
            },
            render: async (_source, request) => {
                const render = fakeRender(request)
                const channels = [new Float32Array(32).fill(state.level)]
                const mix = [new Float32Array(32).fill(0.125 + state.level)]
                return {...render, mix, sampleRate: AudioClip.SampleRate, warnings: [],
                    stems: [{...render.stems[1], channels, silent: state.level === 0}]}
            },
            analyze: ({stems}): JsonObject => ({
                mix: {lufs: -9},
                stems: [stems[0].silent ? {label: "Lead", silent: true} : {label: "Lead", lufs: stems[0].channels[0][0] === 0.5 ? -12 : -18}]
            }),
            views: [{key: "spectrogram", summary: "spectrogram", render: async ({render, title}) => {
                drawn.push(render)
                titles.push(title ?? "")
                return "data:image/png;base64,x"
            }}]
        }))
        const phrase = (label: string, velocity: number) => ({label, notes: [{pitch: 60, position: 0, duration: 1, velocity}]})
        const swap = {unit: "Lead", variations: [phrase("loud", 0.5), phrase("quiet", 0.25)]}
        const result = await tool.execute({swap, views: ["spectrogram"], hear: true})
        expect(payloadOf(result)).toMatchObject({
            swap: {note: expect.stringContaining("quietest stem (-18 LUFS)")},
            clipOrder: ["current", "loud", "quiet"],
            variations: [
                {label: "current", gainToMatchDb: null, images: [0], imagesMatched: false, audio: 0, audioMatched: false},
                {label: "loud", gainToMatchDb: -6, images: [1], audio: 1},
                {label: "quiet", gainToMatchDb: 0, images: [2], audio: 2}
            ]
        })
        expect(titles).toEqual(["current (unmatched)", "loud (-6.0 dB)", "quiet (0.0 dB)"])
        expect(drawn.map(render => render.mix[0][0])).toEqual([0.125, expect.closeTo(0.125 + 0.5 * 10 ** (-6 / 20), 6), 0.375])
        expect(result.content.filter(item => item.type === "inputImage")).toHaveLength(3)
        expect(result.content.flatMap(item => item.type === "inputAudio" ? [item.audioUrl] : []))
            .toEqual(drawn.map(render => AudioClip.encode(render.mix, render.sampleRate)))
    })
    it("returns unmatched plots without audio when no take has measurable stem loudness", async () => {
        const tool = LegacyAudition.create(createDeps({
            buildVariation: async source => source,
            analyze: () => ({stems: [{label: "Lead", silent: true}]})
        }))
        const swap = {unit: "Lead", variations: [{label: "new", notes: [{pitch: 60, position: 0, duration: 1}]}]}
        const result = await tool.execute({swap, views: ["loudness"]})
        expect(result.content.map(item => item.type)).toEqual(["inputText", "inputImage", "inputImage"])
        expect(payloadOf(result)).toMatchObject({
            swap: {note: expect.stringContaining("Stem matching is unavailable")},
            variations: [{images: [0], imagesMatched: false}, {images: [1], imagesMatched: false}]
        })
    })
    it("swaps one unit in copies of the project, loudness-matched, and never renders the live one changed", async () => {
        const built: Array<string> = []
        let terminated = 0
        const variationProject = {terminate: () => terminated++} as unknown as Project
        const levels = new Map<Project, number>([[fakeProject, -10], [variationProject, -7]])
        const tool = LegacyAudition.create(createDeps({
            buildVariation: async (_source, unit, sound) => {
                built.push(`${unit}:${sound.device}`)
                return variationProject
            },
            render: async (target: Project, request: AgentRenderRequest) => ({...fakeRender(request), warnings: [], lufs: levels.get(target)} as AgentRender),
            // the mix moves by 3 dB, the swapped unit's own stem by 5 dB: the match follows the stem
            analyze: (render: AgentRender, _window, describe) => {
                const lufs: number = Reflect.get(render, "lufs")
                return describe
                    ? {mix: {lufs}, stems: render.stems.map(stem => ({label: stem.label, sound: {brightness: lufs}}))}
                    : {
                        mix: {lufs, spectrumRegionsDb: {}, thirdOctaveDb: []},
                        stems: [{label: "Bass", lufs: lufs === -10 ? -12 : -7}, {label: "Lead", lufs: -20}],
                        masking: [{pair: ["Bass", "Lead"]}, {pair: ["Lead", "Pad"]}]
                    }
            }
        }))
        const result = await tool.execute({bars: {from: 1, to: 2}, swap: {unit: "Bass", variations: [{label: "nano", device: "Nano"}]}})
        expect(result.ok).toBe(true)
        expect(built).toEqual(["Bass:Nano"])
        expect(terminated).toBe(1)
        const variations = payloadOf(result).variations as ReadonlyArray<JsonObject>
        expect(variations.map(({label, gainToMatchDb}) => [label, gainToMatchDb])).toEqual([["current", 0], ["nano", -5]])
        expect(variations[1].unit).toEqual({label: "Bass", lufs: -7})
        expect(variations[1].sound).toBeUndefined()
        expect(variations[1].masking).toEqual([{pair: ["Bass", "Lead"]}])
        expect(typeof variations[1].renderSeconds).toBe("number")
        const described = await tool.execute({bars: {from: 1, to: 2}, fields: ["descriptors"], swap: {unit: "Bass", variations: [{label: "nano", device: "Nano"}]}})
        const withSound = payloadOf(described).variations as ReadonlyArray<JsonObject>
        expect(withSound.map(({sound}) => sound)).toEqual([{brightness: -10}, {brightness: -7}])
        expect(withSound[1].unit).toBeUndefined()
        const failing = await LegacyAudition.create(createDeps({buildVariation: async () => {throw new Error("'Bass' is no instrument unit")}}))
            .execute({swap: {unit: "Bass", variations: [{label: "x", device: "Nano"}]}})
        expect(failing.ok).toBe(true)
        expect((payloadOf(failing).variations as ReadonlyArray<JsonObject>)[1]).toEqual({label: "x", error: "Setup failed: 'Bass' is no instrument unit"})
    })
    it("flags a swap when none of the renders succeed and keeps the error details", async () => {
        const tool = LegacyAudition.create(createDeps({
            buildVariation: async () => {throw new Error("missing device")},
            render: async () => {throw new Error("offline")}
        }))
        const result = await tool.execute({swap: {unit: "Bass", variations: [{label: "nano", device: "Nano"}]}})
        expect(result.ok).toBe(false)
        expect(payloadOf(result).variations).toMatchObject([
            {label: "current", error: "Render failed: offline"},
            {label: "nano", error: "Setup failed: missing device"}
        ])
    })
    it("runs the removal test: the mix without the unit, matched on mix loudness, with the density change", async () => {
        const muted: Array<string> = []
        let terminated = 0
        const mutedProject = {terminate: () => terminated++} as unknown as Project
        const levels = new Map<Project, number>([[fakeProject, -9], [mutedProject, -11.5]])
        const densityOf = (lufs: number) => ({
            line: "bars 1-2", flags: lufs === -9 ? ["2-4 kHz: 3 stems at once in bars 1-2 (Lead, Bass, Pad)"] : [], rows: ["long"],
            overall: lufs === -9 ? {activeMean: 3, elementsMean: 3, foregroundMean: 2, onsetsPerBeat: 6, collisions: 1, crowdedBars: {presence: 2}}
                : {activeMean: 2, elementsMean: 2, foregroundMean: 1, onsetsPerBeat: 4.5, collisions: 0, crowdedBars: {}}
        })
        const drawn: Array<string> = []
        const tool = LegacyAudition.create(createDeps({
            views: [{key: "spectrogram", summary: "spectrogram view", render: async ({title}) => {
                drawn.push(title ?? "")
                return "data:image/png;base64,x"
            }}],
            buildMuted: (_source, unit) => {
                muted.push(unit)
                return mutedProject
            },
            render: async (target: Project, request: AgentRenderRequest) => ({...fakeRender(request), warnings: [], lufs: levels.get(target)} as AgentRender),
            analyze: (render: AgentRender) => {
                const lufs: number = Reflect.get(render, "lufs")
                return {mix: {lufs}, stems: [{label: "Bass", ...(lufs === -9 ? {lufs: -14} : {silent: true})}], masking: [], density: densityOf(lufs)}
            }
        }))
        const result = await tool.execute({bars: {from: 1, to: 2}, views: ["spectrogram"], swap: {unit: "Bass", variations: [{label: "without", mute: true}]}})
        expect(result.ok).toBe(true)
        expect(muted).toEqual(["Bass"])
        expect(terminated).toBe(1)
        const payload = payloadOf(result)
        const [current, without] = payload.variations as ReadonlyArray<JsonObject>
        expect(current).toMatchObject({label: "current", gainToMatchDb: 0, density: {overall: {activeMean: 3}}})
        expect(current.densityDelta).toBeUndefined()
        expect(without).toMatchObject({label: "without", muted: true, mixGainToMatchDb: 2.5, unit: {label: "Bass", silent: true}})
        expect(without.gainToMatchDb).toBeUndefined()
        expect((without.density as JsonObject).rows).toBeUndefined()
        expect(without.densityDelta).toEqual({activeMean: -1, elementsMean: -1, foregroundMean: -1, onsetsPerBeat: -1.5, collisions: -1, crowdedBars: {presence: -2}})
        expect(drawn).toEqual(["current (0.0 dB)", "without (mix 2.5 dB)"])
        expect(String((payload.swap as JsonObject).note)).toContain("mixGainToMatchDb")
        const trimmed = payloadOf(await tool.execute({bars: {from: 1, to: 2}, fields: ["loudness"], swap: {unit: "Bass", variations: [{label: "without", mute: true}]}}))
        expect((trimmed.variations as ReadonlyArray<JsonObject>)[1].densityDelta).toBeUndefined()
        expect((trimmed.variations as ReadonlyArray<JsonObject>)[1].mixGainToMatchDb).toBe(2.5)
    })
})
