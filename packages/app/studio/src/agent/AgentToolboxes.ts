import {Exec, Provider, UUID} from "@opendaw/lib-std"
import type {AgentTool} from "@/agent/AgentTool"
import {type Project, SampleStorage} from "@opendaw/studio-core"
import type {StudioService} from "@/service/StudioService"
import {agentInstructions} from "@/agent/AgentInstructions"
import {BarClock, InspectProject, PianoRollRenderer} from "@/agent/inspect"
import {AnalyzeMix} from "@/agent/listen/AnalyzeMix"
import {PreviewSounds} from "@/agent/sounds/PreviewSounds"
import {CompareProjectChanges} from "@/agent/listen/CompareProjectChanges"
import {LegacyAudition} from "@/agent/listen/LegacyAudition"
import {RenderAudioClip} from "@/agent/listen/RenderAudioClip"
import {renderPianoRollPng} from "@/agent/listen/PianoRollView"
import {ListenAnalysis} from "@/agent/analysis/ListenAnalysis"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import {CatalogToolbox} from "@/agent/catalog/CatalogToolbox"
import {AgentScriptStudio} from "@/agent/script/AgentScriptStudio"
import {PluginScriptLoader} from "@opendaw/studio-scripting"
import {EditProject} from "@/agent/script/EditProject"
import {TestEffect} from "@/agent/probe/TestEffect"
import {StudioScriptHost} from "@/script/StudioScriptHost"

export namespace AgentToolboxes {
    export type Toolbox = {
        readonly tools: ReadonlyArray<AgentTool>
        readonly legacyDocs: Provider<AgentTool>
        readonly legacyAudition: Provider<AgentTool>
        readonly invalidateCandidates: Exec
    }

    export const developerInstructions = async (): Promise<string> => {
        CatalogToolbox.warmup()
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

    export const create = (service: StudioService, project: Provider<Project>): Toolbox => {
        const sandbox = {host: StudioScriptHost.createHeadless(service), env: () => service}
        const audio = {project, analyze: ListenAnalysis.analyze, supportsImages: () => true, sandbox, loadReference}
        const runner = AgentScriptStudio.createRunner(service)
        const tools = [
            InspectProject.create(project, pianoRoll(project), CatalogToolbox.overview),
            CatalogToolbox.create(service),
            PreviewSounds.create(audio),
            CompareProjectChanges.create(audio, runner),
            EditProject.create(runner),
            AnalyzeMix.create(audio),
            RenderAudioClip.create({project, loadReference}),
            TestEffect.create({...sandbox, supportsImages: () => true})
        ]
        return {
            tools,
            legacyDocs: () => CatalogToolbox.legacyDocs(service),
            legacyAudition: () => LegacyAudition.create(audio),
            invalidateCandidates: () => runner.invalidateCandidates()
        }
    }
}
