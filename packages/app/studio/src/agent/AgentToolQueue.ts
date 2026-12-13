import {EmptyExec, Optional, Provider} from "@opendaw/lib-std"
import {AgentToolResult, type AgentTool, AgentJson, type JsonObject, type JsonValue} from "./AgentTool"

// Runs tool calls one after another, except tools marked `concurrent`, which run immediately.
export class AgentToolQueue {
    // a call running longer stops holding up the calls behind it, it keeps running
    static readonly HoldMillis = 15_000

    readonly tools: ReadonlyArray<AgentTool>
    #tail: Promise<unknown> = Promise.resolve()

    constructor(tools: ReadonlyArray<AgentTool>) {this.tools = tools}

    isConcurrent(tool: Optional<AgentTool>, args: Optional<JsonValue>): boolean {
        const concurrent = tool?.concurrent
        return typeof concurrent === "function"
            ? AgentJson.isJsonObject(args) && concurrent(args)
            : concurrent === true
    }

    schedule<T>(concurrent: boolean, task: Provider<Promise<T>>): Promise<T> {
        if (concurrent) {return task()}
        const {promise: released, resolve: release} = Promise.withResolvers<void>()
        const next = this.#tail.then(() => {
            const timer = setTimeout(release, AgentToolQueue.HoldMillis)
            const running = new Promise<T>(resolve => resolve(task()))
            running.finally(() => {
                clearTimeout(timer)
                release()
            }).catch(EmptyExec)
            return running
        })
        this.#tail = released
        return next
    }

    async dispatch(tool: AgentTool, args: JsonObject, signal: AbortSignal): Promise<AgentToolResult> {
        const {promise, resolve} = Promise.withResolvers<AgentToolResult>()
        const cancel = (): void => resolve(AgentToolResult.failure(AgentJson.errorMessage(signal.reason)))
        if (signal.aborted) {return AgentToolResult.failure(AgentJson.errorMessage(signal.reason))}
        signal.addEventListener("abort", cancel, {once: true})
        const queued = this.schedule(this.isConcurrent(tool, args), () => Promise.race([
            AgentToolQueue.run(tool, args, signal), promise
        ]))
        return Promise.race([queued, promise]).finally(() => signal.removeEventListener("abort", cancel))
    }

    static run(tool: AgentTool, args: Parameters<AgentTool["execute"]>[0], signal?: AbortSignal): Promise<AgentToolResult> {
        return Promise.resolve()
            .then(() => {
                signal?.throwIfAborted()
                return tool.execute(args, signal)
            })
            .catch(error => AgentToolResult.failure(AgentJson.errorMessage(error)))
    }
}
