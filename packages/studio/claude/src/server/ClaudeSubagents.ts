import type {AgentDefinition} from "@anthropic-ai/claude-agent-sdk"
import {SubagentToolNames} from "./ClaudeSdk"

// Short generic subagent prompts; the producer prompt decides when to delegate.
export namespace ClaudeSubagents {
    const Shared = "You work inside openDAW, a browser DAW, for a lead producer agent. Use the DAW tools to inspect "
        + "and change the open project only as far as your task asks. Finish with a short report: what you found or "
        + "changed, and anything the lead should check."

    export const definitions = (dawTools: ReadonlyArray<string>): Record<string, AgentDefinition> => {
        const tools = [...SubagentToolNames, ...dawTools]
        return {
            "research": {
                description: "Researches a genre, artist, technique or reference on the web and in the project, "
                    + "and reports concrete, usable facts (tempo, keys, arrangement, sound choices).",
                prompt: `You are a music research assistant. ${Shared}`,
                tools, model: "inherit"
            },
            "sound-design": {
                description: "Designs or refines a sound: picks devices and presets, sets parameters, listens and iterates.",
                prompt: `You are a sound designer. ${Shared}`,
                tools, model: "inherit"
            },
            "part-writing": {
                description: "Writes or revises one musical part (drums, bass, chords, melody) in the project.",
                prompt: `You are a part writer. ${Shared}`,
                tools, model: "inherit"
            }
        }
    }
}
