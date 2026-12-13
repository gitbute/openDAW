import {isDefined, Provider} from "@opendaw/lib-std"
import type {Project} from "@opendaw/studio-core"
import {AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {notesRequest, PianoRollRenderer} from "./InspectNotes"
import {inspectProject} from "./InspectProject"

export namespace InspectTool {
    export const create = (project: Provider<Project>, pianoRoll?: PianoRollRenderer): AgentTool => ({
        name: "inspect",
        description: "Project overview with routing, regions and unique unit labels. Use focus for device values, "
            + "or unit/units for notes and Euclid hits (up to six units). Positions use 1-based bar.beat.16th.",
        inputSchema: {
            type: "object",
            properties: {
                focus: {type: "string", description: "Unit label for detailed mixer, devices and regions."},
                unit: {type: "string", description: "Unit label for a note grid, event list or piano roll."},
                units: {type: "array", items: {type: "string"}, description: "Several unit labels to view together."},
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
            if ([unit, units, bars, format, image].some(isDefined)) {
                if (isDefined(focus)) {return AgentToolResult.failure("Choose focus for device values or unit/units for notes")}
                return notesRequest(project, args, pianoRoll)
            }
            if (isDefined(focus) && typeof focus !== "string") {return AgentToolResult.failure("focus must be a string")}
            return inspectProject(project(), isDefined(focus) && focus.trim().length > 0 ? focus : undefined)
        }
    })
}
