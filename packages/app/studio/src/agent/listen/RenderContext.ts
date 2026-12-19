import {Func, int, Optional, Provider} from "@opendaw/lib-std"
import type {Project} from "@opendaw/studio-core"
import type {ListenAnalysis} from "@/agent/analysis/ListenAnalysis"
import type {ReferenceAudio} from "@/agent/analysis/ReferenceCompare"
import type {SoundSourceDeps} from "@/agent/sounds/SoundSource"
import type {SoundSpec} from "@/agent/sounds/SoundPreviewSpec"
import type {MixPhrase, MixVariations} from "@/agent/sounds/MixVariations"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"
import {ListenView, ListenViews} from "./ListenViews"

export namespace RenderContext {
    export type Dependencies = {
        readonly project: Provider<Project>
        readonly analyze: typeof ListenAnalysis.analyze
        readonly supportsImages: Provider<boolean>
        readonly sandbox?: SoundSourceDeps
        readonly render?: typeof AgentRenderer.render
        readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
        readonly views?: ReadonlyArray<ListenView>
        readonly stemCount?: Func<Project, int>
        readonly loadReference?: Func<string, Promise<ReferenceAudio>>
        readonly buildVariation?: (source: Project, unit: string, sound: SoundSpec, warnings: Array<string>, phrase?: MixPhrase) => Promise<Project>
        readonly buildMuted?: typeof MixVariations.buildMuted
    }

    export const prepare = (deps: Dependencies) => {
        const render = deps.render ?? AgentRenderer.render
        const resolveSpan = deps.resolveSpan ?? ((source: Project, bars: Optional<BarRange>) =>
            AgentRenderer.resolveSpan(source, {bars}, AgentRenderer.DefaultSampleRate))
        const views = deps.views ?? ListenViews.all()
        const viewsOf = (keys: ReadonlyArray<string>): ReadonlyArray<ListenView> =>
            keys.flatMap(key => views.filter(view => view.key === key))
        const stemCount = deps.stemCount ?? ((source: Project) => AgentRenderer.stemLabels(source).length)
        return {...deps, render, resolveSpan, views, viewsOf, stemCount}
    }
    export type Prepared = ReturnType<typeof prepare>
}
