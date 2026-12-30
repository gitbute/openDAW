import {expect, it, vi} from "vitest"
import {EmptyExec, panic} from "@opendaw/lib-std"
import {agentInstructions, manifestVersion} from "./AgentInstructions"
import {AgentSession} from "./AgentSession"

vi.stubGlobal("AudioWorkletNode", class {})

it("ships the live solo instructions and eight declarations with both relays", async () => {
    const {AgentToolboxes} = await import("./AgentToolboxes")
    const {AgentScriptRunner} = await import("./script/AgentScriptRunner")
    const offline = (): never => panic("The solo manifest cannot read a live project or library")
    const sandbox = {get host(): never {return offline()}, env: offline, supportsImages: () => true}
    const runner = new AgentScriptRunner({
        target: offline, context: offline, compile: offline, execute: offline, discardUnusedSamples: offline,
        settlePlugins: offline, terminate: EmptyExec
    })
    const toolbox = AgentToolboxes.create(offline, runner, sandbox, {
        sources: {
            devices: offline, presets: offline, samples: {stock: offline, community: offline, user: offline},
            pluginPresets: offline, soundfonts: offline, scripts: offline, wclaps: offline, cartridges: offline
        },
        controls: {get devices(): never {return offline()}, wclaps: offline, parameters: offline},
        overview: offline, legacyDocs: offline
    })
    const tools = new AgentSession(toolbox).list()
    expect(tools).toHaveLength(8)
    expect(new Set(tools.map(tool => tool.name)).size).toBe(8)
    for (const tool of tools) {expect(agentInstructions).toContain(tool.name)}
    const json = JSON.stringify({version: manifestVersion, instructions: agentInstructions, tools}, null, 2) + "\n"
    expect(json).not.toContain("get_studio_docs")
    expect(json).not.toMatch(/wclap:[\w.-]+\.[\w.-]+/)
    await expect(json).toMatchFileSnapshot("../../../../../scripts/mcp/manifest.json")
    await expect(json).toMatchFileSnapshot("../../../../server/agent-relay/manifest.json")
})
