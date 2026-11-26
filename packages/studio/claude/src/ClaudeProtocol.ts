import {isDefined, Nullable, Option, Optional, tryCatch} from "@opendaw/lib-std"
import {CodexJson} from "@opendaw/studio-codex"
import type {AgentToolContent, JsonObject, JsonValue} from "@opendaw/studio-codex"

export const CLAUDE_AGENT_PATH = "/claude-agent"
export const CLAUDE_DEFAULT_MODEL = "claude-opus-5-5"

export type ClaudeToolSpec = {
    readonly namespace: string
    readonly name: string
    readonly description: string
    readonly inputSchema: JsonObject
}

export type ClaudeThreadConfig = {
    readonly model: string
    readonly effort: Nullable<string>
    readonly instructions: string
    readonly tools: ReadonlyArray<ClaudeToolSpec>
}

export type ClaudeInputBlock =
    | {readonly type: "text", readonly text: string}
    | {readonly type: "image", readonly mediaType: string, readonly data: string}

export type ClaudeAccountStatus = "loggedIn" | "apiKey" | "missing"

export type ClaudeAccount = {
    readonly status: ClaudeAccountStatus
    readonly email: Nullable<string>
    readonly plan: Nullable<string>
    readonly source: Nullable<string>
    readonly hint: Nullable<string>
}

export type ClaudeModel = {
    readonly value: string
    readonly displayName: string
    readonly description: string
    readonly efforts: ReadonlyArray<string>
    readonly isDefault: boolean
}

export type ClaudeProbe = {readonly account: ClaudeAccount, readonly models: ReadonlyArray<ClaudeModel>}

export type ClaudeRequest =
    | {readonly type: "probe"}
    | {readonly type: "startThread", readonly threadId: string, readonly config: ClaudeThreadConfig}
    // forkFrom: continue in a copy of that session under threadId
    | {
        readonly type: "resumeThread", readonly threadId: string, readonly forkFrom: Nullable<string>,
        readonly config: ClaudeThreadConfig
    }
    | {
        readonly type: "send", readonly threadId: string, readonly content: ReadonlyArray<ClaudeInputBlock>,
        readonly model: string, readonly effort: Nullable<string>
    }
    | {readonly type: "interrupt", readonly threadId: string}
    | {readonly type: "closeThread", readonly threadId: string}

export type ClaudeClientMessage =
    | {readonly type: "request", readonly id: number, readonly request: ClaudeRequest}
    | {
        readonly type: "toolResult", readonly callId: string, readonly ok: boolean,
        readonly content: ReadonlyArray<AgentToolContent>
    }

export type ClaudeServerMessage =
    | {readonly type: "response", readonly id: number, readonly ok: true, readonly result: JsonValue}
    | {readonly type: "response", readonly id: number, readonly ok: false, readonly error: string}
    | {readonly type: "message", readonly threadId: string, readonly message: JsonObject}
    | {
        readonly type: "toolCall", readonly threadId: string, readonly callId: string,
        readonly namespace: string, readonly name: string, readonly args: JsonObject
    }
    | {readonly type: "threadClosed", readonly threadId: string, readonly error: Nullable<string>}

const {isJsonObject} = CodexJson

const isString = (value: Optional<JsonValue>): value is string => typeof value === "string"

const nullableString = (value: Optional<JsonValue>): Nullable<string> => isString(value) ? value : null

const parseJson = (text: string): Optional<JsonValue> => {
    const parsed = tryCatch((): JsonValue => JSON.parse(text))
    return parsed.status === "success" ? parsed.value : undefined
}

export namespace ClaudeProtocol {
    export const encode = (message: ClaudeClientMessage | ClaudeServerMessage): string => JSON.stringify(message)

    export const toolSpec = (value: JsonValue): Option<ClaudeToolSpec> => {
        if (!isJsonObject(value)) {return Option.None}
        const {namespace, name, description, inputSchema} = value
        return isString(namespace) && isString(name) && isString(description) && isJsonObject(inputSchema)
            ? Option.wrap({namespace, name, description, inputSchema}) : Option.None
    }

    export const threadConfig = (value: Optional<JsonValue>): Option<ClaudeThreadConfig> => {
        if (!isJsonObject(value)) {return Option.None}
        const {model, effort, instructions, tools} = value
        if (!isString(model) || !isString(instructions) || !Array.isArray(tools)) {return Option.None}
        const specs = tools.flatMap(tool => toolSpec(tool).match({none: () => [], some: spec => [spec]}))
        return Option.wrap({model, effort: nullableString(effort), instructions, tools: specs})
    }

    export const inputBlock = (value: JsonValue): Option<ClaudeInputBlock> => {
        if (!isJsonObject(value)) {return Option.None}
        if (value.type === "text" && isString(value.text)) {return Option.wrap({type: "text", text: value.text})}
        if (value.type === "image" && isString(value.mediaType) && isString(value.data)) {
            return Option.wrap({type: "image", mediaType: value.mediaType, data: value.data})
        }
        return Option.None
    }

