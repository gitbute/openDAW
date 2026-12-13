import {Attempt, Attempts, int, isDefined, Nullable, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {AgentTool, JsonObject, JsonValue} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {Project} from "@opendaw/studio-core"
import {SoundDescriptors} from "@/agent/analysis/SoundDescriptors"
import type {AnalyzeOptions, ListenDetail} from "@/agent/analysis/ListenAnalysis"
import {SoundSource, SoundSourceDeps} from "@/agent/audition/SoundSource"
import {AuditionRequest, AuditionSpec} from "@/agent/audition/AuditionSpec"
import {AgentRender, AgentRenderRequest, FrameWindow, StemRequest} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"
import {ListenView, ListenViews} from "./ListenViews"
import {ListenFocus} from "./ListenFocus"
import {DeviceLoad} from "./DeviceLoad"
import {ListenField, ListenFields} from "./ListenFields"
import {AudioClip} from "./AudioClip"
import {Band, ChannelPair, ChannelRelation, RelateRequest} from "@/agent/analysis/ChannelRelation"
import {ReferenceAudio, ReferenceCompare} from "@/agent/analysis/ReferenceCompare"
import {MixSwap, MixVariation, MixVariations} from "@/agent/audition/MixVariations"
import {MixDensity} from "@/agent/analysis/MixDensity"
import type {SoundSpec} from "@/agent/audition/AuditionSpec"

export type ListenToolDeps = {
    readonly project: Provider<Project>
    readonly analyze: (render: AgentRender, window: Optional<FrameWindow>, describe: boolean, options: AnalyzeOptions) => JsonObject
    readonly supportsImages: Provider<boolean>
    readonly sandbox?: SoundSourceDeps
    readonly render?: (project: Project, request: AgentRenderRequest, signal?: AbortSignal) => Promise<AgentRender>
    readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
    readonly views?: ReadonlyArray<ListenView>
    readonly stemCount?: (project: Project) => int
    readonly loadReference?: (uuid: string) => Promise<ReferenceAudio>
    readonly buildVariation?: (source: Project, unit: string, sound: SoundSpec, warnings: Array<string>) => Promise<Project>
    readonly buildMuted?: (source: Project, unit: string) => Project
}

export type ProjectListen = {
    readonly kind: "project"
    readonly bars: Optional<BarRange>
    readonly stems: Optional<StemRequest>
    readonly viewOf: ReadonlyArray<string>
    readonly relate: Optional<RelateRequest>
    readonly band: Optional<Band>
    readonly reference: Optional<string>
    readonly swap: Optional<MixSwap>
    readonly fields: Optional<ReadonlyArray<ListenField>>
}

export type ListenSource = ProjectListen | { readonly kind: "sound", readonly request: AuditionRequest }

export type ListenArguments = {
    readonly source: ListenSource
    readonly focus: Optional<ListenFocus>
    readonly views: ReadonlyArray<string>
    readonly detail: ListenDetail
    readonly hear: boolean
}

export namespace ListenTool {
    export const Name = "listen"
    export const MaxBars = 64
    export const MaxSeconds = 240
    export const HearSeconds = AudioClip.MaxSecondsPerCall
    export const HearSchema: JsonObject = {
        type: "boolean",
        description: "'sound' and 'swap' only: also attach every variation's audio, loudness-matched like the views (its gain "
            + "is in the answer), to compare them by ear before you commit one; one clip per variation in order, the "
            + `variation's 'audio' is its clip index; at most ${HearSeconds} s of audio per call (a 'swap' of 8 bars with 2 `
            + `variations is 3 clips). ${AudioClip.Hearing}`
    }
    export const StemBudgetSeconds = 480
    export const DescribeBudgetSeconds = 240
    export const MaxSoundImages = 8
    export const MaxViewTargets = 4
    export const MixTarget = "mix"
    export const SwapBudgetSeconds = 240
    export const ProjectOnlyKeys: ReadonlyArray<string> = ["relate", "band", "reference", "swap", "fields"]
    export const StemSource = "Each stem is one unit's own channel-strip output (after its effects, volume, pan and the live mute/solo)"
        + " from the same render as the mix, so it is already isolated; a group or aux stem contains what is routed into it."
    const SoundOnlyKeys: ReadonlyArray<string> = ["effects", "notes", "pattern", "root", "bpm", "soundBars", "variations"]

    export const Description = [
        "Render audio offline and measure it; the live project is never changed.",
        `The project (default): the requested bars (at most ${MaxBars} bars, ${MaxSeconds} s per call) as the mix plus stems.`,
        StemSource, "No need to solo units to hear them alone.",
        "Stem lufs is gated (only where the stem plays, activeFraction), so a part playing briefly reads louder than it sits in the mix.",
        "'sound': one instrument (stock, Apparat code, preset, wclap:<clapId> or a library sample:<uuid>) with optional effects plays a",
        `built-in pattern or your notes in a throwaway sandbox; up to ${AuditionSpec.MaxVariations} variations render side by side, each with the gain`,
        "that matches it to the quietest; sound calls run in parallel with other tools and subagents.",
        "Which to use: 'sound' to shape a sound in isolation before it goes into the project; 'swap' to compare changes of one unit",
        "inside the real mix or to mute it (the removal test); 'relate' for how two channels interact in time (a kick tail against",
        "the bass, ducking); 'reference' to compare the mix with an imported track; density to see how busy the arrangement is.",
        "Every answer has loudness (LUFS, LRA, true peak, crest), lufsPerBar, spectrum regions and warnings; the mix adds rmsPerBar",
        "(unweighted) and lowRmsPerBar (30-120 Hz): read build vs drop from those, K-weighted LUFS hides the low end. The project adds",
        "the 1/3-octave spectrum, stereo, timing, masking pairs, scriptLoad (real-time CPU of script devices), dynamics (gain reduction",
        "of every Compressor, a named sidechain = ducking, and Maximizer; WebCLAP dynamics measured from audio at the cost of one",
        "extra render), loudnessDiagnosis (which stem the limiter's reduction or the loudest peaks come from) and density.",
        "renderSeconds is the offline render time, a rough CPU figure for plugins; 'sound' hints when a preset plays octaves away",
        "from the notes or very quietly. A silent stem or variation that should play means its device threw or produced NaN",
        "(Apparat/Werkstatt silence themselves; the warning names the error) or it is muted.",
        MixDensity.Legend,
        "Sound descriptors (notes, envelope, pitch, timbre, movement, space, dynamics; the answer's legend explains each field)",
        `come per 'sound' variation and for the project stems listed by label or focused (up to ${DescribeBudgetSeconds} stem-seconds).`,
        "Trust pitch centsOff from confidence 0.7; swept or percussive notes report pitch.tail (the settled pitch); sustainDb is relative",
        "to the peak. Relations and reference readings also come with their legend."
    ].join(" ")

    export const inputSchema = (views: ReadonlyArray<ListenView> = ListenViews.all()): JsonObject => ({
        type: "object",
        additionalProperties: false,
        properties: {
            bars: {
                type: "object",
                additionalProperties: false,
                description: "Project only. 1-based inclusive bar range; omit for the whole arrangement.",
                properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                required: ["from", "to"]
            },
            stems: {
                description: `Project only. 'none', 'all' or unit labels (as inspect_project lists them). Default: all while units x seconds fit ${StemBudgetSeconds} stem-seconds, else none.`,
                anyOf: [
                    {type: "string", enum: ["none", "all"]},
                    {type: "array", items: {type: "string"}, minItems: 1, maxItems: 32}
                ]
            },
            ...AuditionSpec.ListenProperties,
            relate: {
                type: "array",
                maxItems: ChannelRelation.MaxPairs,
                description: "Project only. Channel pairs [first, second] ('mix' or unit labels) for analysis.relations: hits of the first against the second following it, e.g. [[\"Kick\", \"Bass\"]] with band [30, 120] for a kick tail against the bass.",
                items: {type: "array", items: {type: "string"}, minItems: 2, maxItems: 2}
            },
            band: {
                type: "array",
                description: "Project only. [lowHz, highHz] for 'relate' and the overlay view; default the full band.",
                items: {type: "number", minimum: 10, maximum: 24000},
                minItems: 2,
                maxItems: 2
            },
            reference: {type: "string", description: "Project only. 'sample:<uuid>' of a WAV the user imported (browse kind sample) to compare the mix with."},
            swap: MixVariations.Schema,
            hear: HearSchema,
            fields: ListenFields.Schema,
            focus: ListenFocus.Schema,
            detail: {
                type: "string",
                enum: ["summary", "full"],
                description: "'summary' (default): per stem loudness, peak, lufsPerBarRange, spectrum, timing, masking and descriptors without per-note lists (per-note tables only for the focused channel), density as lines. 'full': every stem's lufsPerBar, notes lists, per-note tables and curves of every described stem or variation, density per bar (large with many stems)."
            },
            viewOf: {
                type: "array",
                description: "Project only. Mixer channels to draw every view for, one image per channel and view: 'mix' or unit labels (tracks, buses, aux returns). Default: the mix (spectrogram and loudness also show the stems).",
                items: {type: "string"},
                minItems: 1,
                maxItems: MaxViewTargets
            },
            views: {
                type: "array",
                description: `Images, pick the one that answers your question (default ['spectrogram'] for the project, none for 'sound' and 'swap', where each variation gets its own; at most ${MaxSoundImages} images per call; [] for numbers only): ${views.map(({summary}) => summary).join("; ")}.`,
                items: {type: "string", enum: views.map(({key}) => key)},
                maxItems: views.length
            }
        }
    })

    export const InputSchema = inputSchema()

    const isObject = (value: Optional<JsonValue>): value is JsonObject =>
        isDefined(value) && typeof value === "object" && !Array.isArray(value)

    const isArray = (value: Optional<JsonValue>): value is ReadonlyArray<JsonValue> => Array.isArray(value)

    export const usesSound = (args: JsonObject): boolean => isObject(args.sound)

    export const parseArguments = (args: JsonObject, viewKeys: ReadonlyArray<string> = ListenViews.keys()): Attempt<ListenArguments, string> => {
        const {stems: stemsValue, views: viewsValue, focus: focusValue} = args
        const sound = usesSound(args)
        let views: ReadonlyArray<string> = sound ? [] : ["spectrogram"]
        if (isDefined(viewsValue)) {
            if (!isArray(viewsValue) || !viewsValue.every(view => typeof view === "string" && viewKeys.includes(view))) {
                return Attempts.err(`'views' must be a list of ${viewKeys.map(key => `'${key}'`).join(" | ")}`)
            }
            views = viewsValue.map(view => String(view)).filter((view, index, array) => array.indexOf(view) === index)
        }
        const focus = ListenFocus.parse(focusValue)
        if (focus.isFailure()) {return Attempts.err(focus.failureReason())}
        const {detail: detailValue} = args
        if (isDefined(detailValue) && detailValue !== "summary" && detailValue !== "full") {
            return Attempts.err("'detail' must be 'summary' or 'full'")
        }
        const detail: ListenDetail = detailValue === "full" ? "full" : "summary"
        if (isDefined(args.hear) && typeof args.hear !== "boolean") {return Attempts.err("'hear' must be true or false")}
        const hear = args.hear === true
        if (hear && !sound && !isDefined(args.swap)) {
            return Attempts.err("'hear' is for 'sound' and 'swap' (A/B by ear); hear the project with the hear tool")
        }
        if (sound) {
            const projectOnly = ProjectOnlyKeys.find(key => isDefined(args[key]))
            if (isDefined(projectOnly)) {return Attempts.err(`'${projectOnly}' is for the project, not for a 'sound'`)}
            if (isDefined(stemsValue) && stemsValue !== "none") {return Attempts.err("'stems' is for the project; a 'sound' renders on its own")}
            if (isDefined(args.bars)) {return Attempts.err("'bars' is the project's bar range; with 'sound' use 'soundBars' (1..4)")}
            if (isDefined(args.viewOf)) {return Attempts.err("'viewOf' is for the project; with 'sound' every variation gets its own views")}
            const variations = isArray(args.variations) ? Math.max(1, args.variations.length) : 1
            if (variations * views.length > MaxSoundImages) {
                return Attempts.err(`${variations} variations x ${views.length} views exceed ${MaxSoundImages} images; request fewer views or variations`)
            }
            return AuditionSpec.parseArguments(args)
                .map((request): ListenArguments => ({source: {kind: "sound", request}, focus: focus.result(), views, detail, hear}))
        }
        const soundOnly = SoundOnlyKeys.find(key => isDefined(args[key]))
        if (isDefined(soundOnly)) {return Attempts.err(`'${soundOnly}' needs 'sound' (listening to a sound in a sandbox)`)}
        const viewOfValue = args.viewOf
        let viewOf: ReadonlyArray<string> = []
        if (isDefined(viewOfValue)) {
            if (!isArray(viewOfValue) || viewOfValue.length === 0 || !viewOfValue.every(label => typeof label === "string")) {
                return Attempts.err("'viewOf' must be a list of 'mix' and/or unit labels")
            }
            viewOf = viewOfValue.map(label => String(label)).filter((label, index, array) => array.indexOf(label) === index)
            if (viewOf.length > MaxViewTargets) {return Attempts.err(`'viewOf' takes at most ${MaxViewTargets} channels per call`)}
            if (viewOf.length * views.length > MaxSoundImages) {
                return Attempts.err(`${viewOf.length} channels x ${views.length} views exceed ${MaxSoundImages} images; request fewer`)
            }
        }
        const band = parseBand(args.band)
        if (band.isFailure()) {return Attempts.err(band.failureReason())}
        const relate = parseRelate(args.relate, band.result())
        if (relate.isFailure()) {return Attempts.err(relate.failureReason())}
        const {reference} = args
        if (isDefined(reference) && (typeof reference !== "string" || !/^(sample:)?[0-9a-f-]{36}$/i.test(reference.trim()))) {
            return Attempts.err("'reference' must be 'sample:<uuid>' (browse kind sample lists the imported samples)")
        }
        const swap = isDefined(args.swap) ? MixVariations.parse(args.swap) : Attempts.ok(undefined)
        if (swap.isFailure()) {return Attempts.err(swap.failureReason())}
        const swapped = swap.result()
        if (isDefined(swapped)) {
            if (isDefined(reference)) {return Attempts.err("'swap' and 'reference' do not combine; compare with the reference in a call of its own")}
            const images = (swapped.variations.length + 1) * views.length
            if (images > MaxSoundImages) {return Attempts.err(`${swapped.variations.length + 1} renders x ${views.length} views exceed ${MaxSoundImages} images`)}
        }
        const fields = ListenFields.parse(args.fields)
        if (fields.isFailure()) {return Attempts.err(fields.failureReason())}
        return parseProject(args).map(({bars, stems}): ListenArguments => ({
            source: {
                kind: "project", bars, stems, viewOf, relate: relate.result(), band: band.result(), swap: swapped, fields: fields.result(),
                reference: typeof reference === "string" ? reference.trim().replace(/^sample:/, "") : undefined
            },
            focus: focus.result(), views: isDefined(swapped) && !isDefined(viewsValue) ? [] : views, detail, hear
        }))
    }

    const parseBand = (value: Optional<JsonValue>): Attempt<Optional<Band>, string> => {
        if (!isDefined(value)) {return Attempts.ok(undefined)}
        if (!isArray(value) || value.length !== 2) {return Attempts.err("'band' must be [lowHz, highHz]")}
        const [low, high] = value
        if (typeof low !== "number" || typeof high !== "number" || !(low > 0) || !(high > low)) {
            return Attempts.err("'band' must be [lowHz, highHz] with 0 < lowHz < highHz")
        }
        return Attempts.ok([low, high])
    }

    const parseRelate = (value: Optional<JsonValue>, band: Optional<Band>): Attempt<Optional<RelateRequest>, string> => {
        if (!isDefined(value)) {return Attempts.ok(undefined)}
        const message = "'relate' must be a list of channel pairs [first, second] ('mix' or unit labels)"
        if (!isArray(value) || value.length === 0) {return Attempts.err(message)}
        if (value.length > ChannelRelation.MaxPairs) {return Attempts.err(`'relate' takes at most ${ChannelRelation.MaxPairs} pairs`)}
        const pairs: Array<ChannelPair> = []
        for (const entry of value) {
            if (!isArray(entry) || entry.length !== 2) {return Attempts.err(message)}
            const [first, second] = entry
            if (typeof first !== "string" || typeof second !== "string") {return Attempts.err(message)}
            if (first.trim().toLowerCase() === second.trim().toLowerCase()) {
                return Attempts.err(`'relate' pair ['${first}', '${second}'] names one channel twice`)
            }
            pairs.push([first.trim(), second.trim()])
        }
        return Attempts.ok({pairs, band})
    }

    /** Stem labels the relate pairs need rendered ('mix' always is). */
    export const relateStems = (relate: Optional<RelateRequest>): ReadonlyArray<string> =>
        (relate?.pairs ?? []).flatMap(pair => pair).filter(label => label.toLowerCase() !== MixTarget)

    /** The channels a multi-channel view draws together: viewOf, else the relate channels, else the mix. */
    export const overlayChannels = (viewOf: ReadonlyArray<string>, relate: Optional<RelateRequest>): ReadonlyArray<string> => {
        const related = (relate?.pairs ?? []).flatMap(pair => pair)
        const labels = viewOf.length > 0 ? viewOf : related.length > 0 ? related : [MixTarget]
        return labels.filter((label, index, array) => array.findIndex(other => other.toLowerCase() === label.toLowerCase()) === index)
    }

    const parseProject = ({bars: barsValue, stems: stemsValue}: JsonObject): Attempt<{ bars: Optional<BarRange>, stems: Optional<StemRequest> }, string> => {
        let bars: Optional<BarRange> = undefined
        if (isDefined(barsValue)) {
            if (!isObject(barsValue)) {return Attempts.err("'bars' must be an object {from, to}")}
            const {from, to} = barsValue
            if (typeof from !== "number" || typeof to !== "number" || !Number.isInteger(from) || !Number.isInteger(to)) {
                return Attempts.err("'bars.from' and 'bars.to' must be integers")
            }
            if (from < 1 || to < from) {return Attempts.err(`Invalid bar range ${from}..${to}: bars are 1-based and 'to' must be >= 'from'`)}
            bars = {from, to}
        }
        let stems: Optional<StemRequest> = undefined
        if (isDefined(stemsValue)) {
            if (stemsValue === "none" || stemsValue === "all") {
                stems = stemsValue
            } else if (isArray(stemsValue) && stemsValue.every(value => typeof value === "string")) {
                stems = stemsValue.map(value => String(value))
            } else {
                return Attempts.err("'stems' must be 'none', 'all' or a list of unit labels")
            }
        }
        return Attempts.ok({bars, stems})
    }

    export const barCount = ({from, to}: BarRange): int => to - from + 1

    const roundTo = (value: number, digits: int): Nullable<number> => {
        if (!Number.isFinite(value)) {return null}
        const scale = Math.pow(10, digits)
        return Math.round(value * scale) / scale
    }

    export const facts = (render: AgentRender): JsonObject => ({
        range: {
            bars: {from: render.bars.from, to: render.bars.to},
            startSeconds: roundTo(render.startSeconds, 3),
            durationSeconds: roundTo(render.durationSeconds, 3),
            tailSeconds: roundTo(render.tailSeconds, 3),
            bpm: roundTo(render.bpm, 3),
            signature: `${render.signature[0]}/${render.signature[1]}`
        },
        mixPeakDb: roundTo(AgentRender.peakDb(render.mix), 1),
        stems: render.stems.map(stem => ({
            label: stem.label, silent: stem.silent, peakDb: roundTo(AgentRender.peakDb(stem.channels), 1),
            ...(stem.feeds.length > 0 ? {feeds: [...stem.feeds]} : {})
        })),
        ...(render.stems.length > 0 ? {stemSource: StemSource} : {}),
        silentStems: render.stems.filter(stem => stem.silent).map(stem => stem.label),
        ...DeviceLoad.facts(render.deviceLoad ?? []),
        ...((render.dynamics ?? []).length > 0 ? {dynamics: [...(render.dynamics ?? [])]} : {}),
        warnings: [...render.warnings]
    })

    export const describeError = (error: unknown): string => error instanceof Error ? error.message : String(error)

    /** One channel for a view: the default render, the mix alone, or one stem drawn as if it were the mix. */
    export const viewTarget = (render: AgentRender, label: Optional<string>): Optional<AgentRender> => {
        if (!isDefined(label)) {return render}
        if (label.trim().toLowerCase() === MixTarget) {return {...render, stems: []}}
        const stem = render.stems.find(candidate => candidate.label.toLowerCase() === label.trim().toLowerCase())
        return isDefined(stem) ? {...render, mix: stem.channels, stems: []} : undefined
    }
}

export const createListenTool = (deps: ListenToolDeps): AgentTool => {
    const {project, analyze, supportsImages, sandbox} = deps
    const render = deps.render ?? AgentRenderer.render
    const resolveSpan = deps.resolveSpan ?? ((source: Project, bars: Optional<BarRange>) =>
        AgentRenderer.resolveSpan(source, {bars}, AgentRenderer.DefaultSampleRate))
    const views = deps.views ?? ListenViews.all()
    const viewsOf = (keys: ReadonlyArray<string>): ReadonlyArray<ListenView> =>
        keys.flatMap(key => views.filter(view => view.key === key))
    const stemCount = deps.stemCount ?? ((source: Project) => AgentRenderer.stemLabels(source).length)
    let queue: Promise<unknown> = Promise.resolve()
    const compareReference = async (render: AgentRender, uuid: string): Promise<Attempt<JsonObject, string>> => {
        if (!isDefined(deps.loadReference)) {return Attempts.err("'reference' is not available here")}
        const loaded = await Promises.tryCatch(deps.loadReference(uuid))
        if (loaded.status === "rejected") {return Attempts.err(`Reference sample:${uuid} could not be loaded: ${ListenTool.describeError(loaded.error)}`)}
        const musicalEnd = AgentRender.frameCount(render) - Math.round(render.tailSeconds * render.sampleRate)
        const mix = render.mix.map(channel => channel.subarray(0, Math.max(1, musicalEnd)))
        const compared = tryCatch(() => ReferenceCompare.compare(mix, render.sampleRate, loaded.value))
        return compared.status === "success" ? Attempts.ok(compared.value) : Attempts.err(`Reference comparison failed: ${ListenTool.describeError(compared.error)}`)
    }
    const buildVariation = deps.buildVariation ?? (isDefined(sandbox)
        ? (source: Project, unit: string, sound: SoundSpec, warnings: Array<string>) =>
            MixVariations.build(sandbox.host, sandbox.env(), source, unit, sound, warnings)
        : undefined)
    const buildMuted = deps.buildMuted ?? MixVariations.buildMuted
    const listenSwap = async (swap: MixSwap, {bars: requestedBars, stems: listedStems, viewOf, relate, band, fields}: ProjectListen,
                              viewStems: ReadonlyArray<string>, viewKeys: ReadonlyArray<string>, hear: boolean, signal?: AbortSignal): Promise<AgentToolResult> => {
        signal?.throwIfAborted()
        if (!isDefined(buildVariation) && swap.variations.some(({kind}) => kind === "sound")) {return AgentToolResult.failure("'swap' is not available here")}
        const source = project()
        const planned = tryCatch(() => resolveSpan(source, requestedBars))
        if (planned.status === "failure") {return AgentToolResult.failure(ListenTool.describeError(planned.error))}
        const {bars, musicalFrames} = planned.value
        const seconds = musicalFrames / AgentRenderer.DefaultSampleRate
        const renders = swap.variations.length + 1
        if (MixVariations.renderSeconds(swap.variations.length, seconds) > ListenTool.SwapBudgetSeconds) {
            return AgentToolResult.failure(`${renders} renders x ${Math.round(seconds)} s exceed ${ListenTool.SwapBudgetSeconds} s for 'swap'; pass fewer bars (the drop, 8-16 bars) or fewer variations.`)
        }
        if (hear && renders * seconds > ListenTool.HearSeconds) {
            return AgentToolResult.failure(`${renders} clips x ${Math.round(seconds)} s exceed ${ListenTool.HearSeconds} s of audio for 'hear'; pass fewer bars (4-8 bars of the part in question) or fewer variations.`)
        }
        const focusStems = [swap.unit, ...viewStems].filter((label, index, array) => array.indexOf(label) === index)
        const stems: StemRequest = Array.isArray(listedStems) ? [...listedStems, ...focusStems.filter(label => !listedStems.includes(label))]
            : stemCount(source) * seconds <= ListenTool.StemBudgetSeconds ? "all" : focusStems
        const overlay = ListenTool.overlayChannels(viewOf, relate)
        const overlaid = overlay.length === 1 && overlay[0] === ListenTool.MixTarget ? [swap.unit, ListenTool.MixTarget] : overlay
        const variations: ReadonlyArray<Optional<MixVariation>> = [undefined, ...swap.variations]
        const notes: Array<string> = []
        type Rendered = {
            label: string, muted: boolean, render: Optional<AgentRender>, error: Optional<string>, seconds: number, setup: ReadonlyArray<string>
        }
        const buildOf = (variation: MixVariation, setup: Array<string>): Promise<Project> => variation.kind === "mute"
            ? Promise.resolve().then(() => buildMuted(source, swap.unit))
            : isDefined(buildVariation) ? buildVariation(source, swap.unit, variation.sound, setup)
                : Promise.reject(new Error("'swap' is not available here"))
        const rendered: Array<Rendered> = []
        for (const variation of variations) {
            const label = variation?.label ?? MixVariations.CurrentLabel
            const muted = variation?.kind === "mute"
            const setup: Array<string> = []
            const built = isDefined(variation) ? await Promises.tryCatch(buildOf(variation, setup)) : undefined
            if (built?.status === "rejected") {
                rendered.push({label, muted, render: undefined, error: `Setup failed: ${ListenTool.describeError(built.error)}`, seconds: 0, setup})
                continue
            }
            const target = built?.status === "resolved" ? built.value : source
            const started = performance.now()
            const result = await Promises.tryCatch(render(target, {bars, stems}, signal))
            if (target !== source) {target.terminate()}
            const elapsed = (performance.now() - started) / 1000
            rendered.push(result.status === "resolved"
                ? {label, muted, render: result.value, error: undefined, seconds: elapsed, setup}
                : {label, muted, render: undefined, error: `Render failed: ${ListenTool.describeError(result.error)}`, seconds: elapsed, setup})
        }
        const unitLower = swap.unit.toLowerCase()
        const wantsDescriptors = (fields?.includes("descriptors") ?? false)
            || (Array.isArray(listedStems) && listedStems.some(label => label.toLowerCase() === unitLower))
        const describe = wantsDescriptors && renders * seconds <= ListenTool.DescribeBudgetSeconds
        if (wantsDescriptors && !describe) {
            notes.push(`Descriptors skipped: ${renders} renders x ${Math.round(seconds)} s exceed ${ListenTool.DescribeBudgetSeconds} stem-seconds; pass fewer bars.`)
        }
        const measured = rendered.map(entry => {
            if (!isDefined(entry.render)) {return {...entry, analysis: undefined, sound: undefined}}
            const {render: result} = entry
            const analysed = tryCatch(() => analyze(result, undefined, false, {detail: "summary", perNoteChannel: undefined, relate}))
            const unitRender = result.stems.find(stem => stem.label.toLowerCase() === unitLower)
            const described = describe && isDefined(unitRender)
                ? tryCatch(() => analyze({...result, stems: [unitRender]}, undefined, true, {detail: "summary", perNoteChannel: undefined}))
                : undefined
            const stems = described?.status === "success" && Array.isArray(described.value.stems) ? described.value.stems : []
            const sound = stems.flatMap(stem => AgentJson.isJsonObject(stem) && isDefined(stem.sound) ? [stem.sound] : []).at(0)
            return {...entry, analysis: analysed.status === "success" ? analysed.value : undefined, sound}
        })
        const finite = (value: Optional<JsonValue>): Optional<number> =>
            typeof value === "number" && Number.isFinite(value) ? value : undefined
        const unitStemOf = (analysis: Optional<JsonObject>): Optional<JsonObject> => (Array.isArray(analysis?.stems) ? analysis.stems : [])
            .find((stem): stem is JsonObject => AgentJson.isJsonObject(stem) && typeof stem.label === "string" && stem.label.toLowerCase() === unitLower)
        const unitLufsOf = (analysis: Optional<JsonObject>): Optional<number> => finite(unitStemOf(analysis)?.lufs)
        // the unit's own stem, matched to its loudness in 'current' (the mix stays as rendered)
        const reference = unitLufsOf(measured.find(entry => entry.label === MixVariations.CurrentLabel)?.analysis)
            ?? measured.reduce<Optional<number>>((min, {analysis}) => {
                const lufs = unitLufsOf(analysis)
                return isDefined(lufs) && (!isDefined(min) || lufs < min) ? lufs : min
            }, undefined)
        const pickKeys = (value: Optional<JsonValue>, keys: ReadonlyArray<string>): Optional<JsonObject> =>
            AgentJson.isJsonObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key))) : undefined
        const currentAnalysis = measured.find(entry => entry.label === MixVariations.CurrentLabel)?.analysis
        const currentMixLufs = finite(AgentJson.isJsonObject(currentAnalysis?.mix) ? currentAnalysis.mix.lufs : undefined)
        const currentSeconds = rendered.find(entry => entry.label === MixVariations.CurrentLabel && isDefined(entry.render))?.seconds
        const images: Array<string> = []
        const clips: Array<string> = []
        const requested = viewsOf(viewKeys)
        if (requested.length > 0 && !supportsImages()) {notes.push("The current model does not accept images; views were skipped.")}
        const summaries: Array<JsonValue> = []
        for (const {label, muted, render: result, error, seconds: elapsed, analysis, sound, setup} of measured) {
            if (!isDefined(result) || !isDefined(analysis)) {
                summaries.push({label, error: error ?? "analysis failed", ...(setup.length > 0 ? {warnings: [...setup]} : {})})
                continue
            }
            const lufs = unitLufsOf(analysis)
            const mixLufs = finite(AgentJson.isJsonObject(analysis.mix) ? analysis.mix.lufs : undefined)
            const gain = muted
                ? isDefined(mixLufs) && isDefined(currentMixLufs) ? Math.round((currentMixLufs - mixLufs) * 10) / 10 : null
                : isDefined(lufs) && isDefined(reference) ? Math.round((reference - lufs) * 10) / 10 : null
            const unitStem = unitStemOf(analysis)
            const masking = (Array.isArray(analysis.masking) ? analysis.masking : []).filter(entry => JSON.stringify(entry).toLowerCase().includes(`"${unitLower}"`))
            const dynamics = (result.dynamics ?? []).filter(reading => reading.unit === "Master" || reading.unit.toLowerCase() === unitLower)
                .map(({unit, device, grAvgDb, grMaxDb, reducingShare}) => ({unit, device, grAvgDb, grMaxDb, reducingShare}))
            const indices: Array<int> = []
            const matched = isDefined(gain) && (hear || (requested.length > 0 && supportsImages()))
                ? muted ? MixVariations.matchMix(result, 10 ** (gain / 20)) : MixVariations.matchUnit(result, swap.unit, 10 ** (gain / 20))
                : undefined
            const heard = matched ?? result
            const clip = hear ? clips.push(AudioClip.encode(heard.mix, heard.sampleRate)) - 1 : undefined
            if (requested.length > 0 && supportsImages() && isDefined(matched) && isDefined(gain)) {
                for (const view of requested) {
                    const image = await Promises.tryCatch(view.render({
                        render: matched, notes: [], compact: false, title: `${label} (${muted ? "mix " : ""}${gain.toFixed(1)} dB)`,
                        ...(view.multiChannel === true ? {channels: overlaid, band} : {})
                    }))
                    if (image.status === "resolved") {
                        indices.push(images.length)
                        images.push(image.value)
                    } else {
                        notes.push(`View '${view.key}' of '${label}' failed: ${ListenTool.describeError(image.error)}`)
                    }
                }
            }
            const deviceErrors = result.warnings.filter(warning => warning.toLowerCase().startsWith(`${unitLower}:`))
            const density = pickKeys(analysis.density, ["overall", "flags", "note"])
            const densityDelta = label === MixVariations.CurrentLabel ? undefined : MixDensity.delta(currentAnalysis?.density, analysis.density)
            summaries.push({
                label, ...(muted ? {muted: true, mixGainToMatchDb: gain} : {gainToMatchDb: gain}), renderSeconds: Math.round(elapsed * 100) / 100,
                ...(label !== MixVariations.CurrentLabel && isDefined(currentSeconds) && currentSeconds > 0
                    ? {renderVsCurrent: Math.round(elapsed / currentSeconds * 100) / 100} : {}),
                mix: pickKeys(analysis.mix, ["lufs", "truePeakDbtp", "crestDb", "lra", "lufsPerBar", "rmsPerBar", "lowRmsPerBar", "spectrumRegionsDb"]) ?? null,
                unit: isDefined(unitStem) ? unitStem : null,
                ...(isDefined(sound) ? {sound} : {}),
                masking,
                ...(isDefined(density) ? {density} : {}),
                ...(isDefined(densityDelta) ? {densityDelta} : {}),
                ...(isDefined(analysis.relations) ? {relations: analysis.relations} : {}),
                ...(isDefined(analysis.loudnessDiagnosis) ? {loudnessDiagnosis: analysis.loudnessDiagnosis} : {}),
                ...(dynamics.length > 0 ? {dynamics} : {}),
                ...(deviceErrors.length > 0 ? {deviceErrors} : {}),
                ...(setup.length > 0 ? {warnings: [...setup]} : {}),
                ...(indices.length > 0 ? {images: indices} : {}),
                ...(isDefined(clip) ? {audio: clip, ...(isDefined(matched) ? {} : {audioMatched: false})} : {})
            })
        }
        if (clips.length > 0) {notes.push(`audio: one clip per variation, matched like the views (audioMatched false = as rendered). ${AudioClip.Hearing}`)}
        const payload: JsonObject = {
            range: {bars: {from: bars.from, to: bars.to}, seconds: Math.round(seconds * 100) / 100},
            swap: {unit: swap.unit, note: `'${MixVariations.CurrentLabel}' is the project as it is; gainToMatchDb is the gain on '${swap.unit}' that brings its own stem to its loudness in '${MixVariations.CurrentLabel}' (mix numbers are as rendered, views draw the unit matched inside the mix); 'sound' holds its descriptors when 'fields' asks for descriptors; renderSeconds is the offline render's wall time (renderVsCurrent above 1 = the swapped device costs more CPU)`
                    + (swap.variations.some(({kind}) => kind === "mute") ? `; a muted variation is the mix without '${swap.unit}', its mixGainToMatchDb brings that mix to the loudness of '${MixVariations.CurrentLabel}' (views drawn matched), densityDelta is its change in density` : "")},
            variations: summaries,
            ...(notes.length > 0 ? {notes} : {})
        }
        return AgentToolResult.withAudio(AgentToolResult.withImages(
            AgentToolResult.json(ListenFields.withLegends(ListenFields.applyVariations(payload, fields))), images), clips)
    }
    const listenProject = async (listened: ProjectListen, focus: Optional<ListenFocus>, viewKeys: ReadonlyArray<string>,
                                 detail: ListenDetail, hear: boolean, signal?: AbortSignal): Promise<AgentToolResult> => {
        signal?.throwIfAborted()
        const {bars: requestedBars, stems: listedStems, viewOf, relate, band, reference, swap, fields} = listened
        const viewStems = [...viewOf.filter(label => label.toLowerCase() !== ListenTool.MixTarget), ...ListenTool.relateStems(relate)]
            .filter((label, index, array) => array.indexOf(label) === index)
        if (isDefined(swap)) {return listenSwap(swap, listened, viewStems, viewKeys, hear, signal)}
        const stems: Optional<StemRequest> = viewStems.length === 0 ? listedStems
            : Array.isArray(listedStems) ? [...listedStems, ...viewStems.filter(label => !listedStems.includes(label))]
                : listedStems === "none" ? viewStems : listedStems
        const source = project()
        const planned = tryCatch(() => resolveSpan(source, requestedBars))
        if (planned.status === "failure") {return AgentToolResult.failure(ListenTool.describeError(planned.error))}
        const {bars, musicalFrames} = planned.value
        const count = ListenTool.barCount(bars)
        if (count > ListenTool.MaxBars) {
            return AgentToolResult.failure(`Requested ${count} bars (${bars.from}-${bars.to}); listen renders at most ${ListenTool.MaxBars} bars per call. Pass a smaller 'bars' range.`)
        }
        const seconds = musicalFrames / AgentRenderer.DefaultSampleRate
        if (seconds > ListenTool.MaxSeconds) {
            return AgentToolResult.failure(`Bars ${bars.from}-${bars.to} last ${Math.round(seconds)} s; listen is capped at ${ListenTool.MaxSeconds} s per call. Pass fewer bars.`)
        }
        const stemTotal = stems === "all" || !isDefined(stems) ? stemCount(source) : stems === "none" ? 0 : stems.length
        const withinBudget = stemTotal * seconds <= ListenTool.StemBudgetSeconds
        if (isDefined(stems) && stems !== "none" && !withinBudget) {
            return AgentToolResult.failure(`${stemTotal} stems x ${Math.round(seconds)} s exceeds the stem budget of ${ListenTool.StemBudgetSeconds} stem-seconds. Pass fewer bars or fewer stem labels.`)
        }
        const effectiveStems: StemRequest = stems ?? (withinBudget ? "all" : viewStems.length > 0 ? viewStems : "none")
        const budgetNote = !isDefined(stems) && !withinBudget
            ? [`Stems skipped: ${stemTotal} stems x ${Math.round(seconds)} s exceeds ${ListenTool.StemBudgetSeconds} stem-seconds; pass fewer bars or a list of stem labels.`] : []
        const rendered = await Promises.tryCatch(render(source, {bars, stems: effectiveStems}, signal))
        if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${ListenTool.describeError(rendered.error)}`)}
        const result = rendered.value
        const noteChannel = viewStems.at(0) ?? (Array.isArray(listedStems) ? listedStems.at(0) : undefined) ?? ListenTool.MixTarget
        const noteSource = focus?.kind === "note" ? ListenTool.viewTarget(result, noteChannel) : undefined
        const focusNotes = isDefined(noteSource) ? SoundDescriptors.detectNotes(noteSource.mix, noteSource.sampleRate, noteSource.stepSeconds) : []
        const zoom = isDefined(focus) ? ListenFocus.window(focus, focusNotes, AgentRender.frameCount(result), result.sampleRate) : undefined
        if (isDefined(zoom) && zoom.isFailure()) {return AgentToolResult.failure(zoom.failureReason())}
        const window = zoom?.result()
        const describedSeconds = (isDefined(window) ? (window.endFrame - window.startFrame) / result.sampleRate : seconds)
            * Math.max(1, result.stems.length)
        const wantsDescriptors = isDefined(window) || Array.isArray(stems)
        const describe = wantsDescriptors && describedSeconds <= ListenTool.DescribeBudgetSeconds
        const describeNote = wantsDescriptors && !describe
            ? [`Sound descriptors skipped: ${Math.round(describedSeconds)} stem-seconds exceed ${ListenTool.DescribeBudgetSeconds}; list fewer stems or bars, or focus on a shorter window.`] : []
        const analysed = tryCatch(() => analyze(result, window, describe, {detail, perNoteChannel: noteChannel, relate}))
        const notes: Array<string> = [...budgetNote, ...describeNote]
        const compared = isDefined(reference) ? await compareReference(result, reference) : undefined
        if (isDefined(compared) && compared.isFailure()) {notes.push(compared.failureReason())}
        const density = analysed.status === "success" ? analysed.value.density : undefined
        const partial: JsonObject = Array.isArray(effectiveStems) && AgentJson.isJsonObject(density) && !isDefined(density.note)
            ? {density: {...density, note: "over the rendered stems only; omit 'stems' for all"}} : {}
        const analysis: JsonValue = analysed.status === "success"
            ? {...analysed.value, ...partial, ...(isDefined(compared) && compared.isSuccess() ? {reference: compared.result()} : {})}
            : {error: ListenTool.describeError(analysed.error)}
        const images: Array<string> = []
        const renderedViews: Array<string> = []
        const requested = viewsOf(viewKeys)
        if (requested.length > 0 && !supportsImages()) {
            notes.push("The current model does not accept images; views were skipped.")
        } else if (requested.length > 0) {
            const zoomed = isDefined(window) ? AgentRender.crop(result, window) : result
            const single = requested.filter(view => view.multiChannel !== true)
            const needsNotes = single.some(view => view.usesNotes === true)
            const channelList = `channels: mix, ${zoomed.stems.map(stem => stem.label).join(", ")}`
            for (const view of requested.filter(entry => entry.multiChannel === true)) {
                const channels = ListenTool.overlayChannels(viewOf, relate)
                const missing = channels.filter(label => !isDefined(ListenTool.viewTarget(zoomed, label)))
                if (missing.length > 0) {notes.push(`${view.key}: ${missing.map(label => `'${label}'`).join(", ")} not rendered; ${channelList}`)}
                const image = await Promises.tryCatch(view.render({render: zoomed, notes: [], compact: false, title: undefined, channels, band}))
                if (image.status === "resolved") {
                    images.push(image.value)
                    renderedViews.push(`${view.key}:${channels.join("+")}`)
                } else {
                    notes.push(`View '${view.key}' failed: ${ListenTool.describeError(image.error)}`)
                }
            }
            const targets: ReadonlyArray<Optional<string>> = single.length === 0 ? [] : viewOf.length > 0 ? viewOf : [undefined]
            for (const label of targets) {
                const target = ListenTool.viewTarget(zoomed, label)
                if (!isDefined(target)) {
                    notes.push(`viewOf '${label}' is not a rendered channel; ${channelList}`)
                    continue
                }
                const targetNotes = needsNotes ? SoundDescriptors.detectNotes(target.mix, target.sampleRate, target.stepSeconds) : []
                for (const view of single) {
                    const image = await Promises.tryCatch(view.render({render: target, notes: targetNotes, compact: false, title: label}))
                    if (image.status === "resolved") {
                        images.push(image.value)
                        renderedViews.push(isDefined(label) ? `${view.key}:${label}` : view.key)
                    } else {
                        notes.push(`View '${view.key}' failed: ${ListenTool.describeError(image.error)}`)
                    }
                }
            }
        }
        const payload: JsonObject = {
            ...ListenTool.facts(result),
            ...(isDefined(window) && isDefined(focus) ? {focus: {
                ...ListenFocus.describe(focus, window, result.sampleRate), ...(focus.kind === "note" ? {notesOf: noteChannel} : {})
            }} : {}),
            analysis, views: renderedViews, ...(notes.length > 0 ? {notes} : {})
        }
        return AgentToolResult.withImages(AgentToolResult.json(ListenFields.withLegends(ListenFields.apply(payload, fields))), images)
    }
    const listen = ({source, focus, views: viewKeys, detail, hear}: ListenArguments, signal?: AbortSignal): Promise<AgentToolResult> => {
        if (source.kind === "sound") {
            if (!isDefined(sandbox)) {return Promise.resolve(AgentToolResult.failure("Listening to a 'sound' is not available here"))}
            return SoundSource.listen({...sandbox, signal}, source.request, {views: viewsOf(viewKeys), focus, supportsImages: supportsImages(), detail, audio: hear})
        }
        const next = queue.then(() => listenProject(source, focus, viewKeys, detail, hear, signal))
        queue = next.catch(() => undefined)
        return next
    }
    return {
        name: ListenTool.Name,
        description: ListenTool.Description,
        inputSchema: ListenTool.inputSchema(views),
        requiresFor: {hear: ["audio"]},
        concurrent: ListenTool.usesSound,
        execute: (args: JsonObject, signal?: AbortSignal): Promise<AgentToolResult> => ListenTool.parseArguments(args, views.map(({key}) => key)).match({
            err: (message: string) => Promise.resolve(AgentToolResult.failure(message)),
            ok: (parsed: ListenArguments) => listen(parsed, signal)
        })
    }
}
