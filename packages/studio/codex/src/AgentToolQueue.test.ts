import {describe, expect, it} from "vitest"
import {AgentToolResult} from "./AgentTool"
import type {AgentTool} from "./AgentTool"
import {AgentToolQueue} from "./AgentToolQueue"

const tool = (name: string, concurrent?: AgentTool["concurrent"]): AgentTool => ({
    name, description: name, inputSchema: {type: "object"}, concurrent,
    execute: async () => AgentToolResult.text(name)
})

describe("AgentToolQueue", () => {
    const queue = new AgentToolQueue([{
        namespace: "daw", description: "test",
        tools: [tool("serial"), tool("parallel", true), tool("dry", args => args.apply !== true)]
    }])
    it("finds tools by namespace and name", () => {
        expect(queue.find("daw", "serial")?.name).toBe("serial")
        expect(queue.find("other", "serial")).toBeUndefined()
    })
    it("decides concurrency from the tool flag or its predicate", () => {
        expect(queue.isConcurrent(queue.find("daw", "serial"), {})).toBe(false)
        expect(queue.isConcurrent(queue.find("daw", "parallel"), {})).toBe(true)
        expect(queue.isConcurrent(queue.find("daw", "dry"), {apply: false})).toBe(true)
        expect(queue.isConcurrent(queue.find("daw", "dry"), {apply: true})).toBe(false)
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
    it("turns thrown tool errors into failures", async () => {
        const broken: AgentTool = {...tool("broken"), execute: () => Promise.reject(new Error("nope"))}
        expect(await AgentToolQueue.run(broken, {})).toEqual(AgentToolResult.failure("nope"))
    })
})
