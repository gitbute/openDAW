import {Provider, UUID} from "@opendaw/lib-std"
import type {AgentTool} from "@/agent/AgentTool"
import {type Project, SampleStorage} from "@opendaw/studio-core"
import type {StudioService} from "@/service/StudioService"
import {agentInstructions} from "@/agent/AgentInstructions"
import {BarClock, InspectTool, PianoRollRenderer} from "@/agent/inspect"
import {AudioTools} from "@/agent/listen/AudioTools"
import {createHearTool} from "@/agent/listen/HearTool"
import {renderPianoRollPng} from "@/agent/listen/PianoRollView"
import {ListenAnalysis} from "@/agent/analysis/ListenAnalysis"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import {CatalogToolbox} from "@/agent/catalog/CatalogToolbox"
import {AgentScriptStudio} from "@/agent/script/AgentScriptStudio"
import {PluginScriptLoader} from "@opendaw/studio-scripting"
import {createRunScriptTool} from "@/agent/script/RunScriptTool"
import {createProbeTool} from "@/agent/probe/ProbeTool"
import {StudioScriptHost} from "@/script/StudioScriptHost"

export namespace AgentToolboxes {
    export const developerInstructions = async (): Promise<string> => {
        await PluginScriptLoader.install(StudioScriptHost.stockScripts())
        return agentInstructions
    }

    const pianoRoll = (project: Provider<Project>): PianoRollRenderer => (notes, {from, to}) => {
        const clock = new BarClock(project().timelineBoxAdapter.signatureTrack)
        const {bar} = clock.locate(from)
        return renderPianoRollPng(notes.map(note => ({...note, track: "notes"})),
            {startPpqn: from, endPpqn: to, ppqnPerBar: clock.barDuration(bar)}, {firstBar: bar + 1})
    }

    // an imported sample decoded from the local sample storage, on the main thread
    const loadReference = async (uuid: string): Promise<ReferenceAudio> => {
        const [audio, , meta] = await SampleStorage.get().load(UUID.parse(uuid))
        return {name: meta.name, channels: audio.frames, sampleRate: audio.sampleRate}
    }

    export const create = (service: StudioService, project: Provider<Project>): ReadonlyArray<AgentTool> => {
        const sandbox = {host: StudioScriptHost.createHeadless(service), env: () => service}
        const audio = {project, analyze: ListenAnalysis.analyze, supportsImages: () => true, sandbox, loadReference}
        return [
            InspectTool.create(project, pianoRoll(project)),
            createRunScriptTool(AgentScriptStudio.createRunner(service)),
            AudioTools.create(audio, "analyze"),
            AudioTools.create(audio, "audition"),
            createHearTool({project, loadReference}),
            createProbeTool({...sandbox, supportsImages: () => true}),
            ...CatalogToolbox.create(service)
        ]
    }
}
