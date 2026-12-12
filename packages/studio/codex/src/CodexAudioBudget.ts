import type {AgentToolContent} from "./AgentTool"

export class CodexAudioBudget {
    // the API takes about 23 minutes of audio per request (decoded to 24 kHz mono), earlier turns included
    static readonly LimitSeconds = 20 * 60
    // a compressed file of unknown length is counted as 128 kbps
    static readonly FallbackBytesPerSecond = 16_000

    static #decode(data: string): Uint8Array {
        const binary = atob(data)
        return Uint8Array.from(binary, character => character.charCodeAt(0))
    }

    static #decodedBytes(data: string): number {
        const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
        return Math.max(0, Math.floor(data.length * 3 / 4) - padding)
    }

    // the duration of a WAV data URL from its header, else estimated from the size
    static seconds(dataUrl: string): number {
        const comma = dataUrl.indexOf(",")
        if (comma < 0) {return 0}
        const data = dataUrl.slice(comma + 1)
        const head = CodexAudioBudget.#decode(data.slice(0, 512 - 512 % 4))
        const view = new DataView(head.buffer)
        const tag = (offset: number): string => String.fromCharCode(...head.subarray(offset, offset + 4))
        if (head.length < 12 || tag(0) !== "RIFF" || tag(8) !== "WAVE") {
            return CodexAudioBudget.#decodedBytes(data) / CodexAudioBudget.FallbackBytesPerSecond
        }
        let byteRate = 0
        for (let offset = 12; offset + 8 <= head.length;) {
            const size = view.getUint32(offset + 4, true)
            if (tag(offset) === "fmt " && offset + 16 <= head.length) {byteRate = view.getUint32(offset + 16, true)}
            if (tag(offset) === "data") {
                const payload = Math.min(size, CodexAudioBudget.#decodedBytes(data) - offset - 8)
                return byteRate > 0 ? payload / byteRate : CodexAudioBudget.#decodedBytes(data) / CodexAudioBudget.FallbackBytesPerSecond
            }
            offset += 8 + size + size % 2
        }
        return CodexAudioBudget.#decodedBytes(data) / CodexAudioBudget.FallbackBytesPerSecond
    }

    static #minutes(seconds: number): string {return (seconds / 60).toFixed(1)}

    readonly #limit: number
    readonly #used: Map<string, number>

    constructor(limitSeconds: number = CodexAudioBudget.LimitSeconds) {
        this.#limit = limitSeconds
        this.#used = new Map()
    }

    used(threadId: string): number {return this.#used.get(threadId) ?? 0}

    // charges audio the user attaches; false when it does not fit
    chargeInput(threadId: string, audioUrls: ReadonlyArray<string>): boolean {
        const seconds = audioUrls.reduce((sum, url) => sum + CodexAudioBudget.seconds(url), 0)
        const used = this.used(threadId)
        if (used + seconds > this.#limit) {return false}
        this.#used.set(threadId, used + seconds)
        return true
    }

    charge(threadId: string, content: ReadonlyArray<AgentToolContent>): ReadonlyArray<AgentToolContent> {
        const audio = content.flatMap(item => item.type === "inputAudio" ? [CodexAudioBudget.seconds(item.audioUrl)] : [])
        if (audio.length === 0) {return content}
        const used = this.used(threadId)
        const seconds = audio.reduce((sum, value) => sum + value, 0)
        const limit = this.#limit
        const minutes = CodexAudioBudget.#minutes
        if (used + seconds > limit) {
            return [...content.filter(item => item.type !== "inputAudio"), {
                type: "inputText",
                text: `[audio omitted: ${Math.round(seconds)} s would exceed the conversation's audio budget `
                    + `(${minutes(used)} of ${minutes(limit)} min heard). Hear shorter excerpts, `
                    + "or ask the user to start a new conversation to hear more.]"
            }]
        }
        this.#used.set(threadId, used + seconds)
        return [...content, {
            type: "inputText",
            text: `[audio budget: ${minutes(used + seconds)} of ${minutes(limit)} min heard in this conversation, `
                + `${minutes(limit - used - seconds)} min left]`
        }]
    }
}
