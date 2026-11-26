import {getSessionInfo, query} from "@anthropic-ai/claude-agent-sdk"
import type {SDKUserMessage} from "@anthropic-ai/claude-agent-sdk"
import {isDefined, Optional} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {JsonValue} from "@opendaw/studio-codex"
import {tmpdir} from "node:os"
import {join} from "node:path"
import {mkdirSync} from "node:fs"
import {ClaudeProbe, ClaudeProtocol, ClaudeRequest, ClaudeThreadConfig} from "../ClaudeProtocol"
import {AsyncQueue} from "./AsyncQueue"
import {ClaudeQueryFactory, ClaudeSdk} from "./ClaudeSdk"
import {ClaudeThread, ClaudeThreadClient, ClaudeThreadMode} from "./ClaudeThread"

export type ClaudeSocket = {
    send(text: string): void
    close(): void
}

export type ClaudeConnection = {
    receive(text: string): void
    closed(): void
}

export type ClaudeAgentHubOptions = {
    readonly createQuery?: ClaudeQueryFactory
    readonly sessionExists?: (sessionId: string, cwd: string) => Promise<boolean>
    readonly cwd?: string
    readonly idleMillis?: number
    readonly probeMillis?: number
}

const DefaultIdleMillis = 30 * 60 * 1000
const DefaultProbeMillis = 60 * 1000

const defaultCwd = (): string => join(tmpdir(), "opendaw-claude-agent")

const drain = async (messages: AsyncIterable<unknown>): Promise<void> => {
    const iterator = messages[Symbol.asyncIterator]()
    let more = true
    while (more) {more = await iterator.next().then(result => result.done !== true, () => false)}
}

// Owns the Agent SDK sessions. They outlive tab connections, so a reloaded tab can attach again.
export class ClaudeAgentHub {
    readonly #createQuery: ClaudeQueryFactory
    readonly #sessionExists: (sessionId: string, cwd: string) => Promise<boolean>
    readonly #cwd: string
    readonly #idleMillis: number
    readonly #probeMillis: number
    readonly #threads: Map<string, ClaudeThread>
    readonly #idleTimers: Map<string, ReturnType<typeof setTimeout>>
    #probe: Optional<{readonly time: number, readonly result: Promise<ClaudeProbe>}>

    constructor(options: ClaudeAgentHubOptions = {}) {
        this.#createQuery = options.createQuery ?? query
        this.#sessionExists = options.sessionExists
            ?? ((sessionId, cwd) => getSessionInfo(sessionId, {dir: cwd}).then(info => isDefined(info)))
        this.#cwd = options.cwd ?? defaultCwd()
        this.#idleMillis = options.idleMillis ?? DefaultIdleMillis
        this.#probeMillis = options.probeMillis ?? DefaultProbeMillis
        this.#threads = new Map()
        this.#idleTimers = new Map()
    }

    get threadCount(): number {return this.#threads.size}

    thread(threadId: string): Optional<ClaudeThread> {return this.#threads.get(threadId)}

    connect(socket: ClaudeSocket): ClaudeConnection {
        const client: ClaudeThreadClient = {send: text => socket.send(text)}
        return {
            receive: text => this.#receive(client, text),
            closed: () => this.#threads.forEach(thread => {
                thread.detach(client)
                this.#scheduleIdle(thread)
            })
        }
    }

    dispose(): void {
        this.#idleTimers.forEach(timer => clearTimeout(timer))
        this.#idleTimers.clear()
        this.#threads.forEach(thread => thread.close())
        this.#threads.clear()
    }

