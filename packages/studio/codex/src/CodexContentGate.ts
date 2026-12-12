import type {AgentTool, AgentToolContent} from "./AgentTool"
import {CodexJson} from "./CodexJson"
import type {CodexInputModality, JsonObject} from "./types"

export namespace CodexContentGate {
    const omissionNote = (count: number, noun: string, modality: CodexInputModality): string =>
        `[${count} ${noun} attachment${count === 1 ? "" : "s"} omitted: the active model does not accept ${modality} input]`

    export const missing = (tool: AgentTool, modalities: ReadonlyArray<CodexInputModality>): ReadonlyArray<CodexInputModality> =>
        (tool.requires ?? []).filter(modality => !modalities.includes(modality))

    export const fits = (tool: AgentTool, modalities: ReadonlyArray<CodexInputModality>): boolean =>
        missing(tool, modalities).length === 0

    export const schemaFor = (tool: AgentTool, modalities: ReadonlyArray<CodexInputModality>): JsonObject => {
        const hidden = Object.entries(tool.requiresFor ?? {})
            .filter(([, needs]) => needs.some(modality => !modalities.includes(modality)))
            .map(([key]) => key)
        if (hidden.length === 0) {return tool.inputSchema}
        const {properties, required} = tool.inputSchema
        return {
            ...tool.inputSchema,
            ...(CodexJson.isJsonObject(properties)
                ? {properties: Object.fromEntries(Object.entries(properties).filter(([key]) => !hidden.includes(key)))} : {}),
            ...(Array.isArray(required) ? {required: required.filter(key => typeof key !== "string" || !hidden.includes(key))} : {})
        }
    }

    export const unfitMessage = (tool: AgentTool, modalities: ReadonlyArray<CodexInputModality>, model: string): string =>
        `'${tool.name}' needs ${missing(tool, modalities).join(" and ")} input, which the active model ${model} does not accept. `
        + "It was not run; continue without it, or tell the user it needs a model that accepts that input."

    export const apply = (content: ReadonlyArray<AgentToolContent>,
                          modalities: ReadonlyArray<CodexInputModality>): ReadonlyArray<AgentToolContent> => {
        const acceptsImage = modalities.includes("image")
        const acceptsAudio = modalities.includes("audio")
        const images = acceptsImage ? 0 : content.filter(item => item.type === "inputImage").length
        const audio = acceptsAudio ? 0 : content.filter(item => item.type === "inputAudio").length
        if (images === 0 && audio === 0) {return content}
        const kept = content.filter(item => (item.type !== "inputImage" || acceptsImage)
            && (item.type !== "inputAudio" || acceptsAudio))
        const notes = [
            ...(images > 0 ? [omissionNote(images, "image", "image")] : []),
            ...(audio > 0 ? [omissionNote(audio, "audio", "audio")] : [])
        ]
        return [...kept, {type: "inputText", text: notes.join("\n")}]
    }
}
