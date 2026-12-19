import {Arrays, EmptyExec, isAbsent, isDefined, isNull, panic, tryCatch, UUID} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {Project} from "@opendaw/studio-core"
import {AgentJson, AgentTool, AgentToolResult, JsonObject, ToolProgress} from "@/agent/AgentTool"
import {AuditionSandbox} from "@/agent/audition/AuditionSandbox"
import {MixVariations} from "@/agent/audition/MixVariations"
import type {AgentScriptRunner, PreparedCandidate} from "@/agent/script/AgentScriptRunner"
import {ScriptEdits} from "@/script/ScriptEdits"
import {AgentRenderer} from "./AgentRenderer"
import {AudioClip} from "./AudioClip"
import {AudioTools} from "./AudioTools"
import {ComparisonAudio} from "./ComparisonAudio"
import {ComparisonRequest} from "./ComparisonRequest"
import {ListenFields} from "./ListenFields"
import {ListenTool} from "./ListenTool"

type Take = {readonly summary: JsonObject, readonly measured?: ComparisonAudio, readonly prepared?: PreparedCandidate}

export namespace CompareProjectChanges {
    const Description = "Test a different phrase, sound, arrangement or mix against the current version on project copies. "
        + "Compare 1–3 alternatives over the same 1–8 bars (1-based inclusive). "
        + "Keep bar timing unchanged. Set a new project tempo with edit_project before comparing. "
        + "Pass changes:[{label,code}] for scripts or trackId and sounds for instrument replacements. "
        + "Use swap for preview-only mutes or notes in sixteenth steps. Returns original levels, stereo balance, "
        + "gain reduction and losses. Pass an eligible candidate’s id to edit_project as candidateId. "
        + "audio:true adds matched mono clips (90 s total). No live edits."

