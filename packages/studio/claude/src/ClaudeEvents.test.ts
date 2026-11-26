import {readFileSync} from "node:fs"
import {describe, expect, it} from "vitest"
import {Nullable} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {CodexSessionEvent, JsonObject, JsonValue} from "@opendaw/studio-codex"
import {ClaudeEventMapper} from "./ClaudeEvents"
import {ClaudeThreadMessages} from "./server/ClaudeThread"

const fixture = (name: string): ReadonlyArray<JsonObject> => {
    const parsed: JsonValue = JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"))
    return Array.isArray(parsed) ? parsed.filter(CodexJson.isJsonObject) : []
}

const run = (messages: ReadonlyArray<JsonObject>, threadId = "thread-1"): ReadonlyArray<CodexSessionEvent> => {
    const mapper = new ClaudeEventMapper(threadId)
    mapper.beginTurn("turn-1")
    return messages.flatMap(message => mapper.map(message))
}

const ofType = <T extends CodexSessionEvent["type"]>(events: ReadonlyArray<CodexSessionEvent>, type: T) =>
    events.filter((event): event is Extract<CodexSessionEvent, {type: T}> => event.type === type)

const stream = (event: JsonObject, parent: Nullable<string> = null): JsonObject =>
    ({type: "stream_event", event, parent_tool_use_id: parent, session_id: "s", uuid: "u"})

const assistant = (id: string, content: ReadonlyArray<JsonObject>, parent: Nullable<string> = null): JsonObject =>
    ({type: "assistant", message: {id, type: "message", role: "assistant", content}, parent_tool_use_id: parent, session_id: "s"})

const toolResult = (toolUseId: string, content: JsonValue, parent: Nullable<string> = null, isError = false): JsonObject => ({
    type: "user", parent_tool_use_id: parent, session_id: "s",
    message: {role: "user", content: [{type: "tool_result", tool_use_id: toolUseId, content, is_error: isError}]}
})

const result = (fields: JsonObject = {}): JsonObject => ({
    type: "result", subtype: "success", is_error: false, result: "done", total_cost_usd: 0.01, session_id: "s",
    usage: {input_tokens: 10, cache_creation_input_tokens: 5, cache_read_input_tokens: 100, output_tokens: 20}, ...fields
})

describe("ClaudeEventMapper with a recorded tool turn", () => {
    const events = run(fixture("tool-turn.json"))
    it("starts and completes the daw tool as a dynamicToolCall", () => {
        const [started] = ofType(events, "itemStarted")
        expect(started.item).toMatchObject({type: "dynamicToolCall", namespace: "daw", tool: "inspect_project", arguments: {}})
        const [completed] = ofType(events, "itemCompleted")
        expect(completed.item).toMatchObject({type: "dynamicToolCall", status: "completed", success: true})
        const contentItems = Array.isArray(completed.item.contentItems) ? completed.item.contentItems : []
        expect(contentItems.map(item => CodexJson.isJsonObject(item) ? item.type : null)).toEqual(["inputText", "inputImage"])
        expect(JSON.stringify(contentItems)).toContain("data:image/png;base64,")
    })
    it("streams the answer once", () => {
        const text = ofType(events, "agentTextDelta").map(event => event.text).join("")
        expect(text).toBe("The project \"Smoke Song\" is at 92 BPM with two tracks: \"Drums\" (Playfield) and \"Bass\" (Vaporisateur).")
        expect(new Set(ofType(events, "agentTextDelta").map(event => event.itemId)).size).toBe(1)
    })
    it("reports usage and completes the turn", () => {
        const [usage] = ofType(events, "usage")
        expect(usage.usage.costUsd).toBeCloseTo(0.00208488)
        expect(usage.usage.outputTokens).toBe(87)
        const completed = ofType(events, "turnCompleted")
        expect(completed).toEqual([{type: "turnCompleted", threadId: "thread-1", turnId: "turn-1", status: "completed", error: null}])
    })
})

describe("turn cost", () => {
    it("reports the turn's share of the session total, and the total separately", () => {
        const [usage] = ofType(run([result({total_cost_usd: 4.292, turn_cost_usd: 0.031})]), "usage")
        expect(usage.usage.costUsd).toBeCloseTo(0.031)
        expect(usage.usage.sessionCostUsd).toBeCloseTo(4.292)
    })
    it("derives each turn from the running total, restarting with a fresh process", () => {
        expect(ClaudeThreadMessages.turnCost(4.292, 4.261)).toBeCloseTo(0.031)
        expect(ClaudeThreadMessages.turnCost(0.2, 0)).toBeCloseTo(0.2)
        expect(ClaudeThreadMessages.turnCost(0.05, 4.292)).toBeCloseTo(0.05)
    })
})

