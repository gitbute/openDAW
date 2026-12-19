import {Option, type Provider} from "@opendaw/lib-std"
import type {AgentTool} from "./AgentTool"

export namespace LegacyToolCalls {
    const aliases = new Map<string, string>([
        ["inspect", "inspect_project"],
        ["browse", "browse_library"],
        ["reference", "get_studio_docs"],
        ["edit", "edit_project"],
        ["analyze", "analyze_mix"],
        ["hear", "render_audio_clip"],
        ["probe", "test_effect"]
    ])

    export const resolve = (name: string, tools: ReadonlyArray<AgentTool>, legacyAudition: Provider<AgentTool>): Option<AgentTool> => {
        if (name === "audition") {return Option.wrap(legacyAudition())}
        const target = aliases.get(name) ?? name
        return Option.wrap(tools.find(tool => tool.name === target))
    }
}
