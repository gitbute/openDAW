import {isDefined} from "@opendaw/lib-std"
import type {AgentMcp} from "./AgentMcp"
import {AgentJson, AgentToolResult, type AgentTool, type ToolProgress} from "./AgentTool"
import type {AgentToolboxes} from "./AgentToolboxes"
import {AgentToolQueue} from "./AgentToolQueue"
import {LegacyToolCalls} from "./LegacyToolCalls"

export class AgentSession {
    readonly #queue: AgentToolQueue
    #session = new AbortController()

    constructor(readonly toolbox: AgentToolboxes.Toolbox) {
        this.#queue = new AgentToolQueue()
    }

    reset(reason: string): void {
        this.#session.abort(new Error(reason))
        this.toolbox.invalidateCandidates()
        this.#session = new AbortController()
    }

    list(chat?: AgentTool): ReadonlyArray<AgentMcp.Tool> {
        return this.#tools(chat).map(({name, description, inputSchema}) => ({name, description, inputSchema}))
    }

    async call(name: string, args: unknown, chat?: AgentTool, outer?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> {
        const tool = LegacyToolCalls.resolve(name, this.#tools(chat), this.toolbox.legacyAudition)
        if (tool.isEmpty()) {return AgentToolResult.failure(`Unknown tool ${name}`)}
        const input = AgentJson.isJsonObject(args) ? args : {}
        const limit = AbortSignal.timeout(50_000)
        const session = this.#session.signal
        const signal = AbortSignal.any(isDefined(outer) ? [outer, limit, session] : [limit, session])
        return this.#queue.dispatch(tool.unwrap("tool"), input, signal, progress)
    }

    #tools(chat?: AgentTool): ReadonlyArray<AgentTool> {
        const {tools} = this.toolbox
        return isDefined(chat) ? [...tools, chat] : tools
    }
}
