import {Terminable} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {RenderDeadline} from "@/agent/listen/RenderDeadline"

// The headless host's running mixdowns: each has a deadline, all stop when the agent's script worker is stopped.
export class ScriptMixdowns {
    readonly #running: Set<AbortController>

    constructor() {this.#running = new Set()}

    get size(): number {return this.#running.size}

    async run<T>(project: Terminable, audioSeconds: number, render: (signal: AbortSignal) => Promise<T>): Promise<T> {
        const controller = new AbortController()
        this.#running.add(controller)
        const result = await Promises.tryCatch(RenderDeadline.run(RenderDeadline.seconds(audioSeconds), controller.signal, render))
        this.#running.delete(controller)
        project.terminate()
        return result.status === "rejected" ? Promise.reject(result.error) : result.value
    }

    abort(): void {this.#running.forEach(controller => controller.abort())}
}
