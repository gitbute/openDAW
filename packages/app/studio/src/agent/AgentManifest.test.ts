import {expect, it, vi} from "vitest"
import {EmptyExec, panic} from "@opendaw/lib-std"
import {agentInstructions, manifestVersion} from "./AgentInstructions"
import {AgentSession} from "./AgentSession"

vi.stubGlobal("AudioWorkletNode", class {})

it("ships the live solo instructions and eight declarations with both relays", async () => {
    const {InspectProject} = await import("./inspect/InspectProject")
    const {BrowseLibrary} = await import("./catalog/BrowseLibrary")
    const {PreviewSounds} = await import("./sounds/PreviewSounds")
    const {CompareProjectChanges} = await import("./listen/CompareProjectChanges")
    const {EditProject} = await import("./script/EditProject")
    const {AgentScriptRunner} = await import("./script/AgentScriptRunner")
    const {AnalyzeMix} = await import("./listen/AnalyzeMix")
    const {RenderAudioClip} = await import("./listen/RenderAudioClip")
    const {TestEffect} = await import("./probe/TestEffect")
    const offline = (): never => panic("The solo manifest cannot read a live project or library")
    const audio = {project: offline, analyze: offline, supportsImages: () => true, loadReference: offline}
    const runner = new AgentScriptRunner({
        target: offline, context: offline, compile: offline, execute: offline, discardUnusedSamples: offline,
        settlePlugins: offline, terminate: EmptyExec
    })
    const session = new AgentSession({
        legacyDocs: offline, legacyAudition: offline, invalidateCandidates: EmptyExec,
        tools: [
            InspectProject.create(offline, offline, offline),
            BrowseLibrary.create({
                devices: offline, presets: offline, samples: {stock: offline, community: offline, user: offline},
                pluginPresets: offline, soundfonts: offline, scripts: offline, wclaps: offline, cartridges: offline
            }),
            PreviewSounds.create(audio),
            CompareProjectChanges.create(audio, runner),
            EditProject.create(runner),
            AnalyzeMix.create(audio),
            RenderAudioClip.create(audio),
            TestEffect.create({get host(): never {return offline()}, env: offline, supportsImages: audio.supportsImages})
        ]
    })
    const tools = session.list()
    expect(tools).toHaveLength(8)
    expect(new Set(tools.map(tool => tool.name)).size).toBe(8)
    for (const tool of tools) {expect(agentInstructions).toContain(tool.name)}
    const json = JSON.stringify({version: manifestVersion, instructions: agentInstructions, tools}, null, 2) + "\n"
    expect(json).not.toContain("get_studio_docs")
    await expect(json).toMatchFileSnapshot("../../../../../scripts/mcp/manifest.json")
    await expect(json).toMatchFileSnapshot("../../../../server/agent-relay/manifest.json")
})
