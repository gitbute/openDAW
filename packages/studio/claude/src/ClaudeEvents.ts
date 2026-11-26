import {isDefined, Nullable, Optional} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {AgentToolContent, CodexSessionEvent, CodexTurnItem, JsonObject, JsonValue} from "@opendaw/studio-codex"

type StreamBlock = {readonly itemId: string, readonly kind: "text" | "thinking", text: string}

const {isJsonObject} = CodexJson

const stringOf = (value: Optional<JsonValue>): Optional<string> => typeof value === "string" ? value : undefined

const numberOf = (value: Optional<JsonValue>): number => typeof value === "number" ? value : 0

const objectOf = (value: Optional<JsonValue>): JsonObject => isJsonObject(value) ? value : {}

const arrayOf = (value: Optional<JsonValue>): ReadonlyArray<JsonValue> => Array.isArray(value) ? value : []

const AgentTools: ReadonlyArray<string> = ["Agent", "Task"]

// Claude Code appends where it stored a tool's image, the image itself is shown already
const SavedImageNote = /^\[Image: source: [^\]]*\]$/

// Turns Agent SDK messages (as JSON) into the session events the agent controller understands.
export class ClaudeEventMapper {
    readonly #threadId: string
    readonly #blocks: Map<number, StreamBlock>
    readonly #streamed: Set<string>
    readonly #items: Map<string, CodexTurnItem>
    #turnId = ""
    #messageId = ""
    #interrupted = false
    #finalNumber = 0

    constructor(threadId: string) {
        this.#threadId = threadId
        this.#blocks = new Map()
        this.#streamed = new Set()
        this.#items = new Map()
    }

