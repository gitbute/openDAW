import {Optional, UUID} from "@opendaw/lib-std"
import type {AgentTool, AgentToolbox} from "@opendaw/studio-codex"
import {type Project, SampleStorage} from "@opendaw/studio-core"
import type {StudioService} from "@/service/StudioService"
import {agentInstructions} from "@/agent/AgentInstructions"
import {BarClock, createInspectNotesTool, createInspectProjectTool, PianoRollRenderer} from "@/agent/inspect"
import {createListenTool} from "@/agent/listen/ListenTool"
import {renderPianoRollPng} from "@/agent/listen/PianoRollView"
import {ListenAnalysis} from "@/agent/analysis/ListenAnalysis"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import {CatalogToolbox} from "@/agent/catalog/CatalogToolbox"
import {CatalogPalette} from "@/agent/catalog/CatalogPalette"
import {AgentScriptStudio} from "@/agent/script/AgentScriptStudio"
import type {AgentScriptRunner} from "@/agent/script/AgentScriptRunner"
import {createRunScriptTool} from "@/agent/script/RunScriptTool"
import {createProbeTool} from "@/agent/probe/ProbeTool"
import {StudioScriptHost} from "@/script/StudioScriptHost"
import type {AgentBackend} from "@/codex/AgentBackend"

export namespace AgentToolboxes {
    export const instructionsWith = (backend: AgentBackend, palette: string): string => `${agentInstructions(backend)}

DEVICE PALETTE (everything installable, by slot)
Stock devices by key: device_reference({device: "<Key>"}) for parameters. wclap: and community: ids: add with
await openDAW.add(id, project) (instrument) or await openDAW.add(id, unit, index?) (effect); device_reference({device: id}) for a card.
${palette}
also: presets, soundfonts, samples and Tubular DX7 cartridges (browse)`

    let palette: Optional<Promise<string>> = undefined

    // loads the catalogue once; an incomplete one (a source failed) is loaded again for the next session
    export const developerInstructions = async (service: StudioService, backend: AgentBackend): Promise<string> => {
        const pending = palette ??= CatalogPalette.load(CatalogToolbox.devices(), CatalogToolbox.sources(service))
            .then(({text, complete}) => {
                if (!complete) {palette = undefined}
                return text
            })
        return instructionsWith(backend, await pending)
    }

    let runner: Optional<AgentScriptRunner> = undefined

    const runnerFor = (service: StudioService): AgentScriptRunner => runner ??= AgentScriptStudio.createRunner(service)

    const concurrent = (tool: AgentTool): AgentTool => ({
        name: tool.name, description: tool.description, inputSchema: tool.inputSchema, concurrent: true,
        execute: args => tool.execute(args)
    })

    const pianoRoll = (project: Project): PianoRollRenderer => (notes, {from, to}) => {
        const clock = new BarClock(project.timelineBoxAdapter.signatureTrack)
        const {bar} = clock.locate(from)
        return renderPianoRollPng(notes.map(note => ({...note, track: "notes"})),
            {startPpqn: from, endPpqn: to, ppqnPerBar: clock.barDuration(bar)}, {firstBar: bar + 1})
    }

    // an imported sample decoded from the local sample storage, on the main thread
    const loadReference = async (uuid: string): Promise<ReferenceAudio> => {
        const [audio, , meta] = await SampleStorage.get().load(UUID.parse(uuid))
        return {name: meta.name, channels: audio.frames, sampleRate: audio.sampleRate}
    }

    export const create = (service: StudioService, project: Project): ReadonlyArray<AgentToolbox> => {
        const sandbox = {host: StudioScriptHost.createHeadless(service), env: () => service}
        return [{
            namespace: "daw",
            description: "Produce music in the open openDAW project: inspect, script, listen, probe, browse.",
            tools: [
                concurrent(createInspectProjectTool(() => project)),
                createRunScriptTool(runnerFor(service)),
                concurrent(createInspectNotesTool(() => project, pianoRoll(project))),
                createListenTool({project: () => project, analyze: ListenAnalysis.analyze, supportsImages: () => true, sandbox, loadReference}),
                createProbeTool({...sandbox, supportsImages: () => true}),
                ...CatalogToolbox.create(service).tools.map(concurrent)
            ]
        }]
    }
}
