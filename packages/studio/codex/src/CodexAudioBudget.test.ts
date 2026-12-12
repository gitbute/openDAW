import {describe, expect, it} from "vitest"
import type {AgentToolContent} from "./AgentTool"
import {CodexAudioBudget} from "./CodexAudioBudget"

// a canonical 16-bit PCM WAV of silence as a data URL
const wavUrl = (seconds: number, sampleRate: number = 8000, channels: number = 1): string => {
    const dataBytes = Math.round(seconds * sampleRate) * channels * 2
    const buffer = new ArrayBuffer(44 + dataBytes)
    const view = new DataView(buffer)
    const write = (offset: number, text: string) => [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)))
    write(0, "RIFF")
    view.setUint32(4, 36 + dataBytes, true)
    write(8, "WAVE")
    write(12, "fmt ")
    view.setUint32(16, 16, true)
    view.setUint16(20, 1, true)
    view.setUint16(22, channels, true)
    view.setUint32(24, sampleRate, true)
    view.setUint32(28, sampleRate * channels * 2, true)
    view.setUint16(32, channels * 2, true)
    view.setUint16(34, 16, true)
    write(36, "data")
    view.setUint32(40, dataBytes, true)
    return `data:audio/wav;base64,${Buffer.from(buffer).toString("base64")}`
}

const audioOf = (seconds: number): AgentToolContent => ({type: "inputAudio", audioUrl: wavUrl(seconds)})

const texts = (content: ReadonlyArray<AgentToolContent>): ReadonlyArray<string> =>
    content.flatMap(item => item.type === "inputText" ? [item.text] : [])

describe("CodexAudioBudget", () => {
    it("reads the duration of a WAV from its header, whatever its rate and channels", () => {
        expect(CodexAudioBudget.seconds(wavUrl(3))).toBeCloseTo(3, 6)
        expect(CodexAudioBudget.seconds(wavUrl(1.5, 48000, 2))).toBeCloseTo(1.5, 6)
        expect(CodexAudioBudget.seconds(wavUrl(2, 24000, 1))).toBeCloseTo(2, 6)
    })

    it("estimates compressed or unknown audio from its size at 128 kbps", () => {
        const data = Buffer.alloc(32_000).toString("base64")
        expect(CodexAudioBudget.seconds(`data:audio/ogg;base64,${data}`)).toBeCloseTo(2, 6)
        expect(CodexAudioBudget.seconds("no comma")).toBe(0)
    })

    it("leaves results without audio untouched", () => {
        const content: ReadonlyArray<AgentToolContent> = [{type: "inputText", text: "numbers"}]
        expect(new CodexAudioBudget().charge("thread", content)).toBe(content)
    })

    it("charges each thread on its own and reports what is left", () => {
        const budget = new CodexAudioBudget(600)
        const first = budget.charge("a", [{type: "inputText", text: "heard"}, audioOf(60)])
        expect(first.filter(item => item.type === "inputAudio")).toHaveLength(1)
        expect(texts(first).at(-1)).toBe("[audio budget: 1.0 of 10.0 min heard in this conversation, 9.0 min left]")
        budget.charge("b", [audioOf(30), audioOf(30), audioOf(60)])
        expect(budget.used("a")).toBeCloseTo(60, 6)
        expect(budget.used("b")).toBeCloseTo(120, 6)
    })

    it("drops audio that would exceed the budget, keeps the text and charges nothing", () => {
        const budget = new CodexAudioBudget(100)
        budget.charge("a", [audioOf(80)])
        const refused = budget.charge("a", [{type: "inputText", text: "heard"}, audioOf(30)])
        expect(refused.some(item => item.type === "inputAudio")).toBe(false)
        expect(texts(refused)[0]).toBe("heard")
        expect(texts(refused)[1]).toContain("audio omitted: 30 s would exceed")
        expect(budget.used("a")).toBeCloseTo(80, 6)
        expect(budget.charge("a", [audioOf(20)]).some(item => item.type === "inputAudio")).toBe(true)
    })

    it("charges audio the user attaches and refuses it once the budget is spent", () => {
        const budget = new CodexAudioBudget(100)
        expect(budget.chargeInput("a", [wavUrl(70)])).toBe(true)
        expect(budget.chargeInput("a", [wavUrl(40)])).toBe(false)
        expect(budget.used("a")).toBeCloseTo(70, 6)
    })
})
