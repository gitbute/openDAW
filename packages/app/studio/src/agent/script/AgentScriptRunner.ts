import {
    Arrays, int, isAbsent, isDefined, isNull, Nullable, Option, Optional, panic, Procedure, Provider, Terminable,
    TimeSpan, tryCatch, UUID
} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {BoxGraph} from "@opendaw/lib-box"
import type {JsonObject, JsonValue, ToolProgress} from "@/agent/AgentTool"
import type {AgentScriptEdits, AgentScriptOutcome, ScriptExecutionContext} from "@opendaw/studio-scripting"
import type {ScriptCompilation} from "@/script/ScriptCompiler"
import type {ScriptDiagnostic} from "@/script/ScriptDiagnostics"
import {ScriptEdits} from "@/script/ScriptEdits"
import {ScriptExcerpt} from "@/script/ScriptExcerpt"
import {ScriptCandidates} from "./ScriptCandidates"

type ScriptCommit = {progress?: ToolProgress, committed?: Procedure<ScriptRunResult>}
export type ScriptRunRequest = ScriptCommit & (
    | {code: string, apply: boolean, editId?: string, candidateId?: never, acceptLosses?: never}
    | {candidateId: string, apply: true, editId: string, acceptLosses?: ReadonlyArray<string>, code?: never}
)

export type PreparedCandidate = {
    readonly result: ScriptRunResult
    readonly edits: Nullable<AgentScriptEdits>
    readonly losses: ReadonlyArray<string>
    readonly previewOnly?: string
    release(): Promise<void>
}

export type CandidateId = {id: string, expiresAt: string}
type Receipt = {payload: string, result: ScriptRunResult}
type Recording = {result: ScriptRunResult, edits?: AgentScriptEdits, watch?: ScriptEdits.Watch}

export type ScriptRunStage = "typecheck" | "runtime" | "apply" | "done"

export type ScriptRunError = { message: string, line: Optional<int>, column?: int, excerpt?: string }

export type ScriptRunDiagnostic = ScriptDiagnostic & { excerpt: Optional<string> }

export type ScriptRunResult = {
    ok: boolean
    stage: ScriptRunStage
    diagnostics: ReadonlyArray<ScriptRunDiagnostic>
    error: Nullable<ScriptRunError>
    logs: ReadonlyArray<string>
    returned: JsonValue
    applied: boolean
    changeSummary: ReadonlyArray<string>
    notices: ReadonlyArray<string>
    plugins: ReadonlyArray<JsonObject>
}

export interface AgentScriptEnvironment extends Terminable {
    compile(code: string, signal?: AbortSignal): Promise<ScriptCompilation>
    execute(js: string, context: ScriptExecutionContext, signal?: AbortSignal, comparison?: boolean): Promise<AgentScriptOutcome>
    target(): Option<ScriptEdits.Target>
    routing?(): string
    context(): ScriptExecutionContext
    discardUnusedSamples(): Promise<void>
    hasTemporarySamples?(): boolean
    dependencies?(graph: BoxGraph, edits: AgentScriptEdits): Promise<ReadonlyArray<string>>
    // waits for the WebCLAP plugins an applied run created and describes them
    settlePlugins(uuids: ReadonlyArray<UUID.Bytes>): Promise<ReadonlyArray<JsonObject>>
}

const untilAbort = <T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (isAbsent(signal)) {return pending}
    const {promise, reject} = Promise.withResolvers<never>()
    const abort = (): void => reject(signal.reason)
    if (signal.aborted) {abort()} else {signal.addEventListener("abort", abort, {once: true})}
    return Promise.race([pending, promise]).finally(() => signal.removeEventListener("abort", abort))
}

const Initial: ScriptRunResult = {
    ok: false, stage: "typecheck", diagnostics: [], error: null, logs: [], returned: null, applied: false, changeSummary: [], notices: [],
    plugins: []
}

