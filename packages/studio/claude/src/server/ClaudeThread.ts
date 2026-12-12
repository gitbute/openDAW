import {createSdkMcpServer, tool} from "@anthropic-ai/claude-agent-sdk"
import type {EffortLevel, McpServerConfig, Options, SDKMessage, SDKUserMessage} from "@anthropic-ai/claude-agent-sdk"
import {isDefined, Nullable, Optional} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {AgentToolContent} from "@opendaw/studio-codex"
import {ClaudeInputBlock, ClaudeProtocol, ClaudeThreadConfig} from "../ClaudeProtocol"
import {AsyncQueue} from "./AsyncQueue"
import {BuiltinToolNames, CallToolResult, ClaudeQuery, ClaudeQueryFactory, ClaudeSdk} from "./ClaudeSdk"
import {ClaudeSubagents} from "./ClaudeSubagents"
import {ClaudeToolSchema} from "./ClaudeToolSchema"

export type ClaudeThreadClient = {send(text: string): void}

export type ClaudeThreadMode =
    | {readonly kind: "start"}
    | {readonly kind: "resume"}
    | {readonly kind: "fork", readonly from: string}

export type ClaudeThreadContext = {
    readonly createQuery: ClaudeQueryFactory
    readonly cwd: string
    readonly onClosed: (thread: ClaudeThread) => void
}

type ImageMediaType = "image/png" | "image/jpeg" | "image/gif" | "image/webp"

type ToolContentBlock = CallToolResult["content"][number]

type PumpStep =
    | {readonly kind: "next", readonly result: IteratorResult<SDKMessage, unknown>}
    | {readonly kind: "failed", readonly reason: unknown}

const Efforts: ReadonlyArray<EffortLevel> = ["low", "medium", "high", "xhigh", "max"]
const ImageTypes: ReadonlyArray<ImageMediaType> = ["image/png", "image/jpeg", "image/gif", "image/webp"]

const effortLevel = (effort: Nullable<string>): Optional<EffortLevel> => Efforts.find(level => level === effort)

const imageType = (mediaType: string): Optional<ImageMediaType> => ImageTypes.find(type => type === mediaType)

const errorResult = (text: string): CallToolResult => ({content: [{type: "text", text}], isError: true})

const ForwardedSystem: ReadonlyArray<string> = ["init", "task_started", "task_notification", "api_retry"]
const ForwardedStream: ReadonlyArray<string> = ["message_start", "content_block_start", "content_block_stop"]

export namespace ClaudeThreadMessages {
    export const toolResult = (ok: boolean, content: ReadonlyArray<AgentToolContent>): CallToolResult => {
        const blocks: CallToolResult["content"] = content.map(item => {
            switch (item.type) {
                case "inputText":
                    return {type: "text", text: item.text}
                case "inputImage":
                    return ClaudeProtocol.dataUrlImage(item.imageUrl).match<ToolContentBlock>({
                        none: () => ({type: "text", text: `[image: ${item.imageUrl.slice(0, 120)}]`}),
                        some: ({mediaType, data}) => ({type: "image", data, mimeType: mediaType})
                    })
                case "inputAudio":
                    return {type: "text", text: "[audio omitted]"}
            }
        })
        return {content: blocks.length > 0 ? blocks : [{type: "text", text: ok ? "ok" : "failed"}], isError: !ok}
    }

    export const userMessage = (content: ReadonlyArray<ClaudeInputBlock>): SDKUserMessage => ({
        type: "user",
        parent_tool_use_id: null,
        message: {
            role: "user",
            content: content.map(block => {
                if (block.type === "text") {return {type: "text", text: block.text}}
                const media_type = imageType(block.mediaType)
                return isDefined(media_type)
                    ? {type: "image", source: {type: "base64", media_type, data: block.data}}
                    : {type: "text", text: `[unsupported image type ${block.mediaType}]`}
            })
        }
    })

    // total_cost_usd accumulates over the query's life; a smaller total means a fresh process
    export const turnCost = (total: number, reported: number): number => total >= reported ? total - reported : total

    // Only what the tab maps to events: drops partial tool input, signatures and housekeeping messages.
    export const forwarded = (message: SDKMessage): boolean => {
        switch (message.type) {
            case "assistant":
            case "user":
            case "result":
            case "auth_status":
                return true
            case "system":
                return ForwardedSystem.includes(message.subtype)
            case "stream_event": {
                if (isDefined(message.parent_tool_use_id)) {return false}
                const {event} = message
                if (ForwardedStream.includes(event.type)) {return true}
                return event.type === "content_block_delta"
                    && (event.delta.type === "text_delta" || event.delta.type === "thinking_delta")
            }
            default:
                return false
        }
    }
}

export class ClaudeThread {
    readonly id: string
    readonly #context: ClaudeThreadContext
    readonly #input: AsyncQueue<SDKUserMessage>
    readonly #query: ClaudeQuery
    readonly #pending: Map<string, (result: CallToolResult) => void>
    #client: Optional<ClaudeThreadClient>
    #model: string
    #effort: Nullable<string>
    #running = false
    #closed = false
    #callNumber = 0
    #reportedCost = 0

    constructor(id: string, config: ClaudeThreadConfig, mode: ClaudeThreadMode, context: ClaudeThreadContext) {
        this.id = id
        this.#context = context
        this.#input = new AsyncQueue()
        this.#pending = new Map()
        this.#model = config.model
        this.#effort = config.effort
        this.#query = context.createQuery({prompt: this.#input, options: this.#options(config, mode)})
        void this.#pump()
    }

