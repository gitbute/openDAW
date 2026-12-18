import {describe, expect, it, vi} from "vitest"
import {EmptyExec} from "@opendaw/lib-std"
import {AgentSession} from "./AgentSession"
import {type AgentTool, AgentToolResult} from "./AgentTool"

const tool = (name: string): AgentTool => ({
    name, description: name, inputSchema: {type: "object", properties: {value: {description: "Preserved"}}},
    execute: async args => AgentToolResult.json({name, args})
})

describe("AgentSession", () => {
    it("publishes a single manifest, retains legacy calls and gates room chat", async () => {
        const names = ["inspect", "browse", "reference", "preview_sounds", "compare_project_changes", "edit", "analyze", "hear", "probe"]
        const tools = [...names, "audition"].map(tool)
        const session = new AgentSession({tools, invalidateCandidates: EmptyExec})
        const list = session.list()
        expect(list.map(entry => entry.name)).toEqual([
            "inspect_project", "browse_library", "get_studio_docs", "preview_sounds", "compare_project_changes",
            "edit_project", "analyze_mix", "render_audio_clip", "test_effect"
        ])
        for (const [index, entry] of list.entries()) {
            expect(entry.inputSchema).toEqual(tools[index].inputSchema)
            expect(await session.call(entry.name, {value: index})).toEqual(await session.call(names[index], {value: index}))
        }
        const args = {swap: {unit: "bass"}}
        expect(await session.call("audition", args)).toEqual(AgentToolResult.json({name: "audition", args}))
        const chat = tool("chat")
        expect(session.list(chat).at(-1)?.name).toBe("chat")
        expect((await session.call("chat", {}, chat)).ok).toBe(true)
        expect((await session.call("chat", {})).ok).toBe(false)
    })

    it("cancels running and queued work on reset, retaining the writer for retries", async () => {
        const started = Promise.withResolvers<void>()
        const invalidateCandidates = vi.fn()
        const execute = vi.fn(tool("edit").execute)
        const session = new AgentSession({invalidateCandidates, tools: [
            {...tool("compare_project_changes"), resource: "project", execute: async () => {
                started.resolve()
                return Promise.withResolvers<AgentToolResult>().promise
            }},
            {...tool("edit"), resource: "project", execute}
        ]})
        const running = session.call("compare_project_changes", {})
        await started.promise
        const queued = session.call("edit_project", {})
        session.reset("project changed")
        expect(await running).toEqual(AgentToolResult.failure("project changed"))
        expect(await queued).toEqual(AgentToolResult.failure("project changed"))
        expect(invalidateCandidates).toHaveBeenCalledOnce()
        expect(execute).not.toHaveBeenCalled()
        expect((await session.call("edit_project", {})).ok).toBe(true)
    })
})
