import {afterEach, describe, expect, it, vi} from "vitest"
import {ScriptHostProtocol} from "@opendaw/studio-scripting"
import {AgentScriptWorkerClient} from "./AgentScriptWorkerClient"

// a worker that never answers: the script hangs
class SilentWorker {
    static readonly terminated: Array<SilentWorker> = []
    onmessage: unknown = null
    onmessageerror: unknown = null
    postMessage(): void {}
    terminate(): void {SilentWorker.terminated.push(this)}
}

describe("AgentScriptWorkerClient", () => {
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })

    it("stops the host's work (a running mixdown) when a script times out", async () => {
        vi.useFakeTimers()
        vi.stubGlobal("Worker", SilentWorker)
        const onStop = vi.fn()
        const client = new AgentScriptWorkerClient({} as ScriptHostProtocol, "worker.js", 1_000, onStop)
        const outcome = client.execute("1", {sampleRate: 48_000, baseFrequency: 440}).then(() => null, (error: Error) => error)
        await vi.advanceTimersByTimeAsync(999)
        expect(onStop).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect((await outcome)?.message).toBe("Script did not finish within 1s and was stopped")
        expect(onStop).toHaveBeenCalledTimes(1)
        expect(SilentWorker.terminated).toHaveLength(1)
        client.terminate()
        expect(onStop).toHaveBeenCalledTimes(1)
    })
})
