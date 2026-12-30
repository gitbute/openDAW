import {Exec, Provider, UUID} from "@opendaw/lib-std"
import type {AgentTool} from "@/agent/AgentTool"
import {type Project, SampleStorage} from "@opendaw/studio-core"
import {BrowseLibrary} from "@/agent/catalog/BrowseLibrary"
import {BarClock, InspectProject, PianoRollRenderer} from "@/agent/inspect"
import {AnalyzeMix} from "@/agent/listen/AnalyzeMix"
import {PreviewSounds} from "@/agent/sounds/PreviewSounds"
import {CompareProjectChanges} from "@/agent/listen/CompareProjectChanges"
import {LegacyAudition} from "@/agent/listen/LegacyAudition"
import {RenderAudioClip} from "@/agent/listen/RenderAudioClip"
import {renderPianoRollPng} from "@/agent/listen/PianoRollView"
import {ListenAnalysis} from "@/agent/analysis/ListenAnalysis"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import type {CatalogToolbox} from "@/agent/catalog/CatalogToolbox"
import type {AgentScriptRunner} from "@/agent/script/AgentScriptRunner"
import {EditProject} from "@/agent/script/EditProject"
import {TestEffect, type TestEffectDeps} from "@/agent/probe/TestEffect"

export namespace AgentToolboxes {
    export type Toolbox = {
        readonly tools: ReadonlyArray<AgentTool>
        readonly legacyDocs: Provider<AgentTool>
        readonly legacyAudition: Provider<AgentTool>
        readonly invalidateCandidates: Exec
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

    export const create = (project: Provider<Project>, runner: AgentScriptRunner, sandbox: TestEffectDeps,
                           catalog: ReturnType<typeof CatalogToolbox.create>): Toolbox => {
        const audio = {project, analyze: ListenAnalysis.analyze, supportsImages: sandbox.supportsImages, sandbox, loadReference}
        const tools = [
            InspectProject.create(project, pianoRoll(project), catalog.overview),
            BrowseLibrary.create(catalog.sources, catalog.controls),
            PreviewSounds.create(audio),
            CompareProjectChanges.create(audio, runner),
            EditProject.create(runner),
            AnalyzeMix.create(audio),
            RenderAudioClip.create({project, loadReference}),
            TestEffect.create(sandbox)
        ]
        return {
            tools,
            legacyDocs: catalog.legacyDocs,
            legacyAudition: () => LegacyAudition.create(audio),
            invalidateCandidates: () => runner.invalidateCandidates()
        }
    }
}
