// Live smoke: `npx vite-node scripts/smoke.ts [model] [recordFile]` drives the hub with a fake tab (uses the Claude login).
import {writeFileSync} from "node:fs"
import {AgentToolResult} from "@opendaw/studio-codex"
import type {AgentToolbox, CodexSessionEvent} from "@opendaw/studio-codex"
import {ClaudeSession} from "../src/ClaudeSession"
import type {ClaudeTransport} from "../src/ClaudeTransport"
import {ClaudeAgentHub} from "../src/server/ClaudeAgentHub"
import type {ClaudeConnection} from "../src/server/ClaudeAgentHub"
import {Optional} from "@opendaw/lib-std"

const model = process.argv[2] ?? "claude-haiku-5-5"
const recordFile = process.argv[3]
const PixelPng = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="

const recorded: Array<unknown> = []
const hub = new ClaudeAgentHub()
const transport = (): ClaudeTransport => {
    let connection: Optional<ClaudeConnection> = undefined
    return {
        open: handlers => {
            connection = hub.connect({
                send: text => {
                    recorded.push(JSON.parse(text))
                    setTimeout(() => handlers.message(text), 0)
                },
                close: () => handlers.closed(null)
            })
            return Promise.resolve()
        },
        send: text => setTimeout(() => connection?.receive(text), 0),
        close: () => connection?.closed()
    }
}

const toolbox: AgentToolbox = {
    namespace: "daw",
    description: "Smoke tools",
    tools: [{
        name: "inspect_project",
        description: "Inspect the open project: tempo, tracks, devices. Returns a summary and a picture.",
        inputSchema: {
            type: "object",
            properties: {focus: {type: "string", description: "Optional focus"}},
            additionalProperties: false
        },
        concurrent: true,
        execute: async () => AgentToolResult.withImages(AgentToolResult.json({
            name: "Smoke Song", bpm: 92, tracks: [{name: "Drums", device: "Playfield"}, {name: "Bass", device: "Vaporisateur"}]
        }), [PixelPng])
    }]
}

const session = new ClaudeSession({toolboxes: [toolbox], transport: transport(), developerInstructions: "You are a music producer agent inside openDAW. Be brief."})
const events: Array<CodexSessionEvent> = []
const done = new Promise<void>(resolve => session.subscribe(event => {
    events.push(event)
    if (event.type === "agentTextDelta") {process.stdout.write(event.text)}
    if (event.type === "itemStarted" || event.type === "itemCompleted") {console.log(`\n[${event.type}]`, JSON.stringify(event.item).slice(0, 300))}
    if (event.type === "usage") {console.log("\n[usage]", event.usage)}
    if (event.type === "error") {console.log("\n[error]", event.error)}
    if (event.type === "turnCompleted") {
        console.log("\n[turnCompleted]", event.status, event.error)
        resolve()
    }
}))

await session.connect()
console.log("account", await session.readAccount())
console.log("models", (await session.listModels()).map(entry => `${entry.model} (${entry.supportedReasoningEfforts.map(effort => effort.reasoningEffort).join(",")})`))
await session.startThread({model})
await session.startTurn("call inspect_project and summarize in one sentence", {model, effort: "low"})
await done
if (typeof recordFile === "string") {writeFileSync(recordFile, JSON.stringify(recorded, null, 1))}
await session.closeThread()
hub.dispose()
process.exit(0)