    get turnId(): string {return this.#turnId}

    beginTurn(turnId: string): void {
        this.#turnId = turnId
        this.#interrupted = false
    }

    markInterrupted(): void {this.#interrupted = true}

    subagentThreadId(toolUseId: string): string {return `${this.#threadId}/agent/${toolUseId}`}

    map(message: JsonObject): ReadonlyArray<CodexSessionEvent> {
        switch (message.type) {
            case "stream_event":
                return isDefined(stringOf(message.parent_tool_use_id)) ? [] : this.#stream(objectOf(message.event))
            case "assistant":
                return this.#assistant(objectOf(message.message), stringOf(message.parent_tool_use_id))
            case "user":
                return this.#user(objectOf(message.message), stringOf(message.parent_tool_use_id))
            case "result":
                return this.#result(message)
            case "auth_status": {
                const error = stringOf(message.error)
                return isDefined(error) ? [{type: "error", error}] : []
            }
            default:
                return []
        }
    }

    #threadOf(parent: Optional<string>): string {return isDefined(parent) ? this.subagentThreadId(parent) : this.#threadId}

    #stream(event: JsonObject): ReadonlyArray<CodexSessionEvent> {
        const index = numberOf(event.index)
        switch (event.type) {
            case "message_start":
                this.#messageId = stringOf(objectOf(event.message).id) ?? `message-${this.#finalNumber++}`
                this.#blocks.clear()
                return []
            case "content_block_start": {
                const kind = objectOf(event.content_block).type
                if (kind === "text" || kind === "thinking") {
                    this.#blocks.set(index, {itemId: `${this.#messageId}:${index}`, kind, text: ""})
                }
                return []
            }
            case "content_block_delta": {
                const block = this.#blocks.get(index)
                const delta = objectOf(event.delta)
                if (!isDefined(block)) {return []}
                const text = stringOf(delta.text) ?? stringOf(delta.thinking) ?? ""
                if (text.length === 0) {return []}
                block.text += text
                return [this.#textEvent(block.kind, block.itemId, text, true)]
            }
            case "content_block_stop": {
                const block = this.#blocks.get(index)
                if (isDefined(block) && block.text.length > 0) {this.#streamed.add(this.#streamKey(block.kind, block.text))}
                return []
            }
            default:
                return []
        }
    }

    #streamKey(kind: string, text: string): string {return `${this.#messageId}\u0000${kind}\u0000${text}`}

    // the final assistant message may arrive before or after the block's content_block_stop
    #wasStreamed(messageId: string, kind: string, text: string): boolean {
        if (this.#streamed.delete(`${messageId}\u0000${kind}\u0000${text}`)) {return true}
        return messageId === this.#messageId
            && [...this.#blocks.values()].some(block => block.kind === kind && block.text === text)
    }

    #textEvent(kind: StreamBlock["kind"], itemId: string, text: string, delta: boolean): CodexSessionEvent {
        const ids = {threadId: this.#threadId, turnId: this.#turnId, itemId}
        if (kind === "text") {return {type: "agentTextDelta", ...ids, text}}
        return {type: delta ? "reasoningSummaryDelta" : "reasoningSummaryPartAdded", ...ids, summaryIndex: 0, text}
    }

    #assistant(message: JsonObject, parent: Optional<string>): ReadonlyArray<CodexSessionEvent> {
        const messageId = stringOf(message.id) ?? this.#messageId
        return arrayOf(message.content).filter(isJsonObject).flatMap((block): ReadonlyArray<CodexSessionEvent> => {
            switch (block.type) {
                case "text":
                case "thinking": {
                    if (isDefined(parent)) {return []}
                    const kind = block.type
                    const text = stringOf(block.text) ?? stringOf(block.thinking) ?? ""
                    if (text.length === 0 || this.#wasStreamed(messageId, kind, text)) {return []}
                    return [this.#textEvent(kind, `${messageId}:final:${++this.#finalNumber}`, text, false)]
                }
                case "tool_use":
                    return this.#toolUse(block, parent)
                default:
                    return []
            }
        })
    }

    #toolUse(block: JsonObject, parent: Optional<string>): ReadonlyArray<CodexSessionEvent> {
        const id = stringOf(block.id)
        const name = stringOf(block.name)
        if (!isDefined(id) || !isDefined(name)) {return []}
        const input = objectOf(block.input)
        const item = this.#toolItem(id, name, input)
        this.#items.set(id, item)
        const started: CodexSessionEvent = {type: "itemStarted", threadId: this.#threadOf(parent), turnId: this.#turnId, item}
        if (!AgentTools.includes(name)) {return [started]}
        const nickname = stringOf(input.subagent_type) ?? null
        const role = stringOf(input.description) ?? null
        return [{
            type: "subagentStarted",
            agent: {threadId: this.subagentThreadId(id), parentThreadId: this.#threadOf(parent), nickname, role, path: null}
        }, started]
    }

    #toolItem(id: string, name: string, input: JsonObject): CodexTurnItem {
        const mcp = /^mcp__(.+?)__(.+)$/.exec(name)
        if (isDefined(mcp)) {
            return {
                type: "dynamicToolCall", id, namespace: mcp[1], tool: mcp[2], arguments: input,
                status: "inProgress", contentItems: [], success: null
            }
        }
        switch (name) {
            case "WebSearch": {
                const query = stringOf(input.query) ?? ""
                return {type: "webSearch", id, query, action: {type: "search", query}}
            }
            case "WebFetch":
                return {type: "webSearch", id, action: {type: "openPage", url: stringOf(input.url) ?? ""}}
            case "Agent":
            case "Task":
                return {
                    type: "collabAgentToolCall", id, tool: "wait", prompt: stringOf(input.prompt) ?? "",
                    receiverThreadIds: [this.subagentThreadId(id)], agentsStates: {}
                }
            default:
                return {type: "mcpToolCall", id, server: "claude", tool: name, arguments: input}
        }
    }

    #user(message: JsonObject, parent: Optional<string>): ReadonlyArray<CodexSessionEvent> {
        return arrayOf(message.content).filter(isJsonObject).flatMap((block): ReadonlyArray<CodexSessionEvent> => {
            if (block.type !== "tool_result") {return []}
            const id = stringOf(block.tool_use_id)
            const started = isDefined(id) ? this.#items.get(id) : undefined
            if (!isDefined(id) || !isDefined(started)) {return []}
            this.#items.delete(id)
            const item = this.#completed(started, block.is_error === true, ClaudeEvents.toolContent(block.content))
            return [{type: "itemCompleted", threadId: this.#threadOf(parent), turnId: this.#turnId, item}]
        })
    }

    #completed(item: CodexTurnItem, failed: boolean, content: ReadonlyArray<AgentToolContent>): CodexTurnItem {
        const status = failed ? "failed" : "completed"
        const text = content.flatMap(entry => entry.type === "inputText" ? [entry.text] : []).join("\n")
        switch (item.type) {
            case "dynamicToolCall":
                return {...item, status, contentItems: content, success: !failed}
            case "collabAgentToolCall": {
                const [receiver] = arrayOf(item.receiverThreadIds)
                const states = typeof receiver === "string"
                    ? {[receiver]: {status: failed ? "errored" : "completed", message: text}} : {}
                return {...item, status, agentsStates: states}
            }
            default:
                return failed ? {...item, status, error: text} : {...item, status}
        }
    }

    #result(message: JsonObject): ReadonlyArray<CodexSessionEvent> {
        const usage = objectOf(message.usage)
        const total = message.total_cost_usd, turn = message.turn_cost_usd
        const events: Array<CodexSessionEvent> = [{
            type: "usage", threadId: this.#threadId, turnId: this.#turnId,
            usage: {
                costUsd: typeof turn === "number" ? turn : typeof total === "number" ? total : null,
                sessionCostUsd: typeof total === "number" ? total : null,
                inputTokens: numberOf(usage.input_tokens) + numberOf(usage.cache_creation_input_tokens),
                outputTokens: numberOf(usage.output_tokens),
                cacheReadTokens: numberOf(usage.cache_read_input_tokens)
            }
        }]
        if (numberOf(message.queued_turn_count) > 0) {return events}
        const failed = message.subtype !== "success" || message.is_error === true
        const status = this.#interrupted ? "interrupted" : failed ? "failed" : "completed"
        events.push({
            type: "turnCompleted", threadId: this.#threadId, turnId: this.#turnId, status,
            error: status === "failed" ? ClaudeEvents.resultError(message) : null
        })
        this.#streamed.clear()
        return events
    }
}

export namespace ClaudeEvents {
    export const toolContent = (content: Optional<JsonValue>): ReadonlyArray<AgentToolContent> => {
        if (typeof content === "string") {return content.length > 0 ? [{type: "inputText", text: content}] : []}
        return arrayOf(content).filter(isJsonObject).flatMap((block): ReadonlyArray<AgentToolContent> => {
            if (block.type === "text") {
                const text = stringOf(block.text) ?? ""
                return SavedImageNote.test(text) ? [] : [{type: "inputText", text}]
            }
            if (block.type !== "image") {return []}
            const source = objectOf(block.source)
            const mediaType = stringOf(source.media_type), data = stringOf(source.data)
            return isDefined(mediaType) && isDefined(data)
                ? [{type: "inputImage", imageUrl: `data:${mediaType};base64,${data}`}] : []
        })
    }

    export const resultError = (message: JsonObject): Nullable<string> => {
        const errors = arrayOf(message.errors).filter((entry): entry is string => typeof entry === "string")
        if (errors.length > 0) {return errors.join("\n")}
        const result = stringOf(message.result)
        if (isDefined(result) && result.length > 0) {return result}
        return `Claude turn ended: ${stringOf(message.subtype) ?? "error"}`
    }
}
