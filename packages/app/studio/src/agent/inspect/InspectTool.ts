import {isDefined, Provider} from "@opendaw/lib-std"
import type {Project} from "@opendaw/studio-core"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {notesRequest, PianoRollRenderer} from "./InspectNotes"
import {inspectProject} from "./InspectProject"

export namespace InspectTool {
    export const create = (project: Provider<Project>, pianoRoll?: PianoRollRenderer, library?: Provider<JsonObject>): AgentTool => ({
        name: "inspect",
        description: "Read the arrangement, loop, routing, groups, sends and master chain before editing. "
            + "Use units[].id as trackId for sound comparisons. Pass a stable unit id or label "
            + "to focus for device values and automation, or unit/units for notes and Euclid hits (up to six units). "
            + "Bars are 1-based and inclusive. Positions use bar.beat.16th.",
        inputSchema: {
            type: "object",
            properties: {
                focus: {type: "string", description: "Unit id or label for mixer, devices and regions. Add bars for automation points."},
                unit: {type: "string", description: "Unit id or label for a note grid, event list or piano roll."},
                units: {type: "array", items: {type: "string"}, description: "Several unit ids or labels to view together."},
                bars: {
                    type: "object",
                    description: "Inclusive 1-based bar range.",
                    properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                    required: ["from", "to"],
                    additionalProperties: false
                },
                format: {type: "string", enum: ["grid", "list"]},
                image: {type: "boolean"}
            },
            additionalProperties: false
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const {unit, units, focus, bars, format, image} = args
            if ([unit, units, format, image].some(isDefined)) {
                if (isDefined(focus)) {return AgentToolResult.failure("Choose focus for device values or unit/units for notes")}
                return notesRequest(project, args, pianoRoll)
            }
            if (isDefined(focus) && typeof focus !== "string") {return AgentToolResult.failure("focus must be a string")}
            const key = isDefined(focus) && focus.trim().length > 0 ? focus : undefined
            if (isDefined(bars) && !isDefined(key)) {return AgentToolResult.failure("bars requires focus, unit or units")}
            return inspectProject(project(), key, library, bars)
        }
    })
}
