import {Optional} from "@opendaw/lib-std"
import {AgentToolResult, type AgentTool, type AgentToolbox} from "./AgentTool"
import {CodexJson} from "./CodexJson"
import type {JsonValue} from "./types"

// Runs tool calls one after another, except tools marked `concurrent`, which run immediately.
export class AgentToolQueue {
    readonly #toolboxes: ReadonlyArray<AgentToolbox>
    #tail: Promise<unknown> = Promise.resolve()

    constructor(toolboxes: ReadonlyArray<AgentToolbox>) {this.#toolboxes = toolboxes}

    get toolboxes(): ReadonlyArray<AgentToolbox> {return this.#toolboxes}

    find(namespace: string, name: string): Optional<AgentTool> {
        return this.#toolboxes.find(toolbox => toolbox.namespace === namespace)?.tools.find(tool => tool.name === name)
    }

    isConcurrent(tool: Optional<AgentTool>, args: Optional<JsonValue>): boolean {
        const concurrent = tool?.concurrent
        return typeof concurrent === "function"
            ? CodexJson.isJsonObject(args) && concurrent(args)
            : concurrent === true
    }

    schedule<T>(concurrent: boolean, task: () => Promise<T>): Promise<T> {
        if (concurrent) {return task()}
        const next = this.#tail.then(task)
        this.#tail = next.catch(() => undefined)
        return next
    }

    static run(tool: AgentTool, args: Parameters<AgentTool["execute"]>[0]): Promise<AgentToolResult> {
        return Promise.resolve()
            .then(() => tool.execute(args))
            .catch(error => AgentToolResult.failure(CodexJson.errorMessage(error)))
    }
}
