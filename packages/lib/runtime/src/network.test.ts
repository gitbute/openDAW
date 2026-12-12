import {afterEach, beforeEach, describe, expect, it, vi} from "vitest"
import {network} from "./network"

describe("network.limitFetch", () => {
    beforeEach(() => {vi.useFakeTimers()})
    afterEach(() => {
        vi.useRealTimers()
        vi.unstubAllGlobals()
    })
    // a request that never answers held one of the four slots forever, four of them blocked every later fetch
    it("frees the slot of a request that never answers", async () => {
        const signals: Array<AbortSignal> = []
        vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal
            if (signal === undefined || signal === null) {return}
            signals.push(signal)
            signal.addEventListener("abort", () => reject(signal.reason))
        }))
        const hanging = Array.from({length: 4}, () => network.limitFetch("https://example.com/hang").catch(error => error))
        const queued = network.limitFetch("https://example.com/next").catch(error => error)
        await vi.advanceTimersByTimeAsync(0)
        expect(signals.length).toBe(4)
        await vi.advanceTimersByTimeAsync(network.ResponseTimeout.millis())
        expect((await Promise.all(hanging)).every(error => error instanceof Error)).toBe(true)
        expect(signals.length).toBe(5)
        await vi.advanceTimersByTimeAsync(network.ResponseTimeout.millis())
        expect(await queued).toBeInstanceOf(Error)
    })
    it("never aborts the body of a response that arrived", async () => {
        const signals: Array<AbortSignal> = []
        vi.stubGlobal("fetch", async (_input: unknown, init?: RequestInit) => {
            const signal = init?.signal
            if (signal !== undefined && signal !== null) {signals.push(signal)}
            return new Response("body")
        })
        await network.limitFetch("https://example.com/slow-body")
        await vi.advanceTimersByTimeAsync(network.ResponseTimeout.millis() * 4)
        expect(signals.map(signal => signal.aborted)).toStrictEqual([false])
    })
    it("keeps the caller's own abort", async () => {
        vi.stubGlobal("fetch", (_input: unknown, init?: RequestInit) => new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init?.signal?.reason))))
        const controller = new AbortController()
        const request = network.limitFetch("https://example.com/cancel", {signal: controller.signal}).catch(error => error)
        await vi.advanceTimersByTimeAsync(0)
        controller.abort(new Error("cancelled"))
        expect(String(await request)).toContain("cancelled")
    })
})
