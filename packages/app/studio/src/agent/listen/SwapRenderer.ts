import {int, isDefined, Optional, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {JsonObject, JsonValue} from "@/agent/AgentTool"
import {AgentToolResult, AgentJson} from "@/agent/AgentTool"
import type {Project} from "@opendaw/studio-core"
import {AgentRender, StemRequest} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {ListenFields} from "./ListenFields"
import {AudioClip} from "./AudioClip"
import {MixPhrase, MixSwap, MixVariation, MixVariations} from "@/agent/sounds/MixVariations"
import {MixDensity} from "@/agent/analysis/MixDensity"
import type {SoundSpec} from "@/agent/sounds/SoundPreviewSpec"
import {ListenRequest, ProjectListen} from "./ListenRequest"
import type {RenderContext} from "./RenderContext"

type SwapRequest = Partial<Pick<ProjectListen, "bars" | "stems" | "viewOf" | "relate" | "band" | "fields">> & {
    readonly swap: MixSwap
    readonly views?: ReadonlyArray<string>
    readonly audio: boolean
}

export namespace SwapRenderer {
    export const create = (deps: RenderContext.Prepared) => {
        const {project, analyze, supportsImages, sandbox, render, resolveSpan, viewsOf, stemCount} = deps
        const buildVariation = deps.buildVariation ?? (isDefined(sandbox)
            ? (source: Project, unit: string, sound: SoundSpec, warnings: Array<string>, phrase?: MixPhrase) =>
                MixVariations.build(sandbox.host, sandbox.env(), source, unit, sound, warnings, phrase)
            : undefined)
        const buildMuted = deps.buildMuted ?? MixVariations.buildMuted
        return async (request: SwapRequest, signal?: AbortSignal): Promise<AgentToolResult> => {
            const {swap, bars: requestedBars, stems: listedStems, viewOf = [], relate, band, fields, views = [], audio} = request
            const viewStems = ListenRequest.viewStems(viewOf, relate)
            signal?.throwIfAborted()
            if (!isDefined(buildVariation) && swap.variations.some(({kind}) => kind === "sound")) {return AgentToolResult.failure("'swap' is not available here")}
            const source = project()
            const planned = tryCatch(() => resolveSpan(source, requestedBars))
            if (planned.status === "failure") {return AgentToolResult.failure(AgentJson.errorMessage(planned.error))}
            const range = MixVariations.validateRange(swap, planned.value)
            if (range.isFailure()) {return AgentToolResult.failure(range.failureReason())}
            const {bars, musicalFrames, startPpqn, endPpqn} = planned.value
            const seconds = musicalFrames / AgentRenderer.DefaultSampleRate
            const renders = swap.variations.length + 1
            if (MixVariations.renderSeconds(swap.variations.length, seconds) > ListenRequest.SwapBudgetSeconds) {
                return AgentToolResult.failure(`${renders} renders x ${Math.round(seconds)} s exceed ${ListenRequest.SwapBudgetSeconds} s for 'swap'.`)
            }
            if (audio && renders * seconds > ListenRequest.AudioSeconds) {
                return AgentToolResult.failure(`${renders} clips x ${Math.round(seconds)} s exceed ${ListenRequest.AudioSeconds} s of audio for 'hear'.`)
            }
            const focusStems = [swap.unit, ...viewStems].filter((label, index, array) => array.indexOf(label) === index)
            const stems: StemRequest = Array.isArray(listedStems) ? [...listedStems, ...focusStems.filter(label => !listedStems.includes(label))]
                : stemCount(source) * seconds <= ListenRequest.StemBudgetSeconds ? "all" : focusStems
            const overlay = ListenRequest.overlayChannels(viewOf, relate)
            const overlaid = overlay.length === 1 && overlay[0] === ListenRequest.MixTarget ? [swap.unit, ListenRequest.MixTarget] : overlay
            const variations: ReadonlyArray<Optional<MixVariation>> = [undefined, ...swap.variations]
            const notes: Array<string> = []
            type Rendered = {
                label: string, muted: boolean, render: Optional<AgentRender>, error: Optional<string>, seconds: number, setup: ReadonlyArray<string>
            }
            const buildOf = (variation: MixVariation, setup: Array<string>): Promise<Project> => variation.kind === "mute"
                ? Promise.resolve().then(() => buildMuted(source, swap.unit))
                : isDefined(buildVariation) ? buildVariation(source, swap.unit, variation.sound, setup,
                    isDefined(variation.notes) ? {notes: variation.notes, startPpqn, endPpqn} : undefined)
                    : Promise.reject(new Error("'swap' is not available here"))
            const rendered: Array<Rendered> = []
            for (const variation of variations) {
                signal?.throwIfAborted()
                const label = variation?.label ?? MixVariations.CurrentLabel
                const muted = variation?.kind === "mute"
                const setup: Array<string> = []
                const built = isDefined(variation) ? await Promises.tryCatch(buildOf(variation, setup)) : undefined
                if (built?.status === "rejected") {
                    rendered.push({label, muted, render: undefined, error: `Setup failed: ${AgentJson.errorMessage(built.error)}`, seconds: 0, setup})
                    continue
                }
                const target = built?.status === "resolved" ? built.value : source
                if (signal?.aborted && target !== source) {target.terminate()}
                signal?.throwIfAborted()
                const started = performance.now()
                const result = await Promises.tryCatch(render(target, {bars, stems}, signal))
                if (target !== source) {target.terminate()}
                signal?.throwIfAborted()
                const elapsed = (performance.now() - started) / 1000
                rendered.push(result.status === "resolved"
                    ? {label, muted, render: result.value, error: undefined, seconds: elapsed, setup}
                    : {label, muted, render: undefined, error: `Render failed: ${AgentJson.errorMessage(result.error)}`, seconds: elapsed, setup})
            }
            const unitLower = swap.unit.toLowerCase()
            const wantsDescriptors = (fields?.includes("descriptors") ?? false)
                || (Array.isArray(listedStems) && listedStems.some(label => label.toLowerCase() === unitLower))
            const describe = wantsDescriptors && renders * seconds <= ListenRequest.DescribeBudgetSeconds
            if (wantsDescriptors && !describe) {
                notes.push(`Descriptors skipped: ${renders} renders x ${Math.round(seconds)} s exceed ${ListenRequest.DescribeBudgetSeconds} stem-seconds.`)
            }
            const measured = rendered.map(entry => {
                if (!isDefined(entry.render)) {return {...entry, analysis: undefined, sound: undefined}}
                const {render: result} = entry
                const analysed = tryCatch(() => analyze(result, undefined, false, {detail: "summary", perNoteChannel: undefined, relate}))
                const unitRender = result.stems.find(stem => stem.label.toLowerCase() === unitLower)
                const described = describe && isDefined(unitRender)
                    ? tryCatch(() => analyze({...result, stems: [unitRender]}, undefined, true, {detail: "summary", perNoteChannel: undefined}))
                    : undefined
                const stems = described?.status === "success" && Array.isArray(described.value.stems) ? described.value.stems : []
                const sound = stems.flatMap(stem => AgentJson.isJsonObject(stem) && isDefined(stem.sound) ? [stem.sound] : []).at(0)
                if (described?.status === "failure") {notes.push(`${entry.label}: ${AgentJson.errorMessage(described.error)}`)}
                return analysed.status === "success" ? {...entry, analysis: analysed.value, sound}
                    : {...entry, analysis: undefined, sound, error: AgentJson.errorMessage(analysed.error)}
            })
            const finite = (value: Optional<JsonValue>): Optional<number> =>
                typeof value === "number" && Number.isFinite(value) ? value : undefined
            const unitStemOf = (analysis: Optional<JsonObject>): Optional<JsonObject> => (Array.isArray(analysis?.stems) ? analysis.stems : [])
                .find((stem): stem is JsonObject => AgentJson.isJsonObject(stem) && typeof stem.label === "string" && stem.label.toLowerCase() === unitLower)
            const unitLufsOf = (analysis: Optional<JsonObject>): Optional<number> => finite(unitStemOf(analysis)?.lufs)
            const currentAnalysis = measured.find(entry => entry.label === MixVariations.CurrentLabel)?.analysis
            const original = unitLufsOf(currentAnalysis)
            const reference = original ?? measured.reduce<Optional<number>>((min, {analysis, muted}) => {
                if (muted) {return min}
                const lufs = unitLufsOf(analysis)
                return isDefined(lufs) && (!isDefined(min) || lufs < min) ? lufs : min
            }, undefined)
            const matching = isDefined(original)
                ? `gainToMatchDb matches the '${swap.unit}' stem to its original loudness.`
                : isDefined(reference)
                    ? `The original stem has no loudness reading. gainToMatchDb matches audible variations to the quietest stem (${reference} LUFS).`
                    : `No loudness reading for '${swap.unit}' in any variation. Stem matching is unavailable.`
            const pickKeys = (value: Optional<JsonValue>, keys: ReadonlyArray<string>): Optional<JsonObject> =>
                AgentJson.isJsonObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => keys.includes(key))) : undefined
            const currentMixLufs = finite(AgentJson.isJsonObject(currentAnalysis?.mix) ? currentAnalysis.mix.lufs : undefined)
            const currentSeconds = rendered.find(entry => entry.label === MixVariations.CurrentLabel && isDefined(entry.render))?.seconds
            const images: Array<string> = []
            const clips: Array<string> = []
            const requested = viewsOf(views)
            const drawViews = requested.length > 0 && supportsImages()
            if (requested.length > 0 && !drawViews) {notes.push("Views skipped because image output is unavailable.")}
            const summaries: Array<JsonObject> = []
            for (const {label, muted, render: result, error, seconds: elapsed, analysis, sound, setup} of measured) {
                if (!isDefined(result) || !isDefined(analysis)) {
                    summaries.push({label, error: error ?? "analysis failed", ...(setup.length > 0 ? {warnings: [...setup]} : {})})
                    continue
                }
                const lufs = unitLufsOf(analysis)
                const mixLufs = finite(AgentJson.isJsonObject(analysis.mix) ? analysis.mix.lufs : undefined)
                const gain = muted
                    ? isDefined(mixLufs) && isDefined(currentMixLufs) ? Math.round((currentMixLufs - mixLufs) * 10) / 10 : null
                    : isDefined(lufs) && isDefined(reference) ? Math.round((reference - lufs) * 10) / 10 : null
                const unitStem = unitStemOf(analysis)
                const masking = (Array.isArray(analysis.masking) ? analysis.masking : []).filter(entry => JSON.stringify(entry).toLowerCase().includes(`"${unitLower}"`))
                const dynamics = (result.dynamics ?? []).filter(reading => reading.unit === "Master" || reading.unit.toLowerCase() === unitLower)
                    .map(({unit, device, grAvgDb, grMaxDb, reducingShare}) => ({unit, device, grAvgDb, grMaxDb, reducingShare}))
                const indices: Array<int> = []
                const preview = isDefined(gain) && (audio || drawViews)
                    ? muted ? MixVariations.matchMix(result, 10 ** (gain / 20)) : MixVariations.matchUnit(result, swap.unit, 10 ** (gain / 20))
                    : result
                const clip = audio ? clips.push(AudioClip.encode(preview.mix, preview.sampleRate)) - 1 : undefined
                if (drawViews) {
                    const level = isDefined(gain) ? `${muted ? "mix " : ""}${gain.toFixed(1)} dB` : "unmatched"
                    for (const view of requested) {
                        const image = await Promises.tryCatch(view.render({
                            render: preview, notes: [], compact: false, title: `${label} (${level})`,
                            ...(view.multiChannel === true ? {channels: overlaid, band} : {})
                        }))
                        if (image.status === "resolved") {
                            indices.push(images.length)
                            images.push(image.value)
                        } else {
                            notes.push(`View '${view.key}' of '${label}' failed: ${AgentJson.errorMessage(image.error)}`)
                        }
                    }
                }
                const deviceErrors = result.warnings.filter(warning => warning.toLowerCase().startsWith(`${unitLower}:`))
                const density = pickKeys(analysis.density, ["overall", "flags", "note"])
                const densityDelta = label === MixVariations.CurrentLabel ? undefined : MixDensity.delta(currentAnalysis?.density, analysis.density)
                summaries.push({
                    label, ...(muted ? {muted: true, mixGainToMatchDb: gain} : {gainToMatchDb: gain}), renderSeconds: Math.round(elapsed * 100) / 100,
                    ...(label !== MixVariations.CurrentLabel && isDefined(currentSeconds) && currentSeconds > 0
                        ? {renderVsCurrent: Math.round(elapsed / currentSeconds * 100) / 100} : {}),
                    mix: pickKeys(analysis.mix, ["lufs", "truePeakDbtp", "crestDb", "lra", "lufsPerBar", "rmsPerBar", "lowRmsPerBar", "spectrumRegionsDb"]) ?? null,
                    unit: isDefined(unitStem) ? unitStem : null,
                    ...(isDefined(sound) ? {sound} : {}),
                    masking,
                    ...(isDefined(density) ? {density} : {}),
                    ...(isDefined(densityDelta) ? {densityDelta} : {}),
                    ...(isDefined(analysis.relations) ? {relations: analysis.relations} : {}),
                    ...(isDefined(analysis.loudnessDiagnosis) ? {loudnessDiagnosis: analysis.loudnessDiagnosis} : {}),
                    ...(dynamics.length > 0 ? {dynamics} : {}),
                    ...(deviceErrors.length > 0 ? {deviceErrors} : {}),
                    ...(setup.length > 0 ? {warnings: [...setup]} : {}),
                    ...(indices.length > 0 ? {images: indices, ...(isDefined(gain) ? {} : {imagesMatched: false})} : {}),
                    ...(isDefined(clip) ? {audio: clip, ...(isDefined(gain) ? {} : {audioMatched: false})} : {})
                })
            }
            if (clips.length > 0) {notes.push(`One clip per successful render in clipOrder. ${AudioClip.Hearing}`)}
            const payload: JsonObject = {
                ...ListenFields.takes(summaries),
                range: {bars: {from: bars.from, to: bars.to}, seconds: Math.round(seconds * 100) / 100},
                swap: {
                    unit: swap.unit,
                    note: `'${MixVariations.CurrentLabel}' is the unchanged project. ${matching} Gain applies to clips and views only. A null gain leaves them unmatched.`
                        + " renderSeconds measures offline wall time. renderVsCurrent is the ratio to the original render time."
                        + (swap.variations.some(({kind}) => kind === "mute")
                            ? " For muted variations mixGainToMatchDb matches the original mix loudness and densityDelta reports the change in density." : "")
                },
                variations: summaries,
                ...(notes.length > 0 ? {notes} : {})
            }
            const result = AgentToolResult.json(ListenFields.withLegends(ListenFields.applyVariations(payload, fields)))
            if (measured.every(entry => !isDefined(entry.analysis))) {return {...result, ok: false}}
            return AgentToolResult.withAudio(AgentToolResult.withImages(result, images), clips)
        }
    }
}