    const compare = async (deps: AudioTools.Prepared, runner: AgentScriptRunner, source: Project,
                           {bars, audio, proposals, trackId}: ComparisonRequest, signal?: AbortSignal,
                           progress?: ToolProgress): Promise<AgentToolResult> => {
        const origin = source.boxGraph.checksum()
        const checkOrigin = (): void => {
            signal?.throwIfAborted()
            if (source !== deps.project() || !Arrays.equals(origin, source.boxGraph.checksum())) {
                panic("Project changed during comparison. Compare again.")
            }
        }
        const span = deps.resolveSpan(source, bars)
        const seconds = span.totalFrames / AgentRenderer.DefaultSampleRate
        const budget = audio ? ListenTool.HearSeconds : ListenTool.SwapBudgetSeconds
        if ((proposals.length + 1) * seconds > budget) {
            return panic(`Comparison exceeds ${budget} seconds total. Shorten the passage or use fewer alternatives.`)
        }
        const measure = async (copy: Project, prepared?: PreparedCandidate): Promise<Take> => {
            const edits = prepared?.edits
            if (isDefined(edits)) {
                const {boxGraph, editing} = copy
                if (!Arrays.equals(edits.checksum, origin)
                    || !ScriptEdits.apply({boxGraph, editing, loadScriptDevices: EmptyExec}, edits.updates, edits.checksum)) {
                    return panic("The recorded change belongs to a different project state. Compare again.")
                }
                const errors = AuditionSandbox.scriptErrors(copy)
                if (errors.length > 0) {return panic(errors.join("\n"))}
                const changed = deps.resolveSpan(copy, bars)
                if (changed.startPpqn !== span.startPpqn || changed.endPpqn !== span.endPpqn
                    || changed.totalFrames !== span.totalFrames || !Arrays.equals(changed.barStartFrames, span.barStartFrames)) {
                    return panic("The proposal changes bar timing. Set the shared tempo and meter with edit_project first, then compare at that timing.")
                }
            }
            const units = AgentRenderer.stemLabels(copy)
            const touched = UUID.newSet<UUID.Bytes>(uuid => uuid)
            edits?.updates.forEach(update => {
                touched.add(update.type === "new" || update.type === "delete" ? update.uuid : update.address[0], true)
            })
            const stems = units.filter(({unit}) => unit.isInstrument && (UUID.toString(unit.uuid) === trackId
                || unit.input.adapter().mapOr(input => touched.hasKey(input.uuid), false)))
            if (stems.length * seconds > ListenTool.StemBudgetSeconds) {
                return panic("Too many changed instruments for this passage. Compare fewer bars.")
            }
            const rendered = await deps.render(copy, {
                bars, stems: stems.map(entry => entry.label), dynamics: true, tailSeconds: 0
            }, signal)
            signal?.throwIfAborted()
            const measured = ComparisonAudio.measure(rendered, audio)
            const silent = stems.filter(({unit}) => rendered.stems.find(stem =>
                stem.unitUuid === UUID.toString(unit.uuid))?.silent !== false)
            const deviceError = rendered.warnings.find(message => message.startsWith("Master:") || message.startsWith("device ")
                || units.some(({label}) => message.startsWith(label + ":")))
            const blocked = measured.silent ? "The mix is silent"
                : silent.length > 0 ? `Silent or missing instrument: ${silent.map(entry => entry.label).join(", ")}`
                    : deviceError ?? prepared?.previewOnly
            return {
                measured, summary: isDefined(blocked) ? {previewOnly: blocked} : {},
                prepared: isDefined(blocked) ? undefined : prepared
            }
        }
        const renderCopy = async (prepared?: PreparedCandidate): Promise<Take> => {
            checkOrigin()
            const copy = source.copy()
            return measure(copy, prepared).finally(() => copy.terminate())
        }
        const alternative = async (code: string): Promise<Take> => {
            const prepared = await runner.prepareCandidate(code, signal)
            const {result, edits, losses} = prepared
            const summary = {changeSummary: result.changeSummary, losses, notices: result.notices}
            const evaluate = async (): Promise<Take> => {
                if (!result.ok || isNull(edits)) {
                    const diagnostics = result.diagnostics.map(({line, message}) => ({line, message}))
                    return {summary: {...summary, error: result.error?.message ?? "No graph changes", diagnostics}}
                }
                const take = await Promises.tryCatch(renderCopy(prepared))
                if (take.status === "rejected") {return {summary: {...summary, error: AgentJson.errorMessage(take.error)}}}
                return {...take.value, summary: {...summary, ...take.value.summary}}
            }
            return evaluate().finally(() => prepared.release())
        }
        progress?.("render")
        const takes: Array<Take> = [await renderCopy()]
        for (const {code} of proposals) {
            checkOrigin()
            const take = await Promises.tryCatch(alternative(code))
            takes.push(take.status === "resolved" ? take.value : {summary: {error: AgentJson.errorMessage(take.error)}})
        }
        progress?.("rendered")
        checkOrigin()
        const {urls, metadata} = ComparisonAudio.match(takes.map(take => take.measured))
        const labels = [MixVariations.CurrentLabel, ...proposals.map(entry => entry.label)]
        const [current, ...candidates] = takes.map(({summary, measured, prepared}, index): JsonObject => {
            const fields = {label: labels[index], ...summary, ...measured?.summary, ...metadata[index]}
            if (isAbsent(prepared)) {return fields}
            const retained = tryCatch(() => runner.retainCandidate(prepared))
            return retained.status === "success" ? {...fields, ...retained.value}
                : {...fields, previewOnly: AgentJson.errorMessage(retained.error)}
        })
        const response = AgentToolResult.json({
            bars, seconds, current, candidates, ...ListenFields.takes([current, ...candidates]),
            note: "Original stereo mix levels. Each candidate ID expires at expiresAt."
                + (audio ? ` Gain matching affects only clips. ${AudioClip.Hearing}` : "")
        })
        return AgentToolResult.withAudio({...response, ok: candidates.some(entry => isAbsent(entry.error))}, urls)
    }

    export const create = (deps: AudioTools.Dependencies, runner: AgentScriptRunner): AgentTool => {
        const prepared = AudioTools.prepare(deps)
        const audition = AudioTools.create(deps, "audition")
        return {
            name: "compare_project_changes", resource: "project", description: Description, inputSchema: ComparisonRequest.Schema,
            execute: async (args, signal, _committed, progress) => {
                signal?.throwIfAborted()
                const source = deps.project()
                const parsed = tryCatch(() => ComparisonRequest.parse(args, source))
                if (parsed.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(parsed.error))}
                const request = parsed.value
                if (request.proposals.length === 0) {
                    return audition.execute({bars: request.bars, swap: args.swap, hear: request.audio}, signal, undefined, progress)
                }
                const result = await Promises.tryCatch(compare(prepared, runner, source, request, signal, progress))
                signal?.throwIfAborted()
                return result.status === "resolved" ? result.value : AgentToolResult.failure(AgentJson.errorMessage(result.error))
            }
        }
    }
}