const PluginBoxes: ReadonlyArray<string> = ["WclapDeviceBox", "WclapInstrumentBox", "WclapMidiEffectBox"]

const createdPlugins = (updates: AgentScriptEdits["updates"]): ReadonlyArray<UUID.Bytes> =>
    updates.flatMap(update => update.type === "new" && PluginBoxes.includes(String(update.name)) ? [update.uuid] : [])

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

const applyFailure = (error: unknown): string => {
    if (!(error instanceof ScriptEdits.ApplyFailure)) {return `Applying the edits failed: ${messageOf(error)}`}
    return error.restored
        ? `Applying the edits failed: ${error.message}. It was rolled back, the project is unchanged and nothing was applied.`
        : `Applying the edits failed: ${error.message}. Rolling it back failed too, so the project may be partly changed: inspect it before running again.`
}

const failure = (stage: ScriptRunStage, message: string, line?: int): ScriptRunResult =>
    ({...Initial, stage, error: {message, line}})

const parseReturned = (json: string): JsonValue => {
    const parsed = tryCatch((): JsonValue => JSON.parse(json))
    return parsed.status === "success" ? parsed.value : json
}

const withExcerpts = (diagnostics: ReadonlyArray<ScriptDiagnostic>, code: string): ReadonlyArray<ScriptRunDiagnostic> => {
    const budget = {remaining: ScriptExcerpt.MaxTotal}
    return diagnostics.map(diagnostic => {
        const excerpt = budget.remaining > 0 ? ScriptExcerpt.of(code, diagnostic.line, diagnostic.column) : ""
        budget.remaining -= excerpt.length
        return {...diagnostic, excerpt: excerpt.length > 0 ? excerpt : undefined}
    })
}

export class AgentScriptRunner implements Terminable {
    readonly #environment: AgentScriptEnvironment
    readonly #receipts: WeakMap<BoxGraph, Map<string, Receipt>>
    #candidates: ScriptCandidates
    #release: Optional<Provider<Promise<void>>>
    #queue: Promise<void>

    constructor(environment: AgentScriptEnvironment) {
        this.#environment = environment
        this.#receipts = new WeakMap()
        this.#candidates = new ScriptCandidates(environment)
        this.#queue = Promise.resolve()
    }

    run(request: ScriptRunRequest, signal?: AbortSignal): Promise<ScriptRunResult> {
        const next = this.#queue.then(() => this.#run(request, signal)).finally(() => this.#cleanup())
        this.#queue = next.then(() => undefined, () => undefined)
        return next
    }