    #receive(client: ClaudeThreadClient, text: string): void {
        ClaudeProtocol.decodeClient(text).ifSome(message => {
            if (message.type === "toolResult") {
                const threadId = message.callId.slice(0, message.callId.lastIndexOf(":"))
                this.#threads.get(threadId)?.resolveToolCall(message.callId, message.ok, message.content)
                return
            }
            const {id} = message
            this.#handle(client, message.request).then(
                result => client.send(ClaudeProtocol.encode({type: "response", id, ok: true, result})),
                error => client.send(ClaudeProtocol.encode({type: "response", id, ok: false, error: CodexJson.errorMessage(error)})))
        })
    }

    async #handle(client: ClaudeThreadClient, request: ClaudeRequest): Promise<JsonValue> {
        switch (request.type) {
            case "probe":
                return ClaudeSdk.toJson(await this.#runProbe())
            case "startThread":
                this.#open(client, request.threadId, request.config, {kind: "start"})
                return {threadId: request.threadId, running: false}
            case "resumeThread": {
                const {threadId, forkFrom, config} = request
                if (isDefined(forkFrom)) {
                    if (!await this.#sessionExists(forkFrom, this.#cwd)) {throw new Error(`Claude session ${forkFrom} not found`)}
                    this.#open(client, threadId, config, {kind: "fork", from: forkFrom})
                    return {threadId, running: false}
                }
                const live = this.#threads.get(threadId)
                if (isDefined(live) && !live.closed) {
                    this.#attach(client, live)
                    return {threadId, running: live.running}
                }
                if (!await this.#sessionExists(threadId, this.#cwd)) {throw new Error(`Claude session ${threadId} not found`)}
                this.#open(client, threadId, config, {kind: "resume"})
                return {threadId, running: false}
            }
            case "send":
                await this.#thread(request.threadId).send(request.content, request.model, request.effort)
                return null
            case "interrupt":
                await this.#thread(request.threadId).interrupt()
                return null
            case "closeThread":
                this.#threads.get(request.threadId)?.close()
                return null
        }
    }

    #thread(threadId: string): ClaudeThread {
        const thread = this.#threads.get(threadId)
        if (!isDefined(thread) || thread.closed) {throw new Error(`No running Claude session ${threadId}`)}
        return thread
    }

    #open(client: ClaudeThreadClient, threadId: string, config: ClaudeThreadConfig, mode: ClaudeThreadMode): void {
        this.#threads.get(threadId)?.close()
        mkdirSync(this.#cwd, {recursive: true})
        const thread = new ClaudeThread(threadId, config, mode, {
            createQuery: this.#createQuery, cwd: this.#cwd,
            onClosed: closed => {
                if (this.#threads.get(closed.id) === closed) {this.#threads.delete(closed.id)}
                this.#clearIdle(closed.id)
            }
        })
        this.#threads.set(threadId, thread)
        this.#attach(client, thread)
    }

    #attach(client: ClaudeThreadClient, thread: ClaudeThread): void {
        this.#clearIdle(thread.id)
        thread.attach(client)
    }

    #scheduleIdle(thread: ClaudeThread): void {
        if (thread.attached || thread.closed) {return}
        this.#clearIdle(thread.id)
        this.#idleTimers.set(thread.id, setTimeout(() => {
            this.#idleTimers.delete(thread.id)
            if (thread.attached) {return}
            if (thread.running) {
                this.#scheduleIdle(thread)
                return
            }
            thread.close()
        }, this.#idleMillis))
    }

    #clearIdle(threadId: string): void {
        const timer = this.#idleTimers.get(threadId)
        if (isDefined(timer)) {clearTimeout(timer)}
        this.#idleTimers.delete(threadId)
    }

    // a cold Claude Code start can fail the first probe, so a missing account is probed once more and never cached
    #runProbe(): Promise<ClaudeProbe> {
        const cached = this.#probe
        if (isDefined(cached) && Date.now() - cached.time < this.#probeMillis) {return cached.result}
        const result = this.#probeOnce().then(probe => probe.account.status === "missing" ? this.#probeOnce() : probe)
        this.#probe = {time: Date.now(), result}
        const forget = () => {if (this.#probe?.result === result) {this.#probe = undefined}}
        result.then(probe => {if (probe.account.status === "missing") {forget()}}, forget)
        return result
    }

    async #probeOnce(): Promise<ClaudeProbe> {
        mkdirSync(this.#cwd, {recursive: true})
        const input = new AsyncQueue<SDKUserMessage>()
        const probe = this.#createQuery({
            prompt: input,
            options: {cwd: this.#cwd, settingSources: [], tools: [], persistSession: false, permissionMode: "dontAsk"}
        })
        const drained = drain(probe)
        const settled = await Promise.all([probe.accountInfo(), probe.supportedModels()]).then(
            ([info, models]): ClaudeProbe => ({account: ClaudeSdk.account(info), models: ClaudeSdk.models(models)}),
            (error: unknown): ClaudeProbe => ({
                account: {
                    status: "missing", email: null, plan: null, source: null,
                    hint: `${CodexJson.errorMessage(error)}. ${ClaudeSdk.MissingAuthHint}`
                },
                models: []
            }))
        input.close()
        probe.close()
        await drained
        return settled
    }
}
