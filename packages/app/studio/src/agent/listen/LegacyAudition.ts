import {isAbsent, isDefined} from "@opendaw/lib-std"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {SoundPreviewSpec} from "@/agent/sounds/SoundPreviewSpec"
import {MixVariations} from "@/agent/sounds/MixVariations"
import {SoundSource} from "@/agent/sounds/SoundSource"
import {ListenFields} from "./ListenFields"
import {ListenFocus} from "./ListenFocus"
import {ListenRequest} from "./ListenRequest"
import {RenderContext} from "./RenderContext"
import {SwapRenderer} from "./SwapRenderer"

export namespace LegacyAudition {
    export const create = (deps: RenderContext.Dependencies): AgentTool => {
        const prepared = RenderContext.prepare(deps)
        const {sandbox, supportsImages, views, viewsOf} = prepared
        const renderSwap = SwapRenderer.create(prepared)
        const {bars, stems, relate, band, viewOf, views: plots} = ListenRequest.properties(views)
        const properties: JsonObject = {
            bars, stems, ...SoundPreviewSpec.ListenProperties, swap: MixVariations.Schema, hear: ListenRequest.AudioSchema,
            relate, band, fields: ListenFields.SwapSchema,
            focus: {...ListenFocus.Schema, description: "Isolated sounds only. Zoom into seconds {from, to} or a 1-based {note}."},
            detail: {
                type: "string", enum: ["summary", "full"],
                description: "Isolated sounds only. With hear=true, full includes sound descriptors omitted from the default summary."
            },
            viewOf, views: plots
        }
        return {
            name: "audition",
            inputSchema: {
                type: "object", additionalProperties: false,
                description: "Isolated sounds take sound and/or variations. Project options including bars and fields require swap.",
                properties
            },
            description: "Compares isolated sounds or previews instrument, note and mute changes in project copies. Returns measurements, optional plots and optional loudness-matched clips. No edits.",
            resource: args => ListenRequest.usesSound(args) ? "sandbox" : "project",
            execute: async (args, signal) => {
                const required = "Audition requires 'sound', top-level 'variations' or 'swap'."
                if (!ListenRequest.usesSound(args) && isAbsent(args.swap)) {return AgentToolResult.failure(required)}
                const unknown = Object.keys(args).find(key => !Object.hasOwn(properties, key))
                if (isDefined(unknown)) {return AgentToolResult.failure(`Unknown audition option '${unknown}'`)}
                const parsed = ListenRequest.parseArguments(args, views.map(({key}) => key))
                if (parsed.isFailure()) {return AgentToolResult.failure(parsed.failureReason())}
                const {source, focus, views: keys, detail, hear: audio} = parsed.result()
                if (source.kind === "sound") {
                    if (isAbsent(sandbox)) {return AgentToolResult.failure("Listening to a 'sound' is not available here")}
                    return SoundSource.listen({...sandbox, signal}, source.request, {
                        views: viewsOf(keys), focus, supportsImages: supportsImages(), detail, audio
                    })
                }
                if (isAbsent(source.swap)) {return AgentToolResult.failure(required)}
                return renderSwap({...source, swap: source.swap, views: keys, audio}, signal)
            }
        }
    }
}
