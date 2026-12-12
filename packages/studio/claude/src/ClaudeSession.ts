import {isDefined, Nullable, Optional, tryCatch} from "@opendaw/lib-std"
import {AgentToolQueue, AgentToolResult, CodexContentGate, CodexJson, emitCodexTrace} from "@opendaw/studio-codex"
import type {
    AgentToolbox,
    AgentToolContent,
    CodexAccountState,
    CodexInputModality,
    CodexInitializeResponse,
    CodexLogin,
    CodexModel,
    CodexSessionEvent,
    CodexStartThreadOptions,
    CodexStartTurnOptions,
    CodexTurnAttachments,
    CodexThreadInfo,
    CodexTraceSink,
    JsonObject,
    JsonValue,
    Unsubscribe
} from "@opendaw/studio-codex"
import {ClaudeEventMapper} from "./ClaudeEvents"
import {
    CLAUDE_DEFAULT_MODEL,
    ClaudeInputBlock,
    ClaudeProbe,
    ClaudeProtocol,
    ClaudeRequest,
    ClaudeServerMessage,
    ClaudeThreadConfig,
    ClaudeToolSpec
} from "./ClaudeProtocol"
import {ClaudeTransport} from "./ClaudeTransport"

export type ClaudeSessionOptions = {
    readonly toolboxes: ReadonlyArray<AgentToolbox>
    readonly transport?: ClaudeTransport
    readonly developerInstructions?: string
    readonly traceSink?: CodexTraceSink
    readonly createId?: () => string
}

type PendingRequest = {readonly resolve: (value: JsonValue) => void, readonly reject: (error: Error) => void}

export const ClaudeLoginHint =
    "Claude uses this machine's Claude Code login: run `claude` in a terminal and /login (or set ANTHROPIC_API_KEY), then restart the dev server."

const InputModalities: ReadonlyArray<CodexInputModality> = ["text", "image"]

const missingAccount: CodexAccountState = {
    account: null, exists: false, accountType: null, authMode: null, email: null, planType: null, requiresOpenaiAuth: false
}

// The browser half of the Claude backend: same surface as CodexSession, tools run here, the SDK runs in the dev server.
export class ClaudeSession {
    readonly #transport: ClaudeTransport
    readonly #queue: AgentToolQueue
    #instructions: string
    readonly #traceSink: Optional<CodexTraceSink>
    readonly #createId: () => string
    readonly #listeners: Set<(event: CodexSessionEvent) => void>
    readonly #pending: Map<number, PendingRequest>
    #connected = false
    #requestNumber = 0
    #turnNumber = 0
    #threadId: Optional<string>
    #activeTurnId: Optional<string>
    #mapper: Optional<ClaudeEventMapper>
    #probe: Optional<ClaudeProbe>
    #model: string = CLAUDE_DEFAULT_MODEL

    constructor(options: ClaudeSessionOptions) {
        this.#transport = options.transport ?? ClaudeTransport.webSocket(ClaudeTransport.defaultUrl())
        this.#queue = new AgentToolQueue(options.toolboxes)
        this.#instructions = options.developerInstructions ?? ""
        this.#traceSink = options.traceSink
        this.#createId = options.createId ?? (() => crypto.randomUUID())
        this.#listeners = new Set()
        this.#pending = new Map()
    }

