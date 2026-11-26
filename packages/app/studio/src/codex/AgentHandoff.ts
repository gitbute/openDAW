import type {CodexConversationEntry} from "./CodexAgentController"
import {AgentBackend} from "./AgentBackend"
import {CodexActivity} from "./CodexActivity"

// A short transcript digest prefixed to the first message the other backend receives.
export namespace AgentHandoff {
    export const MaxLength = 1500

    const Footer = "[End of handoff. The project itself is current: inspect it before changing anything.]"

    const oneLine = (text: string, limit: number): string => CodexActivity.trim(text.replace(/\s+/g, " ").trim(), limit)

    export const digest = (entries: ReadonlyArray<CodexConversationEntry>, from: AgentBackend): string => {
        const requests = entries.flatMap(entry => entry.type === "user" && entry.text.trim().length > 0
            ? [`- ${oneLine(entry.text, 200)}`] : []).slice(-3)
        const conclusions = entries.flatMap(entry => entry.type === "assistant" && entry.text.trim().length > 0
            ? [`- ${oneLine(entry.text, 350)}`] : []).slice(-2)
        const activity = entries.flatMap(entry => entry.type === "activity" ? [entry.label] : []).slice(-10)
        const body = [
            `[Handoff: this conversation ran on ${AgentBackend.label(from)} so far. Digest:]`,
            ...(requests.length > 0 ? ["User asked:", ...requests] : []),
            ...(conclusions.length > 0 ? ["Assistant concluded:", ...conclusions] : []),
            ...(activity.length > 0 ? [`Recent tool activity: ${oneLine(activity.join(" · "), 300)}`] : [])
        ].join("\n")
        return `${CodexActivity.trim(body, MaxLength - Footer.length - 1)}\n${Footer}`
    }

    export const prefix = (entries: ReadonlyArray<CodexConversationEntry>, from: AgentBackend, text: string): string =>
        `${digest(entries, from)}\n\n${text}`
}
