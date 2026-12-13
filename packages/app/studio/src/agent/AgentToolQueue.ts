import {isDefined} from "@opendaw/lib-std"
import {AgentToolResult, type AgentTool, AgentJson, type JsonObject, type ToolProgress} from "./AgentTool"

export class AgentToolQueue {
    readonly tools: ReadonlyArray<AgentTool>
    readonly #project = new Set<Promise<AgentToolResult>>()
    readonly #sandbox = new Set<Promise<AgentToolResult>>()

    constructor(tools: ReadonlyArray<AgentTool>) {this.tools = tools}

    async dispatch(tool: AgentTool, args: JsonObject, signal: AbortSignal, progress?: ToolProgress): Promise<AgentToolResult> {
        const resource = typeof tool.resource === "function" ? tool.resource(args) : tool.resource
        const active = resource === "sandbox" ? this.#sandbox : this.#project
        const capacity = resource === "sandbox" ? 2 : 1
        const {promise: stopped, resolve} = Promise.withResolvers<AgentToolResult>()
        const state: {committed?: AgentToolResult} = {}
        const cancelled = (): AgentToolResult => state.committed ?? AgentToolResult.failure(AgentJson.errorMessage(signal.reason))
        if (signal.aborted) {return cancelled()}
        const cancel = (): void => resolve(cancelled())
        signal.addEventListener("abort", cancel, {once: true})
        const run = async (): Promise<AgentToolResult> => {
            while (isDefined(resource) && active.size >= capacity) {
                await Promise.race([...active, stopped])
                if (signal.aborted) {return cancelled()}
            }
            const task = Promise.resolve().then(() => {
                signal.throwIfAborted()
                progress?.("running")
                return tool.execute(args, signal, outcome => {
                    state.committed = outcome
                    progress?.("committed")
                }, progress)
            }).catch(error => state.committed ?? AgentToolResult.failure(AgentJson.errorMessage(error)))
            const result = Promise.race([task, stopped])
            if (isDefined(resource)) {
                active.add(result)
                return result.finally(() => active.delete(result))
            }
            return result
        }
        return run().finally(() => signal.removeEventListener("abort", cancel))
    }
}
