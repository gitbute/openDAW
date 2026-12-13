import {describe, expect, it, vi} from "vitest"
import {AgentToolResult, type AgentTool} from "./AgentTool"
import {AgentToolQueue} from "./AgentToolQueue"

const project: AgentTool = {
    name: "analyze", description: "", inputSchema: {}, resource: "project", execute: async () => AgentToolResult.text("ok")
}

describe("AgentToolQueue", () => {
    it("isolates reads, drops cancelled requests and recovers from a stuck project render", async () => {
        const queue = new AgentToolQueue([])
        const controller = new AbortController()
        const waiting = new AbortController()
        const live = new AbortController().signal
        const stuck = queue.dispatch({...project, execute: () => Promise.withResolvers<AgentToolResult>().promise}, {}, controller.signal)
        const execute = vi.fn(project.execute)
        const cancelled = queue.dispatch({...project, execute}, {}, waiting.signal)
        const next = queue.dispatch(project, {}, live)
        expect((await queue.dispatch({...project, resource: undefined}, {}, live)).ok).toBe(true)
        expect(execute).not.toHaveBeenCalled()
        waiting.abort()
        expect((await cancelled).ok).toBe(false)
        controller.abort()
        expect((await stuck).ok).toBe(false)
        expect((await next).ok).toBe(true)
        expect(execute).not.toHaveBeenCalled()
    })

    it("bounds sandbox work independently and releases a failed slot", async () => {
        const queue = new AgentToolQueue([])
        const gate = Promise.withResolvers<AgentToolResult>()
        const first = vi.fn(() => gate.promise)
        const live = new AbortController().signal
        const calls = [1, 2, 3].map(() => queue.dispatch({...project, resource: "sandbox", execute: first}, {}, live))
        expect((await queue.dispatch(project, {}, live)).ok).toBe(true)
        expect(first).toHaveBeenCalledTimes(1)
        gate.reject(new Error("broken"))
        expect((await Promise.all(calls)).every(result => !result.ok)).toBe(true)
        expect(first).toHaveBeenCalledTimes(3)
    })

    it("reports an applied edit even if enrichment times out", async () => {
        const queue = new AgentToolQueue([])
        const controller = new AbortController()
        const stages: Array<string> = []
        const receipt = AgentToolResult.json({applied: true})
        const result = await queue.dispatch({...project, execute: async (_args, _signal, committed) => {
            committed?.(receipt)
            controller.abort()
            return AgentToolResult.failure("late")
        }}, {}, controller.signal, stage => stages.push(stage))
        expect(stages).toEqual(["running", "committed"])
        expect(result).toEqual(receipt)
    })
})
