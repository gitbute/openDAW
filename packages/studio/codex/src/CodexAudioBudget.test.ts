import {describe, expect, it} from "vitest"
import type {AgentToolContent} from "./AgentTool"
import {CodexAudioBudget} from "./CodexAudioBudget"

const MiB = 1024 * 1024

// a data URL whose payload decodes to exactly `bytes` bytes
const audioOf = (bytes: number): AgentToolContent =>
    ({type: "inputAudio", audioUrl: `data:audio/wav;base64,${Buffer.alloc(bytes).toString("base64")}`})

const texts = (content: ReadonlyArray<AgentToolContent>): ReadonlyArray<string> =>
    content.flatMap(item => item.type === "inputText" ? [item.text] : [])

describe("CodexAudioBudget", () => {
    it("measures the decoded size of a base64 data URL, padding included", () => {
        expect(CodexAudioBudget.decodedBytes("data:audio/wav;base64,AAAA")).toBe(3)
        expect(CodexAudioBudget.decodedBytes("data:audio/wav;base64,AAA=")).toBe(2)
        expect(CodexAudioBudget.decodedBytes("data:audio/wav;base64,AA==")).toBe(1)
        expect(CodexAudioBudget.decodedBytes("no comma")).toBe(0)
    })

    it("leaves results without audio untouched", () => {
        const content: ReadonlyArray<AgentToolContent> = [{type: "inputText", text: "numbers"}]
        expect(new CodexAudioBudget().charge("thread", content)).toBe(content)
    })

    it("charges each thread on its own and reports what is left", () => {
        const budget = new CodexAudioBudget(10 * MiB)
        const first = budget.charge("a", [{type: "inputText", text: "heard"}, audioOf(4 * MiB)])
        expect(first.filter(item => item.type === "inputAudio")).toHaveLength(1)
        expect(texts(first).at(-1)).toBe("[audio budget: 4.0 of 10.0 MiB used in this conversation, 6.0 MiB left]")
        budget.charge("b", [audioOf(9 * MiB)])
        expect(budget.used("a")).toBe(4 * MiB)
        expect(budget.used("b")).toBe(9 * MiB)
    })

    it("drops audio that would exceed the budget, keeps the text and charges nothing", () => {
        const budget = new CodexAudioBudget(10 * MiB)
        budget.charge("a", [audioOf(8 * MiB)])
        const refused = budget.charge("a", [{type: "inputText", text: "heard"}, audioOf(3 * MiB)])
        expect(refused.some(item => item.type === "inputAudio")).toBe(false)
        expect(texts(refused)[0]).toBe("heard")
        expect(texts(refused)[1]).toContain("audio omitted: 3.0 MiB would exceed")
        expect(budget.used("a")).toBe(8 * MiB)
        expect(budget.charge("a", [audioOf(2 * MiB)]).some(item => item.type === "inputAudio")).toBe(true)
    })
})
