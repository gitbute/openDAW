import {describe, expect, it, vi} from "vitest"
import {AgentToolResult} from "./AgentTool"
import type {AgentTool} from "./AgentTool"
import {AgentToolQueue} from "./AgentToolQueue"

const tool = (name: string, concurrent?: AgentTool["concurrent"]): AgentTool => ({
    name, description: name, inputSchema: {type: "object"}, concurrent,
    execute: async () => AgentToolResult.text(name)
})

describe("AgentToolQueue", () => {
    const queue = new AgentToolQueue([tool("serial"), tool("parallel", true), tool("dry", args => args.apply !== true)])
    it("decides concurrency from the tool flag or its predicate", () => {
        expect(queue.isConcurrent(queue.tools[0], {})).toBe(false)
        expect(queue.isConcurrent(queue.tools[1], {})).toBe(true)
        expect(queue.isConcurrent(queue.tools[2], {apply: false})).toBe(true)
        expect(queue.isConcurrent(queue.tools[2], {apply: true})).toBe(false)
        expect(queue.isConcurrent(undefined, {})).toBe(false)
    })
    it("runs serial tasks in order and concurrent ones immediately", async () => {
        const order: Array<string> = []
        let releaseFirst: () => void = () => {}
        const first = queue.schedule(false, () => new Promise<void>(resolve => {releaseFirst = resolve}).then(() => {order.push("first")}))
        const second = queue.schedule(false, async () => {order.push("second")})
        const quick = queue.schedule(true, async () => {order.push("quick")})
        await quick
        expect(order).toEqual(["quick"])
        releaseFirst()
        await Promise.all([first, second])
        expect(order).toEqual(["quick", "first", "second"])
    })
    it("keeps the queue alive after a failed task", async () => {
        await expect(queue.schedule(false, () => Promise.reject(new Error("boom")))).rejects.toThrow("boom")
        await expect(queue.schedule(false, async () => "next")).resolves.toBe("next")
    })
    // one hung render held the queue for minutes and every call behind it timed out on the agent's side
    it("stops a call that does not finish in time from holding up the calls behind it", async () => {
        vi.useFakeTimers()
        const fresh = new AgentToolQueue([])
        const order: Array<string> = []
        const hung = fresh.schedule(false, () => new Promise<void>(() => {}))
        const waiting = fresh.schedule(false, async () => {order.push("waiting")})
        await vi.advanceTimersByTimeAsync(AgentToolQueue.HoldMillis - 1)
        expect(order).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        await waiting
        expect(order).toEqual(["waiting"])
        await vi.advanceTimersByTimeAsync(0)
        const quick = fresh.schedule(false, async () => {order.push("next")})
        await vi.advanceTimersByTimeAsync(0)
        await quick
        expect(order).toEqual(["waiting", "next"])
        expect(await Promise.race([hung.then(() => "settled"), Promise.resolve("still running")])).toBe("still running")
        vi.useRealTimers()
    })
    it("measures the hold from the start of a call, not from when it was queued", async () => {
        vi.useFakeTimers()
        const fresh = new AgentToolQueue([])
        const order: Array<string> = []
        let releaseFirst: () => void = () => {}
        fresh.schedule(false, () => new Promise<void>(resolve => {releaseFirst = resolve}))
        fresh.schedule(false, () => new Promise<void>(() => {order.push("second started")}))
        const third = fresh.schedule(false, async () => {order.push("third")})
        await vi.advanceTimersByTimeAsync(AgentToolQueue.HoldMillis - 1)
        releaseFirst()
        await vi.advanceTimersByTimeAsync(AgentToolQueue.HoldMillis - 1)
        expect(order).toEqual(["second started"])
        await vi.advanceTimersByTimeAsync(1)
        await third
        expect(order).toEqual(["second started", "third"])
        vi.useRealTimers()
    })
    it("drops a cancelled call before it can edit, then runs the next one", async () => {
        const queue = new AgentToolQueue([])
        const first = Promise.withResolvers<void>()
        const holding = queue.schedule(false, () => first.promise)
        const cancel = new AbortController()
        const execute = vi.fn(async () => AgentToolResult.text("edited"))
        const waiting = queue.dispatch({...tool("edit"), execute}, {}, cancel.signal)
        cancel.abort()
        expect((await waiting).ok).toBe(false)
        first.resolve()
        await holding
        expect((await queue.dispatch(tool("next"), {}, new AbortController().signal)).ok).toBe(true)
        expect(execute).not.toHaveBeenCalled()
    })
    it("turns thrown tool errors into failures", async () => {
        const broken: AgentTool = {...tool("broken"), execute: () => Promise.reject(new Error("nope"))}
        expect(await AgentToolQueue.run(broken, {})).toEqual(AgentToolResult.failure("nope"))
    })
})
