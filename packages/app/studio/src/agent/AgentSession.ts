import {isDefined} from "@opendaw/lib-std"
import type {AgentMcp} from "./AgentMcp"
import {AgentJson, AgentToolResult, type AgentTool, type ToolProgress} from "./AgentTool"
import type {AgentToolboxes} from "./AgentToolboxes"
import {AgentToolQueue} from "./AgentToolQueue"

const publicNames = new Map<string, string>([
    ["inspect", "inspect_project"],
    ["browse", "browse_library"],
    ["reference", "get_studio_docs"],
    ["edit", "edit_project"],
    ["analyze", "analyze_mix"],
    ["hear", "render_audio_clip"],
    ["probe", "test_effect"]
])

export class AgentSession {
    readonly #queue: AgentToolQueue
    #session = new AbortController()

    constructor(readonly toolbox: AgentToolboxes.Toolbox) {
        this.#queue = new AgentToolQueue(toolbox.tools)
    }

    reset(reason: string): void {
        this.#session.abort(new Error(reason))
        this.toolbox.invalidateCandidates()
        this.#session = new AbortController()
    }

    list(chat?: AgentTool): ReadonlyArray<AgentMcp.Tool> {
        return this.#tools(chat).filter(tool => tool.name !== "audition")
            .map(({name, description, inputSchema}) => ({name: publicNames.get(name) ?? name, description, inputSchema}))
    }

    async call(name: string, args: unknown, chat?: AgentTool, outer?: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> {
        const tool = this.#tools(chat).find(candidate => candidate.name === name || publicNames.get(candidate.name) === name)
        if (!isDefined(tool)) {return AgentToolResult.failure(`Unknown tool ${name}`)}
        const input = AgentJson.isJsonObject(args) ? args : {}
        const limit = AbortSignal.timeout(50_000)
        const session = this.#session.signal
        const signal = AbortSignal.any(isDefined(outer) ? [outer, limit, session] : [limit, session])
        return this.#queue.dispatch(tool, input, signal, progress)
    }

    #tools(chat?: AgentTool): ReadonlyArray<AgentTool> {
        const {tools} = this.#queue
        return isDefined(chat) ? [...tools, chat] : tools
    }
}
