import {describe, expect, it, vi} from "vitest"
import {EmptyExec, isDefined} from "@opendaw/lib-std"
import {AgentSession} from "./AgentSession"
import {type AgentTool, AgentToolResult} from "./AgentTool"

const tool = (name: string): AgentTool => ({
    name, description: name, inputSchema: {type: "object", properties: {value: {description: "Preserved"}}},
    execute: async args => AgentToolResult.json({name, args})
})

describe("AgentSession", () => {
    it("publishes registered tools unchanged, accepts legacy calls and gates room chat", async () => {
        const tools = [
            "inspect_project", "browse_library", "preview_sounds", "compare_project_changes",
            "edit_project", "analyze_mix", "render_audio_clip", "test_effect"
        ].map(tool)
        const legacyAudition = vi.fn(() => tool("audition"))
        const legacyDocs = vi.fn(() => tool("get_studio_docs"))
        const session = new AgentSession({tools, legacyAudition, legacyDocs, invalidateCandidates: EmptyExec})
        expect(legacyDocs).not.toHaveBeenCalled()
        for (const name of ["reference", "get_studio_docs"]) {
            expect(await session.call(name, {})).toEqual(AgentToolResult.json({name: "get_studio_docs", args: {}}))
        }
        expect(session.list()).toEqual(tools.map(({name, description, inputSchema}) => ({name, description, inputSchema})))
        const legacy = ["inspect", "browse", "preview_sounds", "compare_project_changes", "edit", "analyze", "hear", "probe"]
        for (const [index, {name}] of tools.entries()) {
            const args = {value: index}
            const expected = AgentToolResult.json({name, args})
            expect(await session.call(name, args)).toEqual(expected)
            expect(await session.call(legacy[index], args)).toEqual(expected)
        }
        const chat = tool("chat")
        expect(session.list(chat).at(-1)?.name).toBe("chat")
        expect((await session.call("chat", {}, chat)).ok).toBe(true)
        expect(await session.call("chat", {})).toEqual(AgentToolResult.failure("Unknown tool chat"))
        expect(legacyAudition).not.toHaveBeenCalled()
        const args = {swap: {unit: "bass"}}
        expect(await session.call("audition", args)).toEqual(AgentToolResult.json({name: "audition", args}))
        expect(legacyAudition).toHaveBeenCalledOnce()
        expect(session.list().map(entry => entry.name)).toEqual(tools.map(entry => entry.name))
    })

    it("queues old audition calls on the same resources and honors caller cancellation", async () => {
        const started = Promise.withResolvers<void>()
        const release = Promise.withResolvers<AgentToolResult>()
        const analyze: AgentTool = {...tool("analyze_mix"), resource: "project", execute: () => {
            started.resolve()
            return release.promise
        }}
        const execute = vi.fn(tool("audition").execute)
        const legacyAudition = (): AgentTool => ({
            ...tool("audition"), resource: args => isDefined(args.swap) ? "project" : "sandbox", execute
        })
        const session = new AgentSession({tools: [analyze], legacyAudition, legacyDocs: () => tool("get_studio_docs"), invalidateCandidates: EmptyExec})
        const running = session.call("analyze", {})
        await started.promise
        const controller = new AbortController()
        const queued = session.call("audition", {swap: {}}, undefined, controller.signal)
        const stages: Array<string> = []
        const isolated = await session.call("audition", {}, undefined, undefined, stage => stages.push(stage))
        expect(isolated.ok).toBe(true)
        expect(stages).toEqual(["running"])
        controller.abort(new Error("cancelled"))
        expect(await queued).toEqual(AgentToolResult.failure("cancelled"))
        release.resolve(AgentToolResult.text("done"))
        expect((await running).ok).toBe(true)
        expect(execute).toHaveBeenCalledOnce()
    })

    it("cancels running and queued work on reset, retaining the writer for retries", async () => {
        const started = Promise.withResolvers<void>()
        const invalidateCandidates = vi.fn()
        const execute = vi.fn(tool("edit_project").execute)
        const session = new AgentSession({legacyDocs: () => tool("get_studio_docs"), invalidateCandidates, legacyAudition: () => tool("audition"), tools: [
            {...tool("compare_project_changes"), resource: "project", execute: async () => {
                started.resolve()
                return Promise.withResolvers<AgentToolResult>().promise
            }},
            {...tool("edit_project"), resource: "project", execute}
        ]})
        const running = session.call("compare_project_changes", {})
        await started.promise
        const queued = session.call("edit", {})
        session.reset("project changed")
        expect(await running).toEqual(AgentToolResult.failure("project changed"))
        expect(await queued).toEqual(AgentToolResult.failure("project changed"))
        expect(invalidateCandidates).toHaveBeenCalledOnce()
        expect(execute).not.toHaveBeenCalled()
        expect((await session.call("edit_project", {})).ok).toBe(true)
    })
})
