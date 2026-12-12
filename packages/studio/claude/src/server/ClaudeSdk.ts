import type {
    AccountInfo,
    ModelInfo,
    Options,
    Query,
    SdkMcpToolDefinition,
    SDKMessage,
    SDKUserMessage
} from "@anthropic-ai/claude-agent-sdk"
import {isDefined, Nullable, Optional} from "@opendaw/lib-std"
import type {JsonValue} from "@opendaw/studio-codex"
import {CLAUDE_DEFAULT_MODEL, ClaudeAccount, ClaudeModel} from "../ClaudeProtocol"

export type ClaudeQuery = AsyncIterable<SDKMessage>
    & Pick<Query, "interrupt" | "setModel" | "applyFlagSettings" | "close" | "accountInfo" | "supportedModels">

export type ClaudeQueryFactory = (params: {prompt: AsyncIterable<SDKUserMessage>, options: Options}) => ClaudeQuery

export type CallToolResult = Awaited<ReturnType<SdkMcpToolDefinition["handler"]>>

const TaskListToolNames: ReadonlyArray<string> = ["TaskCreate", "TaskGet", "TaskList", "TaskUpdate"]
// subagents message each other by name and keep their tasks in the shared list up to date
export const SubagentToolNames: ReadonlyArray<string> = ["WebSearch", "WebFetch", "SendMessage", ...TaskListToolNames]
// the lead also starts, lists, steers and stops its subagents
export const BuiltinToolNames: ReadonlyArray<string> =
    ["WebSearch", "WebFetch", "Agent", "SendMessage", "ListAgents", "TaskStop", ...TaskListToolNames]

const DefaultModelName = "Claude Opus 5.5"

export namespace ClaudeSdk {
    export const toJson = (value: unknown): JsonValue => {
        const text = JSON.stringify(value)
        return typeof text === "string" ? JSON.parse(text) : null
    }

    const defined = (value: Optional<string>): Nullable<string> =>
        isDefined(value) && value.length > 0 && value !== "none" ? value : null

    export const account = (info: AccountInfo): ClaudeAccount => {
        const email = defined(info.email)
        const plan = defined(info.subscriptionType)
        const apiKey = defined(info.apiKeySource)
        const token = defined(info.tokenSource)
        if (apiKey === "ANTHROPIC_API_KEY") {return {status: "apiKey", email, plan, source: apiKey, hint: null}}
        if (isDefined(email) || isDefined(token) || isDefined(apiKey)
            || (isDefined(info.apiProvider) && info.apiProvider !== "firstParty")) {
            return {status: "loggedIn", email, plan, source: token ?? apiKey ?? info.apiProvider ?? null, hint: null}
        }
        return {status: "missing", email: null, plan: null, source: null, hint: MissingAuthHint}
    }

    export const MissingAuthHint =
        "No Claude login found. Run `claude` in a terminal and /login, or set ANTHROPIC_API_KEY, then restart the dev server."

    // Pins the default to its full id: aliases like "opus" or "default" move with Claude Code releases.
    export const models = (infos: ReadonlyArray<ModelInfo>): ReadonlyArray<ClaudeModel> => {
        const listed: ReadonlyArray<ClaudeModel> = infos.map(info => ({
            value: info.value, displayName: info.displayName, description: info.description,
            efforts: info.supportedEffortLevels ?? [], isDefault: info.value === CLAUDE_DEFAULT_MODEL
        }))
        if (listed.some(model => model.isDefault)) {return listed}
        const alias = infos.find(info => info.resolvedModel === CLAUDE_DEFAULT_MODEL && info.value !== "default")
        return [{
            value: CLAUDE_DEFAULT_MODEL, displayName: alias?.displayName ?? DefaultModelName,
            description: alias?.description ?? "", isDefault: true,
            efforts: alias?.supportedEffortLevels ?? ["low", "medium", "high", "xhigh", "max"]
        }, ...listed]
    }
}
