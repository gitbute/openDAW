import {tmpdir} from "node:os"
import {join} from "node:path"
import {afterEach, beforeEach, describe, expect, it} from "vitest"
import type {Options, SDKMessage, SDKUserMessage} from "@anthropic-ai/claude-agent-sdk"
import {isDefined, Optional} from "@opendaw/lib-std"
import {AgentToolResult} from "@opendaw/studio-codex"
import type {AgentToolbox, CodexSessionEvent} from "@opendaw/studio-codex"
import {ClaudeSession} from "./ClaudeSession"
import type {ClaudeTransport, ClaudeTransportHandlers} from "./ClaudeTransport"
import {AsyncQueue} from "./server/AsyncQueue"
import {ClaudeAgentHub} from "./server/ClaudeAgentHub"
import type {ClaudeConnection} from "./server/ClaudeAgentHub"
import type {ClaudeQuery, ClaudeQueryFactory} from "./server/ClaudeSdk"

const PixelPng = "data:image/png;base64,iVBORw0KGgo="

const settle = () => new Promise(resolve => setTimeout(resolve, 10))

type Captured = {readonly prompt: AsyncIterable<SDKUserMessage>, readonly options: Options}

const fakeQueries = () => {
    const captured: Array<Captured> = []
    const factory: ClaudeQueryFactory = ({prompt, options}): ClaudeQuery => {
        captured.push({prompt, options})
        const output = new AsyncQueue<SDKMessage>()
        return {
            [Symbol.asyncIterator]: () => output[Symbol.asyncIterator](),
            interrupt: async () => undefined,
            setModel: async () => undefined,
            applyFlagSettings: async () => undefined,
            close: () => output.close(),
            accountInfo: async () => ({email: "producer@example.com", subscriptionType: "max", apiKeySource: "none"}),
            supportedModels: async () => [{value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "", supportedEffortLevels: ["low", "high"]}]
        }
    }
    return {captured, factory}
}

type Link = {readonly transport: ClaudeTransport, drop(): void}

const link = (hub: ClaudeAgentHub): Link => {
    let connection: Optional<ClaudeConnection> = undefined
    let handlers: Optional<ClaudeTransportHandlers> = undefined
    return {
        transport: {
            open: next => {
                handlers = next
                connection = hub.connect({send: text => setTimeout(() => next.message(text), 0), close: () => next.closed(null)})
                return Promise.resolve()
            },
            send: text => setTimeout(() => connection?.receive(text), 0),
            close: () => connection?.closed()
        },
        drop: () => {
            connection?.closed()
            handlers?.closed("dropped")
        }
    }
}

