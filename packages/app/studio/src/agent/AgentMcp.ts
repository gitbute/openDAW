import {isDefined, Option} from "@opendaw/lib-std"
import {
    AgentToolQueue,
    CodexJson,
    type AgentTool,
    type AgentToolContent,
    type JsonObject,
    type JsonValue
} from "@opendaw/studio-codex"
import type {StudioService} from "@/service/StudioService"
import {AgentToolboxes} from "@/agent/AgentToolboxes"
import {AudioClip} from "@/agent/listen/AudioClip"

// our toolset for an outside agent over upstream's MCP relay
export class AgentMcp {
    static readonly HearsOnly = "Only if you can hear audio input (for example GPT-6.3 Astra); otherwise measure with listen."
    // upstream's tools that stay: the task wrapper
    static readonly UpstreamTools: ReadonlyArray<string> = ["begin_task", "end_task"]

    static failure(text: string): AgentMcp.Result {return {content: [{type: "inputText", text}], isError: true}}

    // the Codex code-cell wording does not apply, MCP clients get images and audio as content blocks
    static #plain(text: string): string {return text.split(` ${AudioClip.CodeCell}`).join("")}

    static #plainJson(value: JsonValue): JsonValue {
        if (typeof value === "string") {return AgentMcp.#plain(value)}
        if (Array.isArray(value)) {return value.map(entry => AgentMcp.#plainJson(entry))}
        if (CodexJson.isJsonObject(value)) {
            return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, AgentMcp.#plainJson(entry)]))
        }
        return value
    }

    static #describe(tool: AgentTool): AgentMcp.Tool {
        const hears = tool.requires?.includes("audio") ?? false
        const options = Object.entries(tool.requiresFor ?? {})
            .flatMap(([property, inputs]) => inputs.includes("audio") ? [`'${property}'`] : [])
        const schema = AgentMcp.#plainJson(tool.inputSchema)
        const note = hears ? ` ${AgentMcp.HearsOnly}`
            : options.length > 0 ? ` The ${options.join(", ")} option: ${AgentMcp.HearsOnly}` : ""
        return {
            name: tool.name,
            description: `${AgentMcp.#plain(tool.description)}${note}`,
            inputSchema: CodexJson.isJsonObject(schema) ? schema : tool.inputSchema
        }
    }

    readonly #service: StudioService
    #queue: Option<AgentToolQueue> = Option.None

    constructor(service: StudioService) {this.#service = service}

    async agent(upstream: ReadonlyArray<AgentMcp.Tool>): Promise<AgentMcp.Agent> {
        const instructions = await AgentToolboxes.developerInstructions(this.#service, "mcp")
        const ours = this.#tools().map(tool => AgentMcp.#describe(tool))
        const kept = upstream.filter(tool => AgentMcp.UpstreamTools.includes(tool.name))
        return {instructions, tools: [...kept, ...ours]}
    }

    has(name: string): boolean {return this.#tools().some(tool => tool.name === name)}

    async call(name: string, args: unknown): Promise<AgentMcp.Result> {
        const tool = this.#tools().find(candidate => candidate.name === name)
        if (!isDefined(tool)) {return AgentMcp.failure(`Unknown tool ${name}`)}
        const parsed: JsonValue = JSON.parse(JSON.stringify(args ?? {}))
        const input: JsonObject = CodexJson.isJsonObject(parsed) ? parsed : {}
        const queue = this.#queueOf()
        const result = await queue.schedule(queue.isConcurrent(tool, input), () => AgentToolQueue.run(tool, input))
        return {content: result.content, isError: !result.ok}
    }

    #tools(): ReadonlyArray<AgentTool> {return this.#queueOf().toolboxes.flatMap(toolbox => toolbox.tools)}

    #queueOf(): AgentToolQueue {
        if (this.#queue.isEmpty()) {
            const service = this.#service
            this.#queue = Option.wrap(new AgentToolQueue(AgentToolboxes.create(service,
                () => service.optProject.unwrap("No project is open in the studio, ask the user to open one"))))
        }
        return this.#queue.unwrap("queue")
    }
}

export namespace AgentMcp {
    export type Tool = {
        readonly name: string
        readonly description: string
        readonly inputSchema: Readonly<Record<string, unknown>>
    }
    export type Result = {readonly content: ReadonlyArray<AgentToolContent>, readonly isError: boolean}
    export type Agent = {readonly instructions: string, readonly tools: ReadonlyArray<Tool>}
}
