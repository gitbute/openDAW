import {Option} from "@opendaw/lib-std"
import type {AgentToolboxes} from "./AgentToolboxes"
import type {AgentTool} from "./AgentTool"

export namespace LegacyToolCalls {
    const aliases = new Map<string, string>([
        ["inspect", "inspect_project"],
        ["browse", "browse_library"],
        ["edit", "edit_project"],
        ["analyze", "analyze_mix"],
        ["hear", "render_audio_clip"],
        ["probe", "test_effect"]
    ])

    export const resolve = (name: string, tools: ReadonlyArray<AgentTool>, toolbox: AgentToolboxes.Toolbox): Option<AgentTool> => {
        if (name === "reference" || name === "get_studio_docs") {return Option.wrap(toolbox.legacyDocs())}
        if (name === "audition") {return Option.wrap(toolbox.legacyAudition())}
        const target = aliases.get(name) ?? name
        return Option.wrap(tools.find(tool => tool.name === target))
    }
}