describe("Claude tool relay", () => {
    let release: () => void = () => {}
    const seen: Array<string> = []
    const toolbox: AgentToolbox = {
        namespace: "daw", description: "test",
        tools: [{
            name: "inspect", description: "Inspect", concurrent: true,
            inputSchema: {type: "object", properties: {focus: {type: "string"}}, additionalProperties: false},
            execute: async args => {
                seen.push(JSON.stringify(args))
                return AgentToolResult.withImages(AgentToolResult.text("two tracks"), [PixelPng])
            }
        }, {
            name: "slow", description: "Slow", inputSchema: {type: "object", properties: {}},
            execute: () => new Promise(resolve => {release = () => resolve(AgentToolResult.text("late"))})
        }]
    }
    let queries: ReturnType<typeof fakeQueries>
    let hub: ClaudeAgentHub
    beforeEach(() => {
        seen.length = 0
        queries = fakeQueries()
        hub = new ClaudeAgentHub({
            createQuery: queries.factory, sessionExists: async () => true, cwd: join(tmpdir(), "opendaw-claude-relay-test")
        })
    })
    afterEach(() => hub.dispose())

    const open = async (connection: Link, threadId?: string) => {
        const session = new ClaudeSession({
            toolboxes: [toolbox], transport: connection.transport, developerInstructions: "Be a producer.",
            createId: () => "thread-1"
        })
        const events: Array<CodexSessionEvent> = []
        session.subscribe(event => events.push(event))
        await session.connect()
        if (isDefined(threadId)) {await session.resumeThread(threadId)} else {await session.startThread({model: "claude-haiku-5-5"})}
        return {session, events}
    }

    it("probes the account and pins the default model", async () => {
        const {session} = await open(link(hub))
        expect((await session.readAccount()).email).toBe("producer@example.com")
        const models = await session.listModels()
        expect(models.map(model => [model.model, model.isDefault])).toEqual([["claude-opus-5-5", true], ["opus", false]])
    })

    it("probes once more after a cold start failure and never caches a missing account", async () => {
        const failures = {left: 1, calls: 0}
        const flaky: ClaudeQueryFactory = request => {
            const query = queries.factory(request)
            return {
                ...query,
                accountInfo: async () => {
                    failures.calls++
                    if (failures.left-- > 0) {throw new Error("Claude Code did not answer the initialize request")}
                    return query.accountInfo()
                }
            }
        }
        const coldHub = new ClaudeAgentHub({createQuery: flaky, sessionExists: async () => true, cwd: join(tmpdir(), "opendaw-claude-cold-test")})
        const session = new ClaudeSession({toolboxes: [toolbox], transport: link(coldHub).transport})
        await session.connect()
        expect((await session.readAccount()).email).toBe("producer@example.com")
        expect(failures.calls).toBe(2)
        failures.left = 2
        coldHub.dispose()
        const missingHub = new ClaudeAgentHub({createQuery: flaky, sessionExists: async () => true, cwd: join(tmpdir(), "opendaw-claude-cold-test")})
        const retried = new ClaudeSession({toolboxes: [toolbox], transport: link(missingHub).transport})
        await retried.connect()
        expect((await retried.readAccount()).exists).toBe(false)
        expect(failures.calls).toBe(4)
        expect((await retried.readAccount()).email).toBe("producer@example.com")
        expect(failures.calls).toBe(5)
        missingHub.dispose()
    })

    it("uses the instructions given before the thread starts", async () => {
        const session = new ClaudeSession({
            toolboxes: [toolbox], transport: link(hub).transport, developerInstructions: "Old.", createId: () => "thread-2"
        })
        await session.connect()
        session.useInstructions("Producer with the whole catalogue.")
        await session.startThread({model: "claude-haiku-5-5"})
        expect(queries.captured.at(-1)?.options.systemPrompt).toBe("Producer with the whole catalogue.")
    })

    it("starts the SDK session with our tools, prompt and permissions", async () => {
        await open(link(hub))
        const [{options}] = queries.captured
        expect(options).toMatchObject({
            sessionId: "thread-1", model: "claude-haiku-5-5", systemPrompt: "Be a producer.", settingSources: [],
            tools: ["WebSearch", "WebFetch", "Agent", "SendMessage", "ListAgents", "TaskStop",
                "TaskCreate", "TaskGet", "TaskList", "TaskUpdate"],
            permissionMode: "dontAsk", strictMcpConfig: true,
            includePartialMessages: true
        })
        expect(options.allowedTools).toContain("mcp__daw")
        expect(Object.keys(options.mcpServers ?? {})).toEqual(["daw"])
        expect(options.agents?.["sound-design"]?.tools).toContain("mcp__daw__inspect")
        expect(options.agents?.["sound-design"]?.tools).toContain("SendMessage")
        expect(options.agents?.["sound-design"]?.tools).toContain("TaskUpdate")
        expect(options.agents?.["sound-design"]?.tools).not.toContain("Agent")
        expect(options.env?.CLAUDE_CODE_ENABLE_TODO_TOOLS).toBe("1")
    })

    it("relays a tool call to the tab and converts text and images", async () => {
        await open(link(hub))
        const result = await hub.thread("thread-1")?.relay("daw", "inspect", {focus: "drums"})
        expect(seen).toEqual(["{\"focus\":\"drums\"}"])
        expect(result).toEqual({
            isError: false,
            content: [{type: "text", text: "two tracks"}, {type: "image", data: "iVBORw0KGgo=", mimeType: "image/png"}]
        })
        const unknown = await hub.thread("thread-1")?.relay("daw", "missing", {})
        expect(unknown?.isError).toBe(true)
    })

    it("fails a pending call cleanly when the tab disconnects, keeps the session for a reconnect", async () => {
        const first = link(hub)
        const {events} = await open(first)
        const pending = hub.thread("thread-1")?.relay("daw", "slow", {})
        await settle()
        first.drop()
        const failed = await pending
        expect(failed?.isError).toBe(true)
        expect(JSON.stringify(failed?.content)).toContain("disconnected")
        expect(events.some(event => event.type === "disconnected")).toBe(true)
        const detached = await hub.thread("thread-1")?.relay("daw", "inspect", {})
        expect(JSON.stringify(detached?.content)).toContain("not connected")
        release()
        const second = await open(link(hub), "thread-1")
        expect(queries.captured.length).toBe(1)
        expect(second.events.some(event => event.type === "threadResumed")).toBe(true)
        const again = await hub.thread("thread-1")?.relay("daw", "inspect", {})
        expect(again?.isError).toBe(false)
    })

    it("streams user turns with images into the SDK input", async () => {
        const {session, events} = await open(link(hub))
        const turnId = await session.startTurn("make a beat", {model: "claude-haiku-5-5", effort: "low", images: [PixelPng]})
        expect(events.some(event => event.type === "turnStarted" && event.turnId === turnId)).toBe(true)
        const iterator = queries.captured[0].prompt[Symbol.asyncIterator]()
        const next = await iterator.next()
        expect(next.value?.message).toEqual({
            role: "user",
            content: [
                {type: "image", source: {type: "base64", media_type: "image/png", data: "iVBORw0KGgo="}},
                {type: "text", text: "make a beat"}
            ]
        })
    })

    it("refuses audio attachments without starting a turn", async () => {
        const {session, events} = await open(link(hub))
        await expect(session.startTurn("hear this", {audio: ["data:audio/wav;base64,UklGRg=="]})).rejects.toThrow(/does not accept audio/)
        expect(events.some(event => event.type === "turnStarted")).toBe(false)
        expect(session.activeTurnId).toBeUndefined()
    })
})