    prepareCandidate(code: string, signal?: AbortSignal): Promise<PreparedCandidate> {
        const candidates = this.#candidates
        const released = Promise.withResolvers<void>()
        const finish = (): void => released.resolve()
        const release = async (): Promise<void> => {
            released.resolve()
            await cleanup
        }
        const next = this.#queue.then(async () => {
            signal?.throwIfAborted()
            const graph = this.#environment.target().map(target => target.boxGraph).unwrapOrNull()
            const {result, edits} = await this.#execute(code, undefined, signal, true)
            const proposal = await untilAbort(candidates.prepare(graph, {
                result, edits: edits ?? null, losses: Arrays.empty(), release
            }, signal), signal)
            signal?.throwIfAborted()
            if (candidates !== this.#candidates) {return panic("The comparison session changed. Compare again.")}
            if (isDefined(proposal.edits) && this.#environment.hasTemporarySamples?.()) {
                this.#release = release
                signal?.addEventListener("abort", finish, {once: true})
            } else {released.resolve()}
            return proposal
        })
        const cleanup: Promise<void> = next.then(() => released.promise, () => undefined).finally(() => {
            signal?.removeEventListener("abort", finish)
            this.#release = undefined
            return this.#cleanup()
        })
        this.#queue = cleanup
        return next
    }

    retainCandidate(prepared: PreparedCandidate): CandidateId {return this.#candidates.retain(prepared)}
    discardCandidate(id: string): void {this.#candidates.discard(id)}

    invalidateCandidates(): void {
        this.#candidates.clear()
        this.#candidates = new ScriptCandidates(this.#environment)
        this.#release?.()
    }

    terminate(): void {
        this.invalidateCandidates()
        this.#environment.terminate()
    }

    #cleanup(): Promise<void> {
        return Promises.timeout(this.#environment.discardUnusedSamples(), TimeSpan.seconds(3),
            "Timed out discarding unused samples").catch(error => console.warn(error))
    }

    async #run(request: ScriptRunRequest, signal?: AbortSignal): Promise<ScriptRunResult> {
        signal?.throwIfAborted()
        const {apply, editId, candidateId, committed, progress, acceptLosses = Arrays.empty<string>()} = request
        const original = this.#environment.target().map(target => target.boxGraph).unwrapOrNull()
        const payload = isDefined(candidateId) ? JSON.stringify([candidateId, acceptLosses]) : JSON.stringify([request.code])
        const receipt = apply && isDefined(editId) && !isNull(original) ? this.#receipts.get(original)?.get(editId) : undefined
        if (isDefined(receipt)) {
            if (receipt.payload !== payload) {return failure("apply", "This editId already committed a different request. Inspect the project.")}
            const result = {...receipt.result, notices: [...receipt.result.notices, "Already applied earlier. No edit repeated."]}
            committed?.(result)
            return result
        }
        if (typeof request.code !== "string") {
            const checked = await Promises.tryCatch(untilAbort(this.#candidates.validate(request.candidateId, acceptLosses), signal))
            signal?.throwIfAborted()
            if (checked.status === "rejected") {return failure("apply", messageOf(checked.error))}
            const consumed = tryCatch(() => this.#candidates.consume(request.candidateId))
            if (consumed.status === "failure") {return failure("apply", messageOf(consumed.error))}
            const {graph, edits, result} = consumed.value
            return this.#apply(request, payload, graph, result, edits, signal)
        }
        const {result, edits, watch} = await this.#execute(request.code, progress, signal)
        if (!apply || isAbsent(edits)) {return result}
        return this.#apply(request, payload, original, result, edits, signal, watch)
    }

    async #execute(code: string, progress?: ToolProgress, signal?: AbortSignal, comparison: boolean = false): Promise<Recording> {
        signal?.throwIfAborted()
        progress?.("compile")
        const compiled = await Promises.tryCatch(untilAbort(this.#environment.compile(code, signal), signal))
        signal?.throwIfAborted()
        if (compiled.status === "rejected") {return {result: failure("typecheck", `Could not type-check: ${messageOf(compiled.error)}`)}}
        const {diagnostics, output} = compiled.value
        if (diagnostics.length > 0) {
            const message = `${diagnostics.length} type error${diagnostics.length === 1 ? "" : "s"}, nothing was executed`
            return {result: {...failure("typecheck", message, diagnostics[0].line), diagnostics: withExcerpts(diagnostics, code)}}
        }
        if (output.isEmpty()) {return {result: failure("typecheck", "TypeScript produced no output")}}
        const {js, sourceMap} = output.unwrap("output")
        signal?.throwIfAborted()
        const watch = this.#environment.target().map(({boxGraph}) => new ScriptEdits.Watch(boxGraph)).unwrapOrUndefined()
        const execution = Promise.resolve().then(() => {
            signal?.throwIfAborted()
            progress?.("execute")
            return this.#environment.execute(js, this.#environment.context(), signal, comparison)
        })
        const executed = await Promises.tryCatch(untilAbort(execution, signal).finally(() => watch?.terminate()))
        signal?.throwIfAborted()
        if (executed.status === "rejected") {return {result: failure("runtime", messageOf(executed.error))}}
        const {logs, returned, error, invalid, edits, notices} = executed.value
        if (isDefined(error)) {
            const {line, column} = error
            const position = isDefined(line) ? sourceMap.mapOr(map => map.originalPosition(line, column), undefined) : undefined
            if (isAbsent(position)) {return {result: {...failure("runtime", error.message), logs}}}
            const excerpt = ScriptExcerpt.of(code, position.line, position.column)
            return {result: {...Initial, stage: "runtime", logs, error: {message: error.message, ...position, excerpt}}}
        }
        const target = this.#environment.target()
        const changeSummary = isNull(edits) ? []
            : target.mapOr(({boxGraph}) => ScriptEdits.summarize(edits.updates, boxGraph), [])
        const done: ScriptRunResult = {...Initial, stage: "done", logs, returned: parseReturned(returned), changeSummary, notices}
        if (isDefined(invalid)) {
            const message = `The edited project is invalid, nothing was applied: ${invalid}`
            return {result: {...done, stage: "apply", error: {message, line: undefined}}}
        }
        return {result: {...done, ok: true}, edits: edits ?? undefined, watch}
    }

    async #apply(request: ScriptRunRequest, payload: string, original: Nullable<BoxGraph>, done: ScriptRunResult,
                 edits: AgentScriptEdits, signal?: AbortSignal, watch?: ScriptEdits.Watch): Promise<ScriptRunResult> {
        const {progress, editId, committed} = request
        const target = this.#environment.target()
        const refuse = (message: string): ScriptRunResult => ({...done, ok: false, stage: "apply", error: {message, line: undefined}})
        if (target.isEmpty()) {return refuse("No project is open, nothing was applied")}
        signal?.throwIfAborted()
        const project = target.unwrap("target")
        if (original !== project.boxGraph) {return refuse("The open project changed, nothing was applied")}
        progress?.("apply")
        signal?.throwIfAborted()
        const applied = tryCatch(() => ScriptEdits.apply(project, edits.updates, edits.checksum, watch))
        if (applied.status === "failure") {return refuse(applyFailure(applied.error))}
        if (!applied.value) {
            const changed = watch?.changedSince(edits.checksum)
            const detail = isDefined(changed) && changed.length > 0 ? ` (changed meanwhile: ${ScriptEdits.describeChanges(changed)})` : ""
            return refuse(`The project changed while the script ran${detail}, nothing was applied. Run it again.`)
        }
        const created = createdPlugins(edits.updates)
        const routing = tryCatch(() => this.#environment.routing?.())
        const confirmed: ScriptRunResult = {
            ...done, ok: true, applied: true,
            changeSummary: routing.status === "success" && isDefined(routing.value)
                ? [...done.changeSummary, routing.value] : done.changeSummary,
            notices: routing.status === "failure"
                ? [...done.notices, `Routing unavailable after apply: ${messageOf(routing.error)}`] : done.notices
        }
        const record = (result: ScriptRunResult): void => {
            if (isDefined(editId) && !isNull(original)) {
                const receipts = this.#receipts.get(original) ?? new Map<string, Receipt>()
                receipts.set(editId, {payload, result})
                const oldest = receipts.keys().next()
                if (receipts.size > 64 && !oldest.done) {receipts.delete(oldest.value)}
                this.#receipts.set(original, receipts)
            }
            committed?.(result)
        }
        if (created.length === 0) {
            record(confirmed)
            return confirmed
        }
        const pending = {...confirmed, plugins: created.map(uuid => ({uuid: UUID.toString(uuid), state: "pending"}))}
        record(pending)
        const loading = Promise.resolve().then(() => this.#environment.settlePlugins(created))
        const plugins = await Promises.tryCatch(Promises.timeout(untilAbort(loading, signal), TimeSpan.seconds(3),
            "Plugin inspection pending. Inspect the unit later."))
        const result = plugins.status === "resolved" ? {...confirmed, plugins: plugins.value}
            : {...pending, notices: [...pending.notices, messageOf(plugins.error)]}
        record(result)
        return result
    }
}