    get running(): boolean {return this.#running}
    get closed(): boolean {return this.#closed}
    get attached(): boolean {return isDefined(this.#client)}

    attach(client: ClaudeThreadClient): void {
        if (this.#client === client) {return}
        this.#failPending("The openDAW tab reconnected before the tool finished.")
        this.#client = client
    }

    detach(client: ClaudeThreadClient): void {
        if (this.#client !== client) {return}
        this.#client = undefined
        this.#failPending("The openDAW tab disconnected before the tool finished.")
    }

    async send(content: ReadonlyArray<ClaudeInputBlock>, model: string, effort: Nullable<string>): Promise<void> {
        if (this.#closed) {throw new Error("The Claude session has ended")}
        if (model !== this.#model) {
            await this.#query.setModel(model)
            this.#model = model
        }
        const level = effortLevel(effort)
        if (effort !== this.#effort && isDefined(level)) {
            await this.#query.applyFlagSettings({effortLevel: level})
            this.#effort = effort
        }
        this.#running = true
        this.#input.push(ClaudeThreadMessages.userMessage(content))
    }

    async interrupt(): Promise<void> {
        if (this.#closed) {return}
        await this.#query.interrupt()
    }

    resolveToolCall(callId: string, ok: boolean, content: ReadonlyArray<AgentToolContent>): boolean {
        const resolve = this.#pending.get(callId)
        if (!isDefined(resolve)) {return false}
        this.#pending.delete(callId)
        resolve(ClaudeThreadMessages.toolResult(ok, content))
        return true
    }

    close(): void {
        if (this.#closed) {return}
        this.#closed = true
        this.#input.close()
        this.#query.close()
        this.#failPending("The Claude session was closed.")
    }

    #options(config: ClaudeThreadConfig, mode: ClaudeThreadMode): Options {
        const namespaces = [...new Set(config.tools.map(spec => spec.namespace))]
        const mcpServers: Record<string, McpServerConfig> = Object.fromEntries(namespaces.map(namespace => [namespace,
            createSdkMcpServer({
                name: namespace, alwaysLoad: true,
                tools: config.tools.filter(spec => spec.namespace === namespace).map(spec => tool(spec.name,
                    spec.description, ClaudeToolSchema.toShape(spec.inputSchema), args => this.relay(namespace, spec.name, args)))
            })]))
        const toolNames = config.tools.map(spec => `mcp__${spec.namespace}__${spec.name}`)
        const effort = effortLevel(config.effort)
        const session: Options = mode.kind === "start" ? {sessionId: this.id}
            : mode.kind === "resume" ? {resume: this.id}
                : {resume: mode.from, forkSession: true, sessionId: this.id}
        return {
            ...session,
            model: config.model,
            ...(isDefined(effort) ? {effort} : {}),
            thinking: {type: "adaptive", display: "summarized"},
            systemPrompt: config.instructions,
            settingSources: [],
            cwd: this.#context.cwd,
            tools: [...BuiltinToolNames],
            allowedTools: [...BuiltinToolNames, ...namespaces.map(namespace => `mcp__${namespace}`)],
            permissionMode: "dontAsk",
            permissionPrompts: "none",
            mcpServers,
            strictMcpConfig: true,
            agents: ClaudeSubagents.definitions(toolNames),
            includePartialMessages: true,
            env: {...process.env, CLAUDE_AGENT_SDK_CLIENT_APP: "opendaw-studio", CLAUDE_CODE_ENABLE_TODO_TOOLS: "1"}
        }
    }

    // runs a tool in the attached tab, the handler behind each MCP tool
    relay(namespace: string, name: string, args: Record<string, unknown>): Promise<CallToolResult> {
        const client = this.#client
        if (!isDefined(client)) {return Promise.resolve(errorResult("The openDAW tab is not connected, the tool did not run."))}
        const json = ClaudeSdk.toJson(args)
        const callId = `${this.id}:${++this.#callNumber}`
        return new Promise(resolve => {
            this.#pending.set(callId, resolve)
            client.send(ClaudeProtocol.encode({
                type: "toolCall", threadId: this.id, callId, namespace, name, args: CodexJson.isJsonObject(json) ? json : {}
            }))
        })
    }

    #failPending(message: string): void {
        const pending = [...this.#pending.values()]
        this.#pending.clear()
        pending.forEach(resolve => resolve(errorResult(message)))
    }

    async #pump(): Promise<void> {
        const iterator = this.#query[Symbol.asyncIterator]()
        const next = () => iterator.next().then(
            (result): PumpStep => ({kind: "next", result}), (reason: unknown): PumpStep => ({kind: "failed", reason}))
        let step = await next()
        while (step.kind === "next" && step.result.done !== true) {
            this.#onMessage(step.result.value)
            step = await next()
        }
        const error = step.kind === "failed" ? CodexJson.errorMessage(step.reason) : null
        this.#running = false
        if (!this.#closed) {
            this.#closed = true
            this.#input.close()
        }
        this.#failPending("The Claude session ended.")
        this.#client?.send(ClaudeProtocol.encode({type: "threadClosed", threadId: this.id, error}))
        this.#context.onClosed(this)
    }

    #onMessage(message: SDKMessage): void {
        if (message.type === "result" && (message.queued_turn_count ?? 0) === 0) {this.#running = false}
        if (!ClaudeThreadMessages.forwarded(message)) {return}
        const sent = message.type === "result" ? {...message, turn_cost_usd: this.#turnCost(message.total_cost_usd)} : message
        this.#client?.send(JSON.stringify({type: "message", threadId: this.id, message: sent}))
    }

    #turnCost(total: number): number {
        const cost = ClaudeThreadMessages.turnCost(total, this.#reportedCost)
        this.#reportedCost = total
        return cost
    }
}