describe("ClaudeEventMapper", () => {
    it("maps thinking to reasoning and skips the repeated final text", () => {
        const events = run([
            stream({type: "message_start", message: {id: "m1"}}),
            stream({type: "content_block_start", index: 0, content_block: {type: "thinking", thinking: ""}}),
            stream({type: "content_block_delta", index: 0, delta: {type: "thinking_delta", thinking: "**Plan** look first"}}),
            stream({type: "content_block_stop", index: 0}),
            assistant("m1", [{type: "thinking", thinking: "**Plan** look first", signature: "x"}]),
            assistant("m1", [{type: "text", text: "Unstreamed answer"}]),
            result()
        ])
        expect(ofType(events, "reasoningSummaryDelta").map(event => event.text)).toEqual(["**Plan** look first"])
        expect(ofType(events, "reasoningSummaryPartAdded")).toEqual([])
        expect(ofType(events, "agentTextDelta").map(event => event.text)).toEqual(["Unstreamed answer"])
    })
    it("labels subagent work by its own thread and reports the subagent's reply", () => {
        const events = run([
            assistant("m1", [{
                type: "tool_use", id: "task-1", name: "Task",
                input: {description: "Find tempo", prompt: "Look up lo-fi tempo", subagent_type: "research"}
            }]),
            assistant("m2", [{type: "tool_use", id: "web-1", name: "WebSearch", input: {query: "lo-fi hip hop bpm"}}], "task-1"),
            toolResult("web-1", "Usually 70-90 bpm", "task-1"),
            assistant("m3", [{type: "tool_use", id: "daw-1", name: "mcp__daw__inspect_project", input: {focus: "tempo"}}], "task-1"),
            toolResult("daw-1", [{type: "text", text: "{\"bpm\":84}"}], "task-1"),
            toolResult("task-1", [{type: "text", text: "Lo-fi sits at 70-90 bpm."}]),
            result()
        ], "main")
        const [subagent] = ofType(events, "subagentStarted")
        expect(subagent.agent).toEqual({
            threadId: "main/agent/task-1", parentThreadId: "main", nickname: "research", role: "Find tempo", path: null
        })
        const started = ofType(events, "itemStarted")
        expect(started.map(event => [event.threadId, event.item.type])).toEqual([
            ["main", "collabAgentToolCall"], ["main/agent/task-1", "webSearch"], ["main/agent/task-1", "dynamicToolCall"]
        ])
        expect(started[1].item).toMatchObject({action: {type: "search", query: "lo-fi hip hop bpm"}})
        const completed = ofType(events, "itemCompleted")
        expect(completed.map(event => event.threadId)).toEqual(["main/agent/task-1", "main/agent/task-1", "main"])
        expect(completed[2].item).toMatchObject({
            type: "collabAgentToolCall", tool: "wait", receiverThreadIds: ["main/agent/task-1"],
            agentsStates: {"main/agent/task-1": {status: "completed", message: "Lo-fi sits at 70-90 bpm."}}
        })
    })
    it("marks failed tools and failed turns", () => {
        const events = run([
            assistant("m1", [{type: "tool_use", id: "t1", name: "mcp__daw__run_script", input: {code: "x", apply: true}}]),
            toolResult("t1", [{type: "text", text: "boom"}], null, true),
            result({subtype: "error_during_execution", is_error: true, errors: ["API Error: overloaded"]})
        ])
        expect(ofType(events, "itemCompleted")[0].item).toMatchObject({status: "failed", success: false})
        expect(ofType(events, "turnCompleted")[0]).toMatchObject({status: "failed", error: "API Error: overloaded"})
    })
    it("reports an interrupted turn without an error", () => {
        const mapper = new ClaudeEventMapper("thread-1")
        mapper.beginTurn("turn-1")
        mapper.markInterrupted()
        const events = mapper.map(result({subtype: "error_during_execution", is_error: true}))
        expect(ofType(events, "turnCompleted")[0]).toMatchObject({status: "interrupted", error: null})
    })
    it("keeps the turn open while queued messages follow", () => {
        const events = run([result({queued_turn_count: 1})])
        expect(ofType(events, "usage").length).toBe(1)
        expect(ofType(events, "turnCompleted")).toEqual([])
    })
})