    get threadId(): Optional<string> {return this.#threadId}
    get activeTurnId(): Optional<string> {return this.#activeTurnId}

    subscribe(listener: (event: CodexSessionEvent) => void): Unsubscribe {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    async connect(): Promise<CodexInitializeResponse> {
        if (this.#connected) {return {}}
        this.#emit({type: "connectionChanged", state: "connecting"})
        const opened = await this.#transport.open({
            message: text => this.#onMessage(text),
            closed: reason => this.#onClosed(reason)
        }).then(() => null, (error: unknown) => CodexJson.asError(error))
        if (isDefined(opened)) {
            this.#emit({type: "connectionChanged", state: "disconnected"})
            throw opened
        }
        this.#connected = true
        this.#emit({type: "connectionChanged", state: "connected"})
        return {}
    }

    async disconnect(): Promise<void> {
        this.#release()
        this.#transport.close()
    }

    useInstructions(text: string): void {this.#instructions = text}

    async readAccount(): Promise<CodexAccountState> {
        const probe = await this.#runProbe()
        const {status, email, plan, hint} = probe.account
        if (status === "missing") {
            if (isDefined(hint)) {this.#emit({type: "error", error: hint})}
            return missingAccount
        }
        const type = status === "apiKey" ? "apiKey" : "claude"
        return {
            account: {type, email, planType: plan}, exists: true, accountType: type, authMode: status,
            email, planType: plan, requiresOpenaiAuth: false
        }
    }

    async listModels(): Promise<ReadonlyArray<CodexModel>> {
        const probe = this.#probe ?? await this.#runProbe()
        return probe.models.map(({value, displayName, description, efforts, isDefault}) => ({
            id: value, model: value, displayName, description, hidden: value === "default", isDefault,
            supportedReasoningEfforts: efforts.map(reasoningEffort => ({reasoningEffort, description: ""})),
            defaultReasoningEffort: efforts.includes("high") ? "high" : efforts.at(-1) ?? "",
            inputModalities: InputModalities
        }))
    }

    startChatGPTLogin(): Promise<CodexLogin> {return Promise.reject(new Error(ClaudeLoginHint))}

    logout(): Promise<void> {return Promise.reject(new Error("Log out of Claude Code in a terminal: claude /logout"))}

    async startThread(options: CodexStartThreadOptions = {}): Promise<CodexThreadInfo> {
        if (isDefined(options.model)) {this.#model = options.model}
        const threadId = this.#createId()
        await this.#request({type: "startThread", threadId, config: this.#config()})
        return this.#adopt(threadId, "threadStarted")
    }

    async resumeThread(threadId: string): Promise<CodexThreadInfo> {
        const result = await this.#request({type: "resumeThread", threadId, forkFrom: null, config: this.#config()})
        const info = this.#adopt(threadId, "threadResumed")
        if (CodexJson.isJsonObject(result) && result.running === true) {this.#beginTurn()}
        return info
    }

    async forkThread(threadId: string): Promise<CodexThreadInfo> {
        const forkId = this.#createId()
        await this.#request({type: "resumeThread", threadId: forkId, forkFrom: threadId, config: this.#config()})
        return this.#adopt(forkId, "threadStarted")
    }

    async closeThread(): Promise<void> {
        const threadId = this.#threadId
        this.#release()
        if (!isDefined(threadId)) {return}
        await this.#request({type: "closeThread", threadId}).then(() => undefined, () => undefined)
    }

    async startTurn(text: string, options: CodexStartTurnOptions = {}): Promise<string> {
        const threadId = this.#requireThread()
        const content = this.#content(text, options)
        if (isDefined(options.model)) {this.#model = options.model}
        const turnId = this.#beginTurn()
        const sent = await this.#request({
            type: "send", threadId, content, model: this.#model, effort: options.effort ?? null
        }).then(() => null, (error: unknown) => CodexJson.asError(error))
        if (isDefined(sent)) {
            if (this.#activeTurnId === turnId) {this.#activeTurnId = undefined}
            throw sent
        }
        return turnId
    }

    async steerTurn(text: string, attachments: CodexTurnAttachments = {},
                    expectedTurnId: string = this.#activeTurnId ?? ""): Promise<string> {
        const threadId = this.#requireThread()
        if (expectedTurnId.length === 0) {throw new Error("An active turn id is required to steer a turn")}
        await this.#request({type: "send", threadId, content: this.#content(text, attachments), model: this.#model, effort: null})
        return expectedTurnId
    }

    async interruptTurn(turnId: string = this.#activeTurnId ?? ""): Promise<void> {
        const threadId = this.#requireThread()
        if (turnId.length === 0) {throw new Error("An active turn id is required to interrupt a turn")}
        this.#mapper?.markInterrupted()
        await this.#request({type: "interrupt", threadId})
        if (this.#activeTurnId === turnId) {this.#activeTurnId = undefined}
    }

    #config(): ClaudeThreadConfig {
        const tools: ReadonlyArray<ClaudeToolSpec> = this.#queue.toolboxes.flatMap(({namespace, tools}) =>
            tools.filter(tool => CodexContentGate.fits(tool, InputModalities))
                .map(tool => ({namespace, name: tool.name, description: tool.description,
                    inputSchema: CodexContentGate.schemaFor(tool, InputModalities)})))
        return {model: this.#model, effort: null, instructions: this.#instructions, tools}
    }

    #content(text: string, {images = [], audio = []}: CodexTurnAttachments): ReadonlyArray<ClaudeInputBlock> {
        if (audio.length > 0) {throw new Error("Claude does not accept audio. Pick a model that does to send audio files.")}
        const blocks: Array<ClaudeInputBlock> = images.flatMap(url => ClaudeProtocol.dataUrlImage(url).match({
            none: (): ReadonlyArray<ClaudeInputBlock> => [],
            some: ({mediaType, data}): ReadonlyArray<ClaudeInputBlock> => [{type: "image", mediaType, data}]
        }))
        if (text.length > 0 || blocks.length === 0) {blocks.push({type: "text", text})}
        return blocks
    }

    #requireThread(): string {
        if (!isDefined(this.#threadId)) {throw new Error("Start or resume a thread before starting a turn")}
        return this.#threadId
    }

    #adopt(threadId: string, type: "threadStarted" | "threadResumed"): CodexThreadInfo {
        this.#threadId = threadId
        this.#mapper = new ClaudeEventMapper(threadId)
        const thread: CodexThreadInfo = {threadId, sessionId: threadId}
        this.#emit({type, thread})
        return thread
    }

    #beginTurn(): string {
        const threadId = this.#requireThread()
        const turnId = `turn-${++this.#turnNumber}`
        this.#mapper?.beginTurn(turnId)
        this.#activeTurnId = turnId
        this.#emit({type: "turnStarted", threadId, turnId})
        return turnId
    }

    #release(): void {
        this.#threadId = undefined
        this.#activeTurnId = undefined
        this.#mapper = undefined
    }

    async #runProbe(): Promise<ClaudeProbe> {
        const result = await this.#request({type: "probe"})
        const probe = ClaudeProtocol.probe(result).unwrap("Unexpected probe response from the Claude agent")
        this.#probe = probe
        return probe
    }

    #request(request: ClaudeRequest): Promise<JsonValue> {
        if (!this.#connected) {return Promise.reject(new Error("The Claude agent is not connected"))}
        const id = ++this.#requestNumber
        return new Promise((resolve, reject) => {
            this.#pending.set(id, {resolve, reject})
            this.#transport.send(ClaudeProtocol.encode({type: "request", id, request}))
        })
    }

    #onMessage(text: string): void {
        ClaudeProtocol.decodeServer(text).ifSome(message => {
            const handled = tryCatch(() => this.#dispatch(message))
            if (handled.status === "failure") {this.#emit({type: "error", error: CodexJson.errorMessage(handled.error)})}
        })
    }

    #dispatch(message: ClaudeServerMessage): void {
        switch (message.type) {
            case "response": {
                const pending = this.#pending.get(message.id)
                if (!isDefined(pending)) {return}
                this.#pending.delete(message.id)
                if (message.ok) {pending.resolve(message.result)} else {pending.reject(new Error(message.error))}
                return
            }
            case "message": {
                if (message.threadId !== this.#threadId) {return}
                this.#mapper?.map(message.message).forEach(event => {
                    if (event.type === "turnCompleted" && this.#activeTurnId === event.turnId) {this.#activeTurnId = undefined}
                    this.#emit(event)
                })
                return
            }
            case "toolCall":
                void this.#runTool(message.callId, message.namespace, message.name, message.args, message.threadId)
                return
            case "threadClosed":
                this.#onThreadClosed(message.threadId, message.error)
                return
        }
    }

    #onThreadClosed(threadId: string, error: Nullable<string>): void {
        if (threadId !== this.#threadId) {return}
        const turnId = this.#activeTurnId
        this.#release()
        if (isDefined(turnId)) {
            this.#emit({type: "turnCompleted", threadId, turnId, status: "failed", error: error ?? "The Claude session ended"})
        } else if (isDefined(error)) {
            this.#emit({type: "error", error})
        }
    }

    async #runTool(callId: string, namespace: string, name: string, args: JsonObject, threadId: string): Promise<void> {
        const tool = this.#queue.find(namespace, name)
        emitCodexTrace(this.#traceSink, {layer: "tool", phase: "tool-start", direction: "incoming", threadId, namespace, tool: name, payload: args})
        const result = await this.#queue.schedule(this.#queue.isConcurrent(tool, args), () => isDefined(tool)
            ? AgentToolQueue.run(tool, args)
            : Promise.resolve(AgentToolResult.failure(`Unknown tool '${namespace}.${name}'`)))
        const content: ReadonlyArray<AgentToolContent> = result.content
        emitCodexTrace(this.#traceSink, {layer: "tool", phase: "tool-complete", direction: "outgoing", threadId, namespace, tool: name})
        this.#transport.send(ClaudeProtocol.encode({type: "toolResult", callId, ok: result.ok, content}))
    }

    #onClosed(reason: Nullable<string>): void {
        const wasConnected = this.#connected
        this.#connected = false
        const pending = [...this.#pending.values()]
        this.#pending.clear()
        pending.forEach(({reject}) => reject(new Error("The Claude agent disconnected")))
        this.#release()
        if (!wasConnected) {return}
        this.#emit({type: "connectionChanged", state: "disconnected"})
        this.#emit({type: "disconnected", error: reason})
    }

    #emit(event: CodexSessionEvent): void {
        emitCodexTrace(this.#traceSink, {layer: "session", phase: event.type === "error" ? "error" : "state", payload: event})
        this.#listeners.forEach(listener => tryCatch(() => listener(event)))
    }
}
