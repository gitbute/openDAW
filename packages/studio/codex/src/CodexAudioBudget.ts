import type {AgentToolContent} from "./AgentTool"

export class CodexAudioBudget {
    // the API takes 64 MiB of decoded audio per request, the rest is headroom for audio the user attaches
    static readonly LimitBytes = 60 * 1024 * 1024

    static decodedBytes(dataUrl: string): number {
        const comma = dataUrl.indexOf(",")
        if (comma < 0) {return 0}
        const data = dataUrl.slice(comma + 1)
        const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0
        return Math.max(0, Math.floor(data.length * 3 / 4) - padding)
    }

    static #mib(bytes: number): string {return (bytes / 1024 / 1024).toFixed(1)}

    readonly #limit: number
    readonly #used: Map<string, number>

    constructor(limitBytes: number = CodexAudioBudget.LimitBytes) {
        this.#limit = limitBytes
        this.#used = new Map()
    }

    used(threadId: string): number {return this.#used.get(threadId) ?? 0}

    charge(threadId: string, content: ReadonlyArray<AgentToolContent>): ReadonlyArray<AgentToolContent> {
        const audio = content.flatMap(item => item.type === "inputAudio" ? [CodexAudioBudget.decodedBytes(item.audioUrl)] : [])
        if (audio.length === 0) {return content}
        const used = this.used(threadId)
        const bytes = audio.reduce((sum, size) => sum + size, 0)
        const limit = this.#limit
        if (used + bytes > limit) {
            return [...content.filter(item => item.type !== "inputAudio"), {
                type: "inputText",
                text: `[audio omitted: ${CodexAudioBudget.#mib(bytes)} MiB would exceed the conversation's audio budget `
                    + `(${CodexAudioBudget.#mib(used)} of ${CodexAudioBudget.#mib(limit)} MiB used). Hear shorter excerpts, `
                    + "or ask the user to start a new conversation to hear more.]"
            }]
        }
        this.#used.set(threadId, used + bytes)
        return [...content, {
            type: "inputText",
            text: `[audio budget: ${CodexAudioBudget.#mib(used + bytes)} of ${CodexAudioBudget.#mib(limit)} MiB used in this conversation, `
                + `${CodexAudioBudget.#mib(limit - used - bytes)} MiB left]`
        }]
    }
}
