import {isDefined, isNull} from "@opendaw/lib-std"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {AgentScriptRunner, ScriptRunError, ScriptRunResult} from "./AgentScriptRunner"

const Description = [
    "Run TypeScript against the openDAW scripting API (global `openDAW`).",
    "`const project = await openDAW.getProject()` gives a copy of the live project to edit (the same copy for every call in one run).",
    "Top-level await and return are allowed: return a value to inspect state (API objects expand to getters, output is capped).",
    "console.log is captured. The code is type-checked first: type errors come back with line, column and excerpt and nothing runs.",
    "apply=true commits all edits as ONE undo step, only if the script completes without throwing",
    "and the project did not change meanwhile. apply=false is a dry run: nothing reaches the live project.",
    "openDAW.addSample samples the applied project does not use are discarded.",
    "Catalogue ids (stock:, preset:, wclap:, community:, soundfont:): await openDAW.add(id, project) for an instrument,",
    "await openDAW.add(id, unit, index?) for an effect. A WebCLAP loads in the same script after await device.ready():",
    "parameters by path ('Module/Name') or id, param.text and steps, await param.setText('-18 dB'), await device.loadPreset(name).",
    "openDAW.findAudioEffect(unit, 'Compressor') returns a typed effect; device.userCode is a script device's own code.",
    "'notices': renames, solo/mute left on. 'plugins': counts per new WebCLAP (device_reference search lists).",
    "openDAW.add is typed by id. No openInStudio() needed. Docs: api_reference."
].join(" ")

const InputSchema: JsonObject = {
    type: "object",
    properties: {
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
    name: "run_script",
    description: Description,
    inputSchema: InputSchema,
    execute: async (args: JsonObject, signal?: AbortSignal): Promise<AgentToolResult> => {
        const {code, apply} = args
        if (typeof code !== "string" || typeof apply !== "boolean") {
            return AgentToolResult.failure("run_script expects {code: string, apply: boolean}")
        }
        const result = await runner.run({code, apply}, signal)
        return {...AgentToolResult.json(toJson(result)), ok: result.ok}
    }
})
