import {Attempt, Attempts, int, isDefined, Nullable, Optional} from "@opendaw/lib-std"
import type {JsonObject, JsonValue} from "@/agent/AgentTool"
import type {ListenDetail} from "@/agent/analysis/ListenAnalysis"
import {AuditionRequest, AuditionSpec} from "@/agent/audition/AuditionSpec"
import {AgentRender, StemRequest} from "./AgentRender"
import {BarRange} from "./RenderTimeline"
import {ListenView, ListenViews} from "./ListenViews"
import {ListenFocus} from "./ListenFocus"
import {DeviceLoad} from "./DeviceLoad"
import {ListenField, ListenFields} from "./ListenFields"
import {AudioClip} from "./AudioClip"
import {Band, ChannelPair, ChannelRelation, RelateRequest} from "@/agent/analysis/ChannelRelation"
import {MixSwap, MixVariations} from "@/agent/audition/MixVariations"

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
    export const MaxBars = 64
    export const MaxSeconds = 240
    export const HearSeconds = AudioClip.MaxSecondsPerCall
    export const HearSchema: JsonObject = {
        type: "boolean",
        description: `Includes loudness-matched clips up to ${HearSeconds} s total. Default false. ${AudioClip.Hearing}`
    }
    export const StemBudgetSeconds = 480
    export const DescribeBudgetSeconds = 240
    export const MaxSoundImages = 8
    export const MaxViewTargets = 4
    export const MixTarget = "mix"
    export const SwapBudgetSeconds = 240
    const ProjectOnlyKeys: ReadonlyArray<string> = ["relate", "band", "reference", "swap"]
    export const StemSource = "Each stem is one unit's own channel-strip output (after its effects, volume, pan and the live mute/solo)"
        + " from the same render as the mix, so it is already isolated; a group or aux stem contains what is routed into it."
    const SoundOnlyKeys: ReadonlyArray<string> = ["effects", "notes", "pattern", "root", "bpm", "soundBars"]

    export const inputSchema = (audition: boolean, views: ReadonlyArray<ListenView>): JsonObject => ({
        type: "object",
        additionalProperties: false,
        ...(audition ? {description: "Isolated sounds take sound and/or variations. Project options including bars and fields require swap."} : {}),
        properties: {
            bars: {
                type: "object",
                additionalProperties: false,
                description: "Project only. 1-based inclusive bar range; omit for the whole arrangement.",
                properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                required: ["from", "to"]
            },
            stems: {
                description: `Project only. 'none', 'all' or unit labels (as inspect lists them). Default: all while units x seconds fit ${StemBudgetSeconds} stem-seconds, else none.`,
                anyOf: [
                    {type: "string", enum: ["none", "all"]},
                    {type: "array", items: {type: "string"}, minItems: 1, maxItems: 32}
                ]
            },
            ...(audition ? {...AuditionSpec.ListenProperties, swap: MixVariations.Schema, hear: HearSchema} : {}),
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
            ...(audition ? {} : {reference: {type: "string", description: "Imported sample:<uuid> for comparison."}}),
            fields: audition ? ListenFields.SwapSchema : ListenFields.Schema,
            focus: audition ? {...ListenFocus.Schema, description: "Isolated sounds only. Zoom into seconds {from, to} or a 1-based {note}."} : ListenFocus.Schema,
            detail: {
                type: "string",
                enum: ["summary", "full"],
                description: audition
                    ? "Isolated sounds only. With hear=true, full includes sound descriptors omitted from the default summary."
                    : "Default summary. Full includes per-bar and per-note data."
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
                description: "Optional plots returned as images.",
                items: {type: "string", enum: views.map(({key}) => key)},
                maxItems: views.length
            }
        }
    })

    const isObject = (value: Optional<JsonValue>): value is JsonObject =>
        isDefined(value) && typeof value === "object" && !Array.isArray(value)

    const isArray = (value: Optional<JsonValue>): value is ReadonlyArray<JsonValue> => Array.isArray(value)

    export const usesSound = (args: JsonObject): boolean => isDefined(args.sound) || isDefined(args.variations)

    export const parseArguments = (args: JsonObject, viewKeys: ReadonlyArray<string> = ListenViews.keys()): Attempt<ListenArguments, string> => {
        const {stems: stemsValue, views: viewsValue, focus: focusValue} = args
        const sound = usesSound(args)
        let views: ReadonlyArray<string> = []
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
            if (isDefined(args.fields)) {return Attempts.err("'fields' requires 'swap' in audition. Isolated sounds take 'detail' (summary or full).")}
            const projectOnly = ProjectOnlyKeys.find(key => isDefined(args[key]))
            if (isDefined(projectOnly)) {return Attempts.err(`'${projectOnly}' is for the project and cannot combine with 'sound' or top-level 'variations'`)}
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
        if (soundOnly === "notes" && isDefined(args.swap)) {return Attempts.err("Project notes belong in 'swap.variations[].notes', in 16th steps from the range start.")}
        if (isDefined(soundOnly)) {return Attempts.err(`'${soundOnly}' needs 'sound' or top-level 'variations'`)}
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
            if (isDefined(focusValue)) {return Attempts.err("'focus' applies to isolated sounds in audition. The project swap covers 'bars'.")}
            if (isDefined(detailValue)) {return Attempts.err("'detail' applies to isolated sounds in audition. A project swap takes 'fields'.")}
            if (isDefined(reference)) {return Attempts.err("'swap' and 'reference' do not combine; compare with the reference in a call of its own")}
            const images = (swapped.variations.length + 1) * views.length
            if (images > MaxSoundImages) {return Attempts.err(`${swapped.variations.length + 1} renders x ${views.length} views exceed ${MaxSoundImages} images`)}
        }
        const fields = ListenFields.parse(args.fields, isDefined(swapped))
        if (fields.isFailure()) {return Attempts.err(fields.failureReason())}
        return parseProject(args).map(({bars, stems}): ListenArguments => ({
            source: {
                kind: "project", bars, stems, viewOf, relate: relate.result(), band: band.result(), swap: swapped, fields: fields.result(),
                reference: typeof reference === "string" ? reference.trim().replace(/^sample:/, "") : undefined
            },
            focus: focus.result(), views, detail, hear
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
