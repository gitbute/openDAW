import {isDefined, isNull} from "@opendaw/lib-std"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {AgentScriptRunner, ScriptRunError, ScriptRunResult} from "./AgentScriptRunner"

const Description = "Type-checked TypeScript. const project = await openDAW.getProject() gets a copy. Top-level await and return work. "
    + "apply commits in one undo step. Use a fresh editId per commit. Identical retries reuse the last 64 receipts in the open project. "
    + "After reload inspect before retrying. A pending plugin is already added. See reference() for API topics. For a new style brief, hear a reference or ask for a YouTube link before composing."

const InputSchema: JsonObject = {
    type: "object",
    properties: {
        editId: {type: "string", minLength: 1, maxLength: 128, description: "Required when apply=true. Reuse only for retries."},
        code: {type: "string", description: "TypeScript source using the openDAW scripting API"},
        apply: {type: "boolean", description: "true commits the edits as one undo step, false is a dry run"}
    },
    required: ["code", "apply"],
    additionalProperties: false
}

const MaxLogChars = 20_000

// keeps the answer far below the tool-result limit
const cappedLogs = (logs: ReadonlyArray<string>): ReadonlyArray<string> => {
    let total = 0
    const kept = logs.filter(line => (total += line.length) <= MaxLogChars)
    return kept.length === logs.length ? logs
        : [...kept, `[${logs.length - kept.length} more log lines dropped past ${MaxLogChars} chars: log less, or return a summary]`]
}

const errorJson =({message, line, column, excerpt}: ScriptRunError): JsonObject =>
    ({message, line: line ?? null, ...(isDefined(column) ? {column} : {}), ...(isDefined(excerpt) ? {excerpt} : {})})

const toJson = (result: ScriptRunResult): JsonObject => ({
    ok: result.ok,
    stage: result.stage,
    diagnostics: result.diagnostics.map(({line, column, message, excerpt}) =>
        ({line, column, message, ...(isDefined(excerpt) ? {excerpt} : {})})),
    error: isNull(result.error) ? null : errorJson(result.error),
    logs: cappedLogs(result.logs),
    returned: result.returned,
    applied: result.applied,
    changeSummary: result.changeSummary,
    ...(result.notices.length > 0 ? {notices: result.notices} : {}),
    ...(result.plugins.length > 0 ? {plugins: result.plugins} : {})
})

export const createRunScriptTool = (runner: AgentScriptRunner): AgentTool => ({
    name: "edit",
    description: Description,
    inputSchema: InputSchema,
    execute: async (args, signal, committed, progress): Promise<AgentToolResult> => {
        const {code, apply, editId} = args
        if (typeof code !== "string" || typeof apply !== "boolean") {
            return AgentToolResult.failure("edit expects {code: string, apply: boolean}")
        }
        if (apply && (typeof editId !== "string" || editId.trim().length === 0 || editId.length > 128)) {
            return AgentToolResult.failure("apply=true requires an editId of 1 to 128 characters")
        }
        const id = apply && typeof editId === "string" ? editId : undefined
        const response = (result: ScriptRunResult): AgentToolResult => ({
            ...AgentToolResult.json({...toJson(result), ...(isDefined(id) ? {editId: id} : {})}), ok: result.ok
        })
        const result = await runner.run({code, apply, editId: id, progress, committed: value => committed?.(response(value))}, signal)
        return response(result)
    }
})