    export const toolContent = (value: JsonValue): Option<AgentToolContent> => {
        if (!isJsonObject(value)) {return Option.None}
        if (value.type === "inputText" && isString(value.text)) {return Option.wrap({type: "inputText", text: value.text})}
        if (value.type === "inputImage" && isString(value.imageUrl)) {
            return Option.wrap({type: "inputImage", imageUrl: value.imageUrl})
        }
        if (value.type === "inputAudio" && isString(value.audioUrl)) {
            return Option.wrap({type: "inputAudio", audioUrl: value.audioUrl})
        }
        return Option.None
    }

    const request = (value: Optional<JsonValue>): Option<ClaudeRequest> => {
        if (!isJsonObject(value)) {return Option.None}
        const {type, threadId} = value
        if (type === "probe") {return Option.wrap({type})}
        if (!isString(threadId)) {return Option.None}
        switch (type) {
            case "startThread":
                return threadConfig(value.config).map(config => ({type, threadId, config}))
            case "resumeThread":
                return threadConfig(value.config).map(config => ({type, threadId, forkFrom: nullableString(value.forkFrom), config}))
            case "send": {
                const {content, model, effort} = value
                if (!Array.isArray(content) || !isString(model)) {return Option.None}
                const blocks = content.flatMap(block => inputBlock(block).match({none: () => [], some: parsed => [parsed]}))
                return Option.wrap({type, threadId, content: blocks, model, effort: nullableString(effort)})
            }
            case "interrupt":
            case "closeThread":
                return Option.wrap({type, threadId})
            default:
                return Option.None
        }
    }

    export const decodeClient = (text: string): Option<ClaudeClientMessage> => {
        const json = parseJson(text)
        if (!isJsonObject(json)) {return Option.None}
        if (json.type === "request" && typeof json.id === "number") {
            const id = json.id
            return request(json.request).map(parsed => ({type: "request", id, request: parsed}))
        }
        if (json.type === "toolResult" && isString(json.callId) && typeof json.ok === "boolean" && Array.isArray(json.content)) {
            const content = json.content.flatMap(item => toolContent(item).match({none: () => [], some: parsed => [parsed]}))
            return Option.wrap({type: "toolResult", callId: json.callId, ok: json.ok, content})
        }
        return Option.None
    }

    export const decodeServer = (text: string): Option<ClaudeServerMessage> => {
        const json = parseJson(text)
        if (!isJsonObject(json)) {return Option.None}
        switch (json.type) {
            case "response": {
                const {id, ok, result, error} = json
                if (typeof id !== "number") {return Option.None}
                if (ok === true) {return Option.wrap({type: "response", id, ok: true, result: result ?? null})}
                return Option.wrap({type: "response", id, ok: false, error: isString(error) ? error : "Request failed"})
            }
            case "message":
                return isString(json.threadId) && isJsonObject(json.message)
                    ? Option.wrap({type: "message", threadId: json.threadId, message: json.message}) : Option.None
            case "toolCall": {
                const {threadId, callId, namespace, name, args} = json
                return isString(threadId) && isString(callId) && isString(namespace) && isString(name) && isJsonObject(args)
                    ? Option.wrap({type: "toolCall", threadId, callId, namespace, name, args}) : Option.None
            }
            case "threadClosed":
                return isString(json.threadId)
                    ? Option.wrap({type: "threadClosed", threadId: json.threadId, error: nullableString(json.error)})
                    : Option.None
            default:
                return Option.None
        }
    }

    export const account = (value: Optional<JsonValue>): Option<ClaudeAccount> => {
        if (!isJsonObject(value)) {return Option.None}
        const {status} = value
        if (status !== "loggedIn" && status !== "apiKey" && status !== "missing") {return Option.None}
        return Option.wrap({
            status, email: nullableString(value.email), plan: nullableString(value.plan),
            source: nullableString(value.source), hint: nullableString(value.hint)
        })
    }

    export const model = (value: JsonValue): Option<ClaudeModel> => {
        if (!isJsonObject(value)) {return Option.None}
        const {value: id, displayName, description, efforts, isDefault} = value
        if (!isString(id) || !isString(displayName)) {return Option.None}
        return Option.wrap({
            value: id, displayName, description: isString(description) ? description : "",
            efforts: Array.isArray(efforts) ? efforts.filter(isString) : [], isDefault: isDefault === true
        })
    }

    export const probe = (value: JsonValue): Option<ClaudeProbe> => {
        if (!isJsonObject(value) || !Array.isArray(value.models)) {return Option.None}
        const models = value.models.flatMap(entry => model(entry).match({none: () => [], some: parsed => [parsed]}))
        return account(value.account).map(parsed => ({account: parsed, models}))
    }

    export const dataUrlImage = (url: string): Option<{readonly mediaType: string, readonly data: string}> => {
        const match = /^data:([^;,]+);base64,(.*)$/s.exec(url)
        return isDefined(match) ? Option.wrap({mediaType: match[1], data: match[2]}) : Option.None
    }
}
