import {int, isDefined, isNull, Nullable, Option, Optional, Procedure, Terminable, TimeSpan, tryCatch, UUID} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {UpdateTask} from "@opendaw/lib-box"
import type {BoxIO} from "@opendaw/studio-boxes"
import type {JsonObject, JsonValue, ToolProgress} from "@/agent/AgentTool"
import type {AgentScriptOutcome, ScriptExecutionContext} from "@opendaw/studio-scripting"
import type {ScriptCompilation} from "@/script/ScriptCompiler"
import type {ScriptDiagnostic} from "@/script/ScriptDiagnostics"
import {ScriptEdits} from "@/script/ScriptEdits"
import {ScriptExcerpt} from "@/script/ScriptExcerpt"

export type ScriptRunRequest = { code: string, apply: boolean, editId?: string, progress?: ToolProgress, committed?: Procedure<ScriptRunResult> }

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
    execute(js: string, context: ScriptExecutionContext, signal?: AbortSignal): Promise<AgentScriptOutcome>
    target(): Option<ScriptEdits.Target>
    context(): ScriptExecutionContext
    discardUnusedSamples(): Promise<void>
    // waits for the WebCLAP plugins an applied run created and describes them
    settlePlugins(uuids: ReadonlyArray<UUID.Bytes>): Promise<ReadonlyArray<JsonObject>>
}

const untilAbort = <T>(pending: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!isDefined(signal)) {return pending}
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

const createdPlugins = (updates: ReadonlyArray<UpdateTask<BoxIO.TypeMap>>): ReadonlyArray<UUID.Bytes> =>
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
    let budget = ScriptExcerpt.MaxTotal
    return diagnostics.map(diagnostic => {
        const excerpt = budget > 0 ? ScriptExcerpt.of(code, diagnostic.line, diagnostic.column) : ""
        budget -= excerpt.length
        return {...diagnostic, excerpt: excerpt.length > 0 ? excerpt : undefined}
    })
}

export class AgentScriptRunner implements Terminable {
    readonly #environment: AgentScriptEnvironment
    readonly #receipts = new WeakMap<ScriptEdits.Target["boxGraph"], Map<string, {code: string, result: ScriptRunResult}>>()
    #queue: Promise<void>

    constructor(environment: AgentScriptEnvironment) {
        this.#environment = environment
        this.#queue = Promise.resolve()
    }

    run(request: ScriptRunRequest, signal?: AbortSignal): Promise<ScriptRunResult> {
        const next = this.#queue.then(() => this.#run(request, signal))
            .finally(() => Promises.timeout(this.#environment.discardUnusedSamples(), TimeSpan.seconds(3),
                "Timed out discarding unused samples").catch(error => console.warn(error)))
        this.#queue = next.then(() => undefined, () => undefined)
        return next
    }

    terminate(): void {this.#environment.terminate()}

    async #run({code, apply, editId, committed, progress}: ScriptRunRequest, signal?: AbortSignal): Promise<ScriptRunResult> {
        signal?.throwIfAborted()
        const original = this.#environment.target().map(target => target.boxGraph).unwrapOrNull()
        const receipt = apply && isDefined(editId) && !isNull(original) ? this.#receipts.get(original)?.get(editId) : undefined
        if (isDefined(receipt)) {
            if (receipt.code !== code) {return failure("apply", "This editId already committed different code. Inspect the project.")}
            const result = {...receipt.result, notices: [...receipt.result.notices, "Already applied earlier. No edit repeated."]}
            committed?.(result)
            return result
        }
        progress?.("compile")
        const compiled = await Promises.tryCatch(untilAbort(this.#environment.compile(code, signal), signal))
        signal?.throwIfAborted()
        if (compiled.status === "rejected") {return failure("typecheck", `Could not type-check: ${messageOf(compiled.error)}`)}
        const {diagnostics, output} = compiled.value
        if (diagnostics.length > 0) {
            const message = `${diagnostics.length} type error${diagnostics.length === 1 ? "" : "s"}, nothing was executed`
            return {...failure("typecheck", message, diagnostics[0].line), diagnostics: withExcerpts(diagnostics, code)}
        }
        if (output.isEmpty()) {return failure("typecheck", "TypeScript produced no output")}
        const {js, sourceMap} = output.unwrap()
        signal?.throwIfAborted()
        const watch = this.#environment.target().map(({boxGraph}) => new ScriptEdits.Watch(boxGraph)).unwrapOrUndefined()
        const execution = Promise.resolve().then(() => {
            signal?.throwIfAborted()
            progress?.("execute")
            return this.#environment.execute(js, this.#environment.context(), signal)
        })
        const executed = await Promises.tryCatch(untilAbort(execution, signal).finally(() => watch?.terminate()))
        signal?.throwIfAborted()
        if (executed.status === "rejected") {return failure("runtime", messageOf(executed.error))}
        const {logs, returned, error, invalid, edits, notices} = executed.value
        if (isDefined(error)) {
            const {line, column} = error
            const position = isDefined(line) ? sourceMap.mapOr(map => map.originalPosition(line, column), undefined) : undefined
            if (!isDefined(position)) {return {...failure("runtime", error.message), logs}}
            const excerpt = ScriptExcerpt.of(code, position.line, position.column)
            return {...Initial, stage: "runtime", logs, error: {message: error.message, ...position, excerpt}}
        }
        const target = this.#environment.target()
        const changeSummary = isNull(edits) ? []
            : target.mapOr(({boxGraph}) => ScriptEdits.summarize(edits.updates, boxGraph), [])
        const done: ScriptRunResult = {...Initial, stage: "done", logs, returned: parseReturned(returned), changeSummary, notices}
        const refuse = (message: string): ScriptRunResult => ({...done, stage: "apply", error: {message, line: undefined}})
        if (isDefined(invalid)) {return refuse(`The edited project is invalid, nothing was applied: ${invalid}`)}
        if (!apply || isNull(edits)) {return {...done, ok: true}}
        if (target.isEmpty()) {return refuse("No project is open, nothing was applied")}
        signal?.throwIfAborted()
        if (original !== target.unwrap().boxGraph) {return refuse("The open project changed, nothing was applied")}
        progress?.("apply")
        const applied = tryCatch(() => ScriptEdits.apply(target.unwrap(), edits.updates, edits.checksum, watch))
        if (applied.status === "failure") {return refuse(applyFailure(applied.error))}
        if (!applied.value) {
            const changed = watch?.changedSince(edits.checksum)
            const detail = isDefined(changed) && changed.length > 0 ? ` (changed meanwhile: ${ScriptEdits.describeChanges(changed)})` : ""
            return refuse(`The project changed while the script ran${detail}, nothing was applied. Run it again.`)
        }
        const created = createdPlugins(edits.updates)
        const confirmed: ScriptRunResult = {...done, ok: true, applied: true}
        const record = (result: ScriptRunResult): void => {
            if (isDefined(editId) && !isNull(original)) {
                const receipts = this.#receipts.get(original) ?? new Map<string, {code: string, result: ScriptRunResult}>()
                receipts.set(editId, {code, result})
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
            : {...pending, notices: [...notices, messageOf(plugins.error)]}
        record(result)
        return result
    }
}
