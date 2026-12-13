import {AgentToolQueue} from "./AgentToolQueue"
import {Exec, isDefined, Option, Terminable} from "@opendaw/lib-std"
import {
    AgentJson,
    type AgentTool,
    type AgentToolContent,
    type ToolProgress,
    type JsonObject
} from "@/agent/AgentTool"
import type {StudioService} from "@/service/StudioService"
import {AgentToolboxes} from "@/agent/AgentToolboxes"
import {AgentRoom} from "@/agent/AgentRoom"

// our toolset for an outside agent over upstream's MCP relay
export class AgentMcp {
    static readonly HearsOnly = "GPT-6.3 Astra supports audio. Forward audio blocks with audio(block) in Codex. Other clients need audio input."

    static failure(text: string): AgentMcp.Result {return {content: [{type: "inputText", text}], isError: true}}

    static #describe(tool: AgentTool): AgentMcp.Tool {
        const hears = tool.requires?.includes("audio") ?? false
        const options = Object.entries(tool.requiresFor ?? {})
            .flatMap(([property, inputs]) => inputs.includes("audio") ? [`'${property}'`] : [])
        const note = hears ? ` ${AgentMcp.HearsOnly}`
            : options.length > 0 ? ` The ${options.join(", ")} option: ${AgentMcp.HearsOnly}` : ""
        return {
            name: tool.name,
            description: `${tool.description}${note}`,
            inputSchema: tool.inputSchema
        }
    }

    readonly #service: StudioService

    #queue: Option<AgentToolQueue> = Option.None
    #room: Option<AgentRoom> = Option.None

    constructor(service: StudioService) {this.#service = service}

    observeRoom(changed: Exec): Terminable {return this.#service.chatService.subscribe(changed)}

    async agent(): Promise<AgentMcp.Agent> {
        const instructions = await AgentToolboxes.developerInstructions()
        const tools = this.#tools().map(tool => AgentMcp.#describe(tool))
        return {instructions: this.#service.chatService.nonEmpty()
            ? `${instructions}\n${AgentRoom.Instructions}` : instructions, tools}
    }

    async call(name: string, args: unknown, outer?: AbortSignal, progress?: ToolProgress): Promise<AgentMcp.Result> {
        const tool = this.#tools().find(candidate => candidate.name === name)
        if (!isDefined(tool)) {return AgentMcp.failure(`Unknown tool ${name}`)}
        const input: JsonObject = AgentJson.isJsonObject(args) ? args : {}
        const limit = AbortSignal.timeout(50_000)
        const changed = new AbortController()
        const original = this.#service.optProject.unwrapOrNull()
        const watch = this.#service.projectProfileService.subscribe(() => {
            if (original !== this.#service.optProject.unwrapOrNull()) {changed.abort(new Error("The open project changed"))}
        })
        const signal = AbortSignal.any(isDefined(outer) ? [outer, limit, changed.signal] : [limit, changed.signal])
        const result = await this.#queueOf().dispatch(tool, input, signal, progress).finally(() => watch.terminate())
        if (outer?.aborted || this.#service.chatService.isEmpty()) {return {content: result.content, isError: !result.ok}}
        const content = this.#roomOf().digest()
            .mapOr(text => [...result.content, {type: "inputText" as const, text}], result.content)
        return {content, isError: !result.ok}
    }

    #tools(): ReadonlyArray<AgentTool> {
        const {tools} = this.#queueOf()
        return this.#service.chatService.nonEmpty() ? [...tools, this.#roomOf().chat] : tools
    }

    // created on first use: the service is still being constructed when it creates this
    #roomOf(): AgentRoom {
        if (this.#room.isEmpty()) {this.#room = Option.wrap(new AgentRoom(this.#service))}
        return this.#room.unwrap("room")
    }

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
