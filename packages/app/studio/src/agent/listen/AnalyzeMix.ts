import {Attempt, Attempts, isDefined, Optional, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentJson, AgentTool, AgentToolResult, JsonObject, ToolProgress} from "@/agent/AgentTool"
import {SoundDescriptors} from "@/agent/analysis/SoundDescriptors"
import {MixSummary} from "@/agent/analysis/MixSummary"
import type {ListenDetail} from "@/agent/analysis/ListenAnalysis"
import {ReferenceCompare} from "@/agent/analysis/ReferenceCompare"
import {AgentRender, StemRequest} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {ListenFocus} from "./ListenFocus"
import {ListenFields} from "./ListenFields"
import {ListenRequest, ProjectListen} from "./ListenRequest"
import {RenderContext} from "./RenderContext"

export namespace AnalyzeMix {
    export const create = (deps: RenderContext.Dependencies): AgentTool => {
        const {project, analyze, supportsImages, render, resolveSpan, views, viewsOf, stemCount} = RenderContext.prepare(deps)
        const {bars, stems, relate, band, viewOf, views: plots} = ListenRequest.properties(views)
        const properties: JsonObject = {
            bars, stems, relate, band,
            reference: {type: "string", description: "Imported sample:<uuid> for comparison."},
            fields: ListenFields.Schema, focus: ListenFocus.Schema,
            detail: {type: "string", enum: ["summary", "full"], description: "Default summary. Full includes per-bar and per-note data."},
            viewOf, views: plots
        }
        const compareReference = async (render: AgentRender, uuid: string): Promise<Attempt<JsonObject, string>> => {
            if (!isDefined(deps.loadReference)) {return Attempts.err("'reference' is not available here")}
            const loaded = await Promises.tryCatch(deps.loadReference(uuid))
            if (loaded.status === "rejected") {return Attempts.err(`Reference sample:${uuid} could not be loaded: ${AgentJson.errorMessage(loaded.error)}`)}
            const musicalEnd = AgentRender.frameCount(render) - Math.round(render.tailSeconds * render.sampleRate)
            const mix = render.mix.map(channel => channel.subarray(0, Math.max(1, musicalEnd)))
            const compared = tryCatch(() => ReferenceCompare.compare(mix, render.sampleRate, loaded.value))
            return compared.status === "success" ? Attempts.ok(compared.value) : Attempts.err(`Reference comparison failed: ${AgentJson.errorMessage(compared.error)}`)
        }
        const listenProject = async (listened: ProjectListen, focus: Optional<ListenFocus>, viewKeys: ReadonlyArray<string>,
                                     detail: ListenDetail, signal?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> => {
            signal?.throwIfAborted()
            const {bars: requestedBars, stems: listedStems, viewOf, relate, band, reference, fields} = listened
            const viewStems = ListenRequest.viewStems(viewOf, relate)
            const stems: Optional<StemRequest> = viewStems.length === 0 ? listedStems
                : Array.isArray(listedStems) ? [...listedStems, ...viewStems.filter(label => !listedStems.includes(label))]
                    : listedStems === "none" ? viewStems : listedStems
            const source = project()
            const planned = tryCatch(() => resolveSpan(source, requestedBars))
            if (planned.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(planned.error))}
            const {bars, musicalFrames} = planned.value
            const count = ListenRequest.barCount(bars)
            if (count > ListenRequest.MaxBars) {
                return AgentToolResult.failure(`Requested ${count} bars (${bars.from}-${bars.to}). analyze_mix renders at most ${ListenRequest.MaxBars} bars per call.`)
            }
            const seconds = musicalFrames / AgentRenderer.DefaultSampleRate
            if (seconds > ListenRequest.MaxSeconds) {
                return AgentToolResult.failure(`Bars ${bars.from}-${bars.to} last ${Math.round(seconds)} s. Shorten the range to ${ListenRequest.MaxSeconds} s or less.`)
            }
            const stemTotal = stems === "all" || !isDefined(stems) ? stemCount(source) : stems === "none" ? 0 : stems.length
            const withinBudget = stemTotal * seconds <= ListenRequest.StemBudgetSeconds
            if (isDefined(stems) && stems !== "none" && !withinBudget) {
                return AgentToolResult.failure(`${stemTotal} stems x ${Math.round(seconds)} s exceeds the stem budget of ${ListenRequest.StemBudgetSeconds} stem-seconds.`)
            }
            const mixOnly = isDefined(fields) && fields.every(field => ["loudness", "spectrum", "stereo", "reference"].includes(field))
            const effectiveStems: StemRequest = stems ?? (mixOnly && viewStems.length === 0 && viewKeys.length === 0 ? "none" : (withinBudget ? "all" : viewStems.length > 0 ? viewStems : "none"))
            const budgetNote = !mixOnly && !isDefined(stems) && !withinBudget
                ? [`Stems skipped: ${stemTotal} stems x ${Math.round(seconds)} s exceeds ${ListenRequest.StemBudgetSeconds} stem-seconds.`] : []
            const dynamics = !isDefined(fields) || fields.includes("dynamics") || fields.includes("diagnosis")
            progress?.("render")
            const rendered = await Promises.tryCatch(render(source, {bars, stems: effectiveStems, dynamics}, signal))
            if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${AgentJson.errorMessage(rendered.error)}`)}
            signal?.throwIfAborted()
            progress?.("rendered")
            const result = rendered.value
            const noteChannel = viewStems.at(0) ?? (Array.isArray(listedStems) ? listedStems.at(0) : undefined) ?? ListenRequest.MixTarget
            const noteSource = focus?.kind === "note" ? ListenRequest.viewTarget(result, noteChannel) : undefined
            const focusNotes = isDefined(noteSource) ? SoundDescriptors.detectNotes(noteSource.mix, noteSource.sampleRate, noteSource.stepSeconds) : []
            const zoom = isDefined(focus) ? ListenFocus.window(focus, focusNotes, AgentRender.frameCount(result), result.sampleRate) : undefined
            if (isDefined(zoom) && zoom.isFailure()) {return AgentToolResult.failure(zoom.failureReason())}
            const window = zoom?.result()
            const describedSeconds = (isDefined(window) ? (window.endFrame - window.startFrame) / result.sampleRate : seconds)
                * Math.max(1, result.stems.length)
            const wantsDescriptors = fields?.includes("descriptors") ?? (isDefined(window) || Array.isArray(stems))
            const describe = wantsDescriptors && describedSeconds <= ListenRequest.DescribeBudgetSeconds
            const describeNote = wantsDescriptors && !describe
                ? [`Sound descriptors skipped: ${Math.round(describedSeconds)} stem-seconds exceed ${ListenRequest.DescribeBudgetSeconds}.`] : []
            const analysed = tryCatch(() => analyze(result, window, describe, {detail, perNoteChannel: noteChannel, relate}))
            if (analysed.status === "failure") {return AgentToolResult.failure("Analysis failed: " + AgentJson.errorMessage(analysed.error))}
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
                    const channels = ListenRequest.overlayChannels(viewOf, relate)
                    const missing = channels.filter(label => !isDefined(ListenRequest.viewTarget(zoomed, label)))
                    if (missing.length > 0) {notes.push(`${view.key}: ${missing.map(label => `'${label}'`).join(", ")} not rendered; ${channelList}`)}
                    const image = await Promises.tryCatch(view.render({render: zoomed, notes: [], compact: false, title: undefined, channels, band}))
                    if (image.status === "resolved") {
                        images.push(image.value)
                        renderedViews.push(`${view.key}:${channels.join("+")}`)
                    } else {
                        notes.push(`View '${view.key}' failed: ${AgentJson.errorMessage(image.error)}`)
                    }
                }
                const targets: ReadonlyArray<Optional<string>> = single.length === 0 ? [] : viewOf.length > 0 ? viewOf : [undefined]
                for (const label of targets) {
                    const target = ListenRequest.viewTarget(zoomed, label)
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
                            notes.push(`View '${view.key}' failed: ${AgentJson.errorMessage(image.error)}`)
                        }
                    }
                }
            }
            const payload: JsonObject = {
                ...ListenRequest.facts(result),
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
        return {
            name: "analyze_mix", inputSchema: {type: "object", additionalProperties: false, properties},
            description: "Check balance, dynamics, stereo and section contrast. For masking and timing try "
                + '{stems:["Kick","Bass"],relate:[["Kick","Bass"]],band:[30,120]}. Use real labels from inspect_project and choose the band in Hz for the parts. '
                + "Use independent audible stems. Groups include their inputs. Check mixSummary.checkedPairs and masking for missing checks. "
                + 'Use detail:"full" for per-bar values. For tonal comparison import a sample into Studio, find its sample:<uuid> via '
                + 'browse_library({kind:"sample",source:"user"}) and pass it as reference. Paths and URLs are unsupported. '
                + `Bars are 1-based and inclusive, up to ${ListenRequest.MaxBars} bars and ${ListenRequest.MaxSeconds} s. No audio or edits.`,
            resource: "project",
            execute: async (args, signal, _committed, progress) => {
                const unknown = Object.keys(args).find(key => !Object.hasOwn(properties, key))
                if (isDefined(unknown)) {return AgentToolResult.failure(`Unknown analyze_mix option '${unknown}'`)}
                const parsed = ListenRequest.parseArguments(args, views.map(({key}) => key))
                if (parsed.isFailure()) {return AgentToolResult.failure(parsed.failureReason())}
                const {source, focus, views: viewKeys, detail} = parsed.result()
                if (source.kind !== "project") {return AgentToolResult.failure("Expected a project analysis")}
                return listenProject(source, focus, viewKeys, detail, signal, progress)
            }
        }
    }
}
