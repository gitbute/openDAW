import {int, isDefined, panic, tryCatch, UUID} from "@opendaw/lib-std"
import {PPQN} from "@opendaw/lib-dsp"
import {ProjectSkeleton, ScriptCompiler} from "@opendaw/studio-adapters"
import {ApparatDeviceBox, WerkstattDeviceBox} from "@opendaw/studio-boxes"
import {ApiImpl, InstrumentAudioUnit, ProjectImpl, ScriptHostProtocol, SoundParameters} from "@opendaw/studio-scripting"
import {PluginLoader, Project, ProjectEnv} from "@opendaw/studio-core"
import {OdplugCatalog} from "@/agent/catalog/OdplugCatalog"
import {PhraseNote, EffectSpec, SoundSpec} from "./SoundPreviewSpec"

export type SandboxSpec = {
    readonly sound: SoundSpec
    readonly effects: ReadonlyArray<EffectSpec>
    readonly notes: ReadonlyArray<PhraseNote>
    readonly bpm: number
    readonly bars: int
}

type ScriptKind = { readonly tag: "apparat" | "werkstatt", readonly code: string }

export namespace SoundSandbox {
    export const UnitLabel = "Sound"

    export const describeError = (error: unknown): string => error instanceof Error ? error.message : String(error)

    const isWclap = (device: string): device is `wclap:${string}` => device.startsWith("wclap:")

    export const addEffect = async (host: ScriptHostProtocol, unit: InstrumentAudioUnit, {device, code, params}: EffectSpec,
                                    index: int, warnings?: Array<string>): Promise<void> => {
        const subject = `effects[${index}] (${device})`
        if (device.startsWith("odplug:")) {
            if (isDefined(code)) {return panic(`${subject}: 'code' needs a Werkstatt effect`)}
            if (OdplugCatalog.find(device).kind !== "audio-effect") {return panic(`${subject} is not an audio effect`)}
            const effect = await new ApiImpl(host).add(device, unit)
            return SoundParameters.applyParams(effect, params, subject, warnings)
        }
        if (isWclap(device)) {
            const plugin = await new ApiImpl(host).add(device, unit)
            if (plugin.key !== "Wclap") {return panic(`${subject} is not an audio effect`)}
            return SoundParameters.applyWclapParams(plugin, params, subject, warnings)
        }
        if (!SoundParameters.isStockAudioEffect(device)) {return panic(`${subject} is not an audio effect`)}
        const effect = unit.addAudioEffect(device)
        if (isDefined(code)) {
            if (effect.key !== "Werkstatt") {return panic(`${subject}: 'code' needs a Werkstatt effect`)}
            effect.code = code
        }
        SoundParameters.applyParams(effect, params, subject, warnings)
    }

    export const noteEvent = ({pitch, position, duration, velocity}: PhraseNote) => ({
        pitch, velocity,
        position: Math.round(position * PPQN.SemiQuaver),
        duration: Math.max(1, Math.round(duration * PPQN.SemiQuaver))
    })

    export const build = async (host: ScriptHostProtocol, env: ProjectEnv, {sound, effects, notes, bpm, bars}: SandboxSpec,
                                warnings?: Array<string>): Promise<Project> => {
        const scripted = new ProjectImpl(host, ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false}), "Sound preview")
        scripted.bpm = bpm
        const unit = await new ApiImpl(host).addSound(scripted, sound, {label: UnitLabel, warnings})
        for (const [index, effect] of effects.entries()) {await addEffect(host, unit, effect, index, warnings)}
        const track = unit.noteTracks.at(0) ?? unit.addNoteTrack()
        track.addRegion({position: 0, duration: bars * PPQN.Bar}).addEvents(notes.map(noteEvent))
        return materialize(env, scripted)
    }

    export const materialize = async (env: ProjectEnv, scripted: ProjectImpl): Promise<Project> => {
        const graph = scripted.context.skeleton.boxGraph
        await PluginLoader.ensure(PluginLoader.idsOf(graph.boxes().map(box => box.name)))
        return Project.fromSkeleton(env, ProjectSkeleton.decode(ProjectSkeleton.encode(graph)))
    }

    const scriptOf = (box: unknown): ReadonlyArray<ScriptKind> => {
        if (box instanceof ApparatDeviceBox) {return [{tag: "apparat", code: box.code.getValue()}]}
        if (box instanceof WerkstattDeviceBox) {return [{tag: "werkstatt", code: box.code.getValue()}]}
        return []
    }

    // Parses (never runs) each script exactly as the offline engine will load it
    export const scriptErrors = (project: Project): ReadonlyArray<string> =>
        project.boxGraph.boxes().flatMap(box => scriptOf(box)).flatMap(({tag, code}) => {
            const match = code.match(new RegExp(`^// @${tag} (\\w+) (\\d+) (\\d+)\n`))
            const userCode = isDefined(match) ? code.slice(match[0].length) : code
            const wrapped = ScriptCompiler.wrap({headerTag: tag, registryName: `${tag}Processors`, functionName: tag},
                UUID.toString(UUID.generate()), 1, userCode)
            const parsed = tryCatch(() => new Function(wrapped))
            return parsed.status === "failure" ? [`${tag === "apparat" ? "Apparat" : "Werkstatt"} code does not compile: ${describeError(parsed.error)}`] : []
        })
}
