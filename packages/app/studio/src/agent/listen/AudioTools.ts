import {Attempt, Attempts, int, isDefined, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {AgentTool, JsonObject, ToolProgress} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {Project} from "@opendaw/studio-core"
import {SoundDescriptors} from "@/agent/analysis/SoundDescriptors"
import {MixSummary} from "@/agent/analysis/MixSummary"
import type {AnalyzeOptions, ListenDetail} from "@/agent/analysis/ListenAnalysis"
import {SoundSource, SoundSourceDeps} from "@/agent/audition/SoundSource"
import {AgentRender, AgentRenderRequest, FrameWindow, StemRequest} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"
import {ListenView, ListenViews} from "./ListenViews"
import {ListenFocus} from "./ListenFocus"
import {ListenFields} from "./ListenFields"
import {ReferenceAudio, ReferenceCompare} from "@/agent/analysis/ReferenceCompare"
import type {SoundSpec} from "@/agent/audition/AuditionSpec"
import type {MixPhrase} from "@/agent/audition/MixVariations"
import {ListenTool, ListenArguments, ProjectListen} from "./ListenTool"
import {MixAudition} from "./MixAudition"

export namespace AudioTools {
    export type Dependencies = {
        readonly project: Provider<Project>
        readonly analyze: (render: AgentRender, window: Optional<FrameWindow>, describe: boolean, options: AnalyzeOptions) => JsonObject
        readonly supportsImages: Provider<boolean>
        readonly sandbox?: SoundSourceDeps
        readonly render?: (project: Project, request: AgentRenderRequest, signal?: AbortSignal) => Promise<AgentRender>
        readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
        readonly views?: ReadonlyArray<ListenView>
        readonly stemCount?: (project: Project) => int
        readonly loadReference?: (uuid: string) => Promise<ReferenceAudio>
        readonly buildVariation?: (source: Project, unit: string, sound: SoundSpec, warnings: Array<string>, phrase?: MixPhrase) => Promise<Project>
        readonly buildMuted?: (source: Project, unit: string) => Project
    }

    export const prepare = (deps: Dependencies) => {
        const {project, analyze, supportsImages, sandbox} = deps
        const render = deps.render ?? AgentRenderer.render
        const resolveSpan = deps.resolveSpan ?? ((source: Project, bars: Optional<BarRange>) =>
            AgentRenderer.resolveSpan(source, {bars}, AgentRenderer.DefaultSampleRate))
        const views = deps.views ?? ListenViews.all()
        const viewsOf = (keys: ReadonlyArray<string>): ReadonlyArray<ListenView> =>
            keys.flatMap(key => views.filter(view => view.key === key))
        const stemCount = deps.stemCount ?? ((source: Project) => AgentRenderer.stemLabels(source).length)
        return {project, analyze, supportsImages, sandbox, render, resolveSpan, views, viewsOf, stemCount}
    }
    export type Prepared = ReturnType<typeof prepare>
    export const create = (deps: Dependencies, name: "analyze" | "audition" = "analyze"): AgentTool => {
        const prepared = prepare(deps)
        const {project, analyze, supportsImages, sandbox, render, resolveSpan, views, viewsOf, stemCount} = prepared
        const listenSwap = MixAudition.create(prepared, deps)
        const compareReference = async (render: AgentRender, uuid: string): Promise<Attempt<JsonObject, string>> => {
            if (!isDefined(deps.loadReference)) {return Attempts.err("'reference' is not available here")}
            const loaded = await Promises.tryCatch(deps.loadReference(uuid))
            if (loaded.status === "rejected") {return Attempts.err(`Reference sample:${uuid} could not be loaded: ${ListenTool.describeError(loaded.error)}`)}
            const musicalEnd = AgentRender.frameCount(render) - Math.round(render.tailSeconds * render.sampleRate)
            const mix = render.mix.map(channel => channel.subarray(0, Math.max(1, musicalEnd)))
            const compared = tryCatch(() => ReferenceCompare.compare(mix, render.sampleRate, loaded.value))
            return compared.status === "success" ? Attempts.ok(compared.value) : Attempts.err(`Reference comparison failed: ${ListenTool.describeError(compared.error)}`)
        }
        const listenProject = async (listened: ProjectListen, focus: Optional<ListenFocus>, viewKeys: ReadonlyArray<string>,
                                     detail: ListenDetail, hear: boolean, signal?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> => {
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
                return AgentToolResult.failure(`Requested ${count} bars (${bars.from}-${bars.to}); analyze renders at most ${ListenTool.MaxBars} bars per call.`)
            }
            const seconds = musicalFrames / AgentRenderer.DefaultSampleRate
            if (seconds > ListenTool.MaxSeconds) {
                return AgentToolResult.failure(`Bars ${bars.from}-${bars.to} last ${Math.round(seconds)} s; analyze is capped at ${ListenTool.MaxSeconds} s per call.`)
            }
            const stemTotal = stems === "all" || !isDefined(stems) ? stemCount(source) : stems === "none" ? 0 : stems.length
            const withinBudget = stemTotal * seconds <= ListenTool.StemBudgetSeconds
            if (isDefined(stems) && stems !== "none" && !withinBudget) {
                return AgentToolResult.failure(`${stemTotal} stems x ${Math.round(seconds)} s exceeds the stem budget of ${ListenTool.StemBudgetSeconds} stem-seconds.`)
            }
            const mixOnly = isDefined(fields) && fields.every(field => ["loudness", "spectrum", "stereo", "reference"].includes(field))
            const effectiveStems: StemRequest = stems ?? (mixOnly && viewStems.length === 0 && viewKeys.length === 0 ? "none" : (withinBudget ? "all" : viewStems.length > 0 ? viewStems : "none"))
            const budgetNote = !mixOnly && !isDefined(stems) && !withinBudget
                ? [`Stems skipped: ${stemTotal} stems x ${Math.round(seconds)} s exceeds ${ListenTool.StemBudgetSeconds} stem-seconds.`] : []
            const dynamics = !isDefined(fields) || fields.includes("dynamics") || fields.includes("diagnosis")
            progress?.("render")
            const rendered = await Promises.tryCatch(render(source, {bars, stems: effectiveStems, dynamics}, signal))
            if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${ListenTool.describeError(rendered.error)}`)}
            signal?.throwIfAborted()
            progress?.("rendered")
            const result = rendered.value
            const noteChannel = viewStems.at(0) ?? (Array.isArray(listedStems) ? listedStems.at(0) : undefined) ?? ListenTool.MixTarget
            const noteSource = focus?.kind === "note" ? ListenTool.viewTarget(result, noteChannel) : undefined
            const focusNotes = isDefined(noteSource) ? SoundDescriptors.detectNotes(noteSource.mix, noteSource.sampleRate, noteSource.stepSeconds) : []
            const zoom = isDefined(focus) ? ListenFocus.window(focus, focusNotes, AgentRender.frameCount(result), result.sampleRate) : undefined
            if (isDefined(zoom) && zoom.isFailure()) {return AgentToolResult.failure(zoom.failureReason())}
            const window = zoom?.result()
            const describedSeconds = (isDefined(window) ? (window.endFrame - window.startFrame) / result.sampleRate : seconds)
                * Math.max(1, result.stems.length)
            const wantsDescriptors = fields?.includes("descriptors") ?? (isDefined(window) || Array.isArray(stems))
            const describe = wantsDescriptors && describedSeconds <= ListenTool.DescribeBudgetSeconds
            const describeNote = wantsDescriptors && !describe
                ? [`Sound descriptors skipped: ${Math.round(describedSeconds)} stem-seconds exceed ${ListenTool.DescribeBudgetSeconds}.`] : []
            const analysed = tryCatch(() => analyze(result, window, describe, {detail, perNoteChannel: noteChannel, relate}))
            if (analysed.status === "failure") {return AgentToolResult.failure("Analysis failed: " + ListenTool.describeError(analysed.error))}
            const notes: Array<string> = [...budgetNote, ...describeNote]
            const compared = isDefined(reference) ? await compareReference(result, reference) : undefined
            signal?.throwIfAborted()
            if (isDefined(compared) && compared.isFailure()) {notes.push(compared.failureReason())}
            const density = analysed.value.density
            const partial: JsonObject = Array.isArray(effectiveStems) && AgentJson.isJsonObject(density) && !isDefined(density.note)
                ? {density: {...density, note: "over the rendered stems only"}} : {}
            const analysis = {...analysed.value, ...partial, ...(isDefined(compared) && compared.isSuccess() ? {reference: compared.result()} : {})}
            const images: Array<string> = []
            const renderedViews: Array<string> = []
            const requested = viewsOf(viewKeys)
            if (requested.length > 0 && !supportsImages()) {
                notes.push("Views skipped because image output is unavailable.")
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
                mixSummary: MixSummary.of(result, analysis),
                ...(isDefined(window) && isDefined(focus) ? {focus: {
                    ...ListenFocus.describe(focus, window, result.sampleRate), ...(focus.kind === "note" ? {notesOf: noteChannel} : {})
                }} : {}),
                analysis, views: renderedViews, ...(notes.length > 0 ? {notes} : {})
            }
            const compact = detail === "summary" && !isDefined(stems) && !isDefined(window)
            const selected = fields ?? (compact ? ListenFields.Summary : undefined)
            const answer = ListenFields.withLegends(ListenFields.apply(payload, selected))
            return AgentToolResult.withImages(AgentToolResult.json(answer), images)
        }
        const listen = ({source, focus, views: viewKeys, detail, hear}: ListenArguments, signal?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> => {
            if (source.kind === "sound") {
                if (!isDefined(sandbox)) {return Promise.resolve(AgentToolResult.failure("Listening to a 'sound' is not available here"))}
                return SoundSource.listen({...sandbox, signal}, source.request, {views: viewsOf(viewKeys), focus, supportsImages: supportsImages(), detail, audio: hear})
            }
            return listenProject(source, focus, viewKeys, detail, hear, signal, progress)
        }
        const audition = name === "audition"
        const inputSchema = ListenTool.inputSchema(audition, views)
        return {
            name, inputSchema,
            description: audition
                ? "Compares isolated sounds or previews instrument, note and mute changes in project copies. Returns measurements, optional plots and optional loudness-matched clips. No edits."
                : "Check a passage or the full mix. Compare per-bar levels and density across sections. "
                    + "Include stems to locate spectral overlap and use relate for channel pairs. "
                    + "Check mixSummary for dynamics, stereo balance and suggested followUp when available. Optional plots. "
                    + "Reference requires an imported sample UUID (sample:<uuid>). "
                    + `Bars are 1-based and inclusive, up to ${ListenTool.MaxBars} bars and ${ListenTool.MaxSeconds} s. No audio or edits.`,
            resource: args => ListenTool.usesSound(args) ? "sandbox" : "project",
            execute: async (args, signal, _committed, progress): Promise<AgentToolResult> => {
                if (audition && !isDefined(args.sound) && !isDefined(args.variations) && !isDefined(args.swap)) {
                    return AgentToolResult.failure("Audition requires 'sound', top-level 'variations' or 'swap'.")
                }
                const properties = inputSchema.properties
                const unknown = Object.keys(args).find(key => !AgentJson.isJsonObject(properties) || !Object.hasOwn(properties, key))
                if (isDefined(unknown)) {return AgentToolResult.failure(`Unknown ${name} option '${unknown}'`)}
                return ListenTool.parseArguments(args, views.map(({key}) => key)).match({
                    err: message => Promise.resolve(AgentToolResult.failure(message)),
                    ok: parsed => listen(parsed, signal, progress)
                })
            }
        }
    }
}
