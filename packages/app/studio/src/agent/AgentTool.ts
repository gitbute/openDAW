import {isNotNull, Func, Nullable, Procedure} from "@opendaw/lib-std"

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

export type ToolProgress = Procedure<"received" | "running" | "committed" | "compile" | "execute" | "apply" | "render" | "rendered">

export type ToolResource = "project" | "sandbox"

export interface AgentTool {
    readonly name: string
    readonly description: string
    readonly inputSchema: JsonObject
    readonly resource?: ToolResource | Func<JsonObject, ToolResource>
    readonly requires?: ReadonlyArray<"text" | "image" | "audio">
    readonly requiresFor?: Readonly<Record<string, ReadonlyArray<"text" | "image" | "audio">>>
    execute(args: JsonObject, signal?: AbortSignal, committed?: Procedure<AgentToolResult>, progress?: ToolProgress): Promise<AgentToolResult>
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
