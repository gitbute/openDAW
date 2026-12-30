import {isDefined, isNull} from "@opendaw/lib-std"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {AgentScriptRunner, ScriptRunError, ScriptRunResult} from "./AgentScriptRunner"
import {ScriptReference} from "./ScriptReference"

const Description = "Sketch parts, arrange, automate, route buses and mix. Supply exactly one of code or candidateId. "
    + "Run type-checked TypeScript with top-level await and return. const project = await openDAW.getProject() gets a copy. "
    + "Use await openDAW.addSound(project, sound) for a previewed sound or await unit.setSound(sound) to replace one. "
    + "Use await openDAW.add(id, unit) for an installed odPlug effect. The agent uses schema controls only. "
    + "apply:false is a dry run. apply:true commits in one undo step and requires a fresh editId. "
    + "To keep a compared change, pass candidateId with apply:true before expiry. "
    + "If losses are listed, review them and pass that exact list as acceptLosses to approve deletion. "
    + "Reuse an editId only for identical retries. The open project retains the last 64 receipts. Inspect before retrying after reload. "
    + "Results include diagnostics, logs, the return value and a change summary. A pending plugin is already added.\n"
    + ScriptReference.Guide

const InputSchema: JsonObject = {
    type: "object",
    properties: {
        editId: {type: "string", minLength: 1, maxLength: 128, description: "Required when apply=true. Reuse only for retries."},
        code: {type: "string", description: "TypeScript source using the openDAW scripting API, mutually exclusive with candidateId"},
        candidateId: {type: "string", minLength: 1, description: "Recorded comparison ID, requires apply:true and editId"},
        acceptLosses: {
            type: "array", items: {type: "string"},
            description: "For candidateId only. Approve exactly the listed automation and modulation losses in order."
        },
        apply: {type: "boolean", description: "true commits the edits as one undo step, false is a dry run"}
    },
    required: ["apply"],
    additionalProperties: false
}

const MaxLogChars = 20_000

// keeps the answer far below the tool-result limit
const cappedLogs = (logs: ReadonlyArray<string>): ReadonlyArray<string> => {
    const budget = {total: 0}
    const kept = logs.filter(line => (budget.total += line.length) <= MaxLogChars)
    return kept.length === logs.length ? logs
        : [...kept, `[${logs.length - kept.length} more log lines dropped past ${MaxLogChars} chars: log less, or return a summary]`]
}

const errorJson = ({message, line, column, excerpt}: ScriptRunError): JsonObject =>
    ({message, line: line ?? null, ...(isDefined(column) ? {column} : {}), ...(isDefined(excerpt) ? {excerpt} : {})})

const toJson = (result: ScriptRunResult): JsonObject => ({
    ok: result.ok,
    stage: result.stage,
    diagnostics: result.diagnostics.map(({line, column, message, excerpt}, index) => {
        const hint = index < 3 ? ScriptReference.diagnostic(message).unwrapOrUndefined() : undefined
        return {line, column, message, ...(isDefined(excerpt) ? {excerpt} : {}), ...(isDefined(hint) ? {hint} : {})}
    }),
    error: isNull(result.error) ? null : errorJson(result.error),
    logs: cappedLogs(result.logs),
    returned: result.returned,
    applied: result.applied,
    changeSummary: result.changeSummary,
    ...(result.notices.length > 0 ? {notices: result.notices} : {}),
    ...(result.plugins.length > 0 ? {plugins: result.plugins} : {})
})

export namespace EditProject {
    export const create = (runner: AgentScriptRunner): AgentTool => ({
        name: "edit_project",
        resource: "project",
        description: Description,
        inputSchema: InputSchema,
        execute: async (args, signal, committed, progress): Promise<AgentToolResult> => {
            const {code, apply, editId, candidateId, acceptLosses} = args
            if (Object.keys(args).some(key => !["code", "apply", "editId", "candidateId", "acceptLosses"].includes(key))
                || typeof apply !== "boolean" || Object.hasOwn(args, "code") === Object.hasOwn(args, "candidateId")) {
                return AgentToolResult.failure("Provide apply and exactly one of code or candidateId.")
            }
            if ((apply || Object.hasOwn(args, "editId")) && (typeof editId !== "string" || editId.trim().length === 0 || editId.length > 128)) {
                return AgentToolResult.failure("apply=true requires an editId of 1 to 128 characters")
            }
            const id = apply && typeof editId === "string" ? editId : undefined
            const response = (result: ScriptRunResult): AgentToolResult => ({
                ...AgentToolResult.json({...toJson(result), ...(isDefined(id) ? {editId: id} : {})}), ok: result.ok
            })
            const onCommit = (value: ScriptRunResult): void => committed?.(response(value))
            if (typeof code === "string" && !Object.hasOwn(args, "acceptLosses")) {
                return response(await runner.run({code, apply, editId: id, progress, committed: onCommit}, signal))
            }
            if (typeof candidateId !== "string" || candidateId.trim().length === 0 || !apply || typeof id !== "string") {
                return AgentToolResult.failure("Use code as a string or supply a candidateId with apply=true and editId.")
            }
            const losses = Object.hasOwn(args, "acceptLosses") ? acceptLosses : []
            if (!Array.isArray(losses) || !losses.every(loss => typeof loss === "string")) {
                return AgentToolResult.failure("acceptLosses must be the list of strings from the comparison.")
            }
            return response(await runner.run({
                candidateId, apply, editId: id, acceptLosses: losses, progress, committed: onCommit
            }, signal))
        }
    })
}
