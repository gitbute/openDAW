import {describe, expect, it} from "vitest"
import {CodexAudioBudget} from "@opendaw/studio-codex"
import {CodexAudioInput} from "@/codex/CodexAudioInput"

describe("CodexAudioInput", () => {
    it("encodes a dropped file as 24 kHz mono WAV", () => {
        const left = new Float32Array(48_000).fill(0.5)
        const right = new Float32Array(48_000).fill(-0.5)
        const attachment = CodexAudioInput.fromChannels("loop.wav", [left, right], 48_000)
        expect(attachment).toMatchObject({name: "loop.wav", seconds: 1, trimmed: false})
        expect(attachment.url.startsWith("data:audio/wav;base64,")).toBe(true)
        expect(CodexAudioBudget.seconds(attachment.url)).toBeCloseTo(1, 3)
    })

    it("keeps only the first MaxSeconds of a long file", () => {
        const long = new Float32Array((CodexAudioInput.MaxSeconds + 1) * 24_000)
        const attachment = CodexAudioInput.fromChannels("song.mp3", [long], 24_000)
        expect(attachment.seconds).toBe(CodexAudioInput.MaxSeconds)
        expect(attachment.trimmed).toBe(true)
        expect(CodexAudioBudget.seconds(attachment.url)).toBeCloseTo(CodexAudioInput.MaxSeconds, 3)
        expect(CodexAudioInput.label(attachment)).toBe("song.mp3 · 3:00 (first part)")
    })

    it("names the attached files for the model in their order", () => {
        const kick = {name: "kick.wav", seconds: 0.42, trimmed: false, url: ""}
        const song = {name: "song.mp3", seconds: 95, trimmed: false, url: ""}
        expect(CodexAudioInput.prompt("Make it punchier", [])).toBe("Make it punchier")
        const prompt = CodexAudioInput.prompt("Make it sound like this", [kick, song])
        expect(prompt.startsWith("Make it sound like this\n\n[The user attached 2 audio files, in this order: "
            + "1. kick.wav · 0.4 s; 2. song.mp3 · 1:35.")).toBe(true)
        expect(CodexAudioInput.prompt("", [kick]).startsWith("[The user attached an audio file")).toBe(true)
    })
})
