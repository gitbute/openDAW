import {isNotNull, Nullable, Predicate} from "@opendaw/lib-std"

export type JsonValue = Nullable<boolean | number | string> | ReadonlyArray<JsonValue> | JsonObject
export type JsonObject = {readonly [key: string]: JsonValue}

export namespace AgentJson {
    export const isJsonObject = (value: unknown): value is JsonObject =>
        typeof value === "object" && isNotNull(value) && !Array.isArray(value)
    export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
}

export type AgentToolContent =
    | {readonly type: "inputText", readonly text: string}
    | {readonly type: "inputImage", readonly imageUrl: string}
    | {readonly type: "inputAudio", readonly audioUrl: string}

export type AgentToolResult = {
    readonly ok: boolean
    readonly content: ReadonlyArray<AgentToolContent>
}

export interface AgentTool {
    readonly name: string
    readonly description: string
    readonly inputSchema: JsonObject
    // true: touches no live state, so the session runs it immediately instead of queueing it behind other calls
    readonly concurrent?: boolean | Predicate<JsonObject>
    // offered only to models that accept these inputs, since its results carry them
    readonly requires?: ReadonlyArray<"text" | "image" | "audio">
    // input properties offered only to models that accept these inputs
    readonly requiresFor?: Readonly<Record<string, ReadonlyArray<"text" | "image" | "audio">>>
    execute(args: JsonObject): Promise<AgentToolResult>
}

export interface AgentToolbox {
    readonly namespace: string
    readonly description: string
    readonly tools: ReadonlyArray<AgentTool>
}

export namespace AgentToolResult {
    export const text = (text: string): AgentToolResult => ({ok: true, content: [{type: "inputText", text}]})
    export const json = (value: JsonValue): AgentToolResult => text(JSON.stringify(value))
    export const failure = (message: string): AgentToolResult =>
        ({ok: false, content: [{type: "inputText", text: message}]})
    export const withImages = (result: AgentToolResult, imageUrls: ReadonlyArray<string>): AgentToolResult =>
        ({ok: result.ok, content: [...result.content, ...imageUrls.map(imageUrl => ({type: "inputImage" as const, imageUrl}))]})
    export const withAudio = (result: AgentToolResult, audioUrls: ReadonlyArray<string>): AgentToolResult =>
        ({ok: result.ok, content: [...result.content, ...audioUrls.map(audioUrl => ({type: "inputAudio" as const, audioUrl}))]})
}
