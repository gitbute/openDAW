import {afterEach, describe, expect, it, vi} from "vitest"
import {Errors} from "@opendaw/lib-std"
import {ScriptMixdowns} from "./ScriptMixdowns"

const throwaway = () => ({terminate: vi.fn()})

describe("ScriptMixdowns", () => {
    afterEach(() => vi.useRealTimers())

    it("stops a hanging mixdown and terminates its throwaway project when the script worker is stopped", async () => {
        const mixdowns = new ScriptMixdowns()
        const project = throwaway()
        const signals: Array<AbortSignal> = []
        const running = mixdowns.run(project, 10, signal => {
            signals.push(signal)
            return new Promise<never>(() => {})
        })
        expect(mixdowns.size).toBe(1)
        mixdowns.abort()
        await expect(running).rejects.toSatisfy(Errors.isAbort)
        expect(project.terminate).toHaveBeenCalledTimes(1)
        expect(signals.map(signal => signal.aborted)).toEqual([true])
        expect(mixdowns.size).toBe(0)
    })

    it("fails a mixdown at its deadline with a clear message", async () => {
        vi.useFakeTimers()
        const mixdowns = new ScriptMixdowns()
        const project = throwaway()
        const outcome = mixdowns.run(project, 5, () => new Promise<never>(() => {})).then(() => null, (error: Error) => error)
        await vi.advanceTimersByTimeAsync(89_000)
        expect(project.terminate).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1_000)
        expect((await outcome)?.message).toMatch(/^render did not finish within 90 s: a sample or plugin did not load; /)
        expect(project.terminate).toHaveBeenCalledTimes(1)
    })

    it("returns the rendered audio and terminates the project", async () => {
        const mixdowns = new ScriptMixdowns()
        const project = throwaway()
        await expect(mixdowns.run(project, 1, async () => "audio")).resolves.toBe("audio")
        expect(project.terminate).toHaveBeenCalledTimes(1)
    })
})
