import {afterEach, describe, expect, it, vi} from "vitest"
import {RenderDeadline} from "./RenderDeadline"

describe("RenderDeadline", () => {
    afterEach(() => {vi.useRealTimers()})
    it("names only outstanding resources and aborts the render without cancelling peer discovery", async () => {
        vi.useFakeTimers()
        const pending = Promise.withResolvers<void>()
        const abort = vi.fn()
        const rendering = RenderDeadline.run(40, undefined, (signal, observe) => {
            signal.addEventListener("abort", abort)
            observe({name: "sample kick", loading: Promise.resolve()})
            observe({name: "sample tambourine", loading: pending.promise})
            return pending.promise
        })
        const failed = expect(rendering).rejects.toThrow("Render stalled for 8 s waiting for sample tambourine")
        await vi.advanceTimersByTimeAsync(8000)
        await failed
        expect(abort).toHaveBeenCalledOnce()
        pending.resolve()
        await expect(RenderDeadline.run(40, undefined, () => pending.promise)).resolves.toBeUndefined()
        expect(vi.getTimerCount()).toBe(0)
    })
    it("reports a rejected resource even if the engine would substitute silence", async () => {
        await expect(RenderDeadline.run(40, undefined, async (_signal, observe) => {
            const loading = Promise.reject(new Error("unavailable"))
            observe({name: "soundfont brass", loading})
            await loading.catch(() => "silence")
        })).rejects.toThrow("Could not load soundfont brass. Error: unavailable")
    })
    it("never starts a render that was cancelled in the queue", async () => {
        const start = vi.fn(async () => 1)
        await expect(RenderDeadline.run(40, AbortSignal.abort(), start)).rejects.toThrow()
        expect(start).not.toHaveBeenCalled()
    })
})
