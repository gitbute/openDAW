import {asInstanceOf, Attempt, Attempts, Class, int, isDefined, Optional, panic, UUID} from "@opendaw/lib-std"
import {AudioUnitBox, WclapInstrumentBox} from "@opendaw/studio-boxes"
import {InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {ApiImpl, InstrumentAudioUnit, ProjectImpl, ScriptHostProtocol, StockInstrumentKey} from "@opendaw/studio-scripting"
import {Project, ProjectEnv} from "@opendaw/studio-core"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"
import type {AgentRender} from "@/agent/listen/AgentRender"
import {AuditionSandbox} from "./AuditionSandbox"
import {AuditionSpec, SoundSpec} from "./AuditionSpec"

export type MixVariation = { readonly label: string, readonly sound: SoundSpec }

export type MixSwap = { readonly unit: string, readonly variations: ReadonlyArray<MixVariation> }

const isObject = (value: Optional<JsonValue>): value is JsonObject =>
    isDefined(value) && typeof value === "object" && !Array.isArray(value)

const NotePlayers: ReadonlyArray<string> = ["Tape"]

// A/B inside the real mix: each variation is the live project's copy with one unit's instrument swapped or changed
export namespace MixVariations {
    export const MaxVariations = 3
    export const CurrentLabel = "current"

    export const Schema: JsonObject = {
        type: "object",
        additionalProperties: false,
        description: "Project only. A/B inside the real arrangement: renders the requested bars once as they are ('current') and once per"
            + " variation, each a copy of the project where only this unit's instrument changes (the live project is never touched),"
            + " matched on the unit's own stem loudness, with the same stems and numbers (descriptors of the unit with fields ['descriptors']). A variation with 'device' swaps the instrument (stock key,"
            + " 'wclap:<clapId>' or 'preset:<uuid>' from browse; notes, effects, sends and automation of other devices stay),"
            + " without it 'preset', 'code' and 'params' apply to the unit's current instrument.",
        properties: {
            unit: {type: "string", description: "Label of the instrument unit to vary (as inspect_project lists it)"},
            variations: {
                type: "array", minItems: 1, maxItems: MaxVariations,
                items: {
                    type: "object", additionalProperties: false,
                    properties: {
                        label: {type: "string", description: "Short unique name"},
                        device: {type: "string", description: "Instrument to swap in: stock key, wclap:<clapId> or preset:<uuid>"},
                        preset: {type: "string", description: "Preset uuid (stock or user; for a WebCLAP one of its own preset names)"},
                        code: {type: "string", description: "Apparat code"},
                        params: AuditionSpec.paramsSchema("Instrument")
                    },
                    required: ["label"]
                }
            }
        },
        required: ["unit", "variations"]
    }

    export const parse = (value: JsonValue): Attempt<MixSwap, string> => {
        if (!isObject(value)) {return Attempts.err("'swap' must be {unit, variations}")}
        const {unit, variations} = value
        if (typeof unit !== "string" || unit.trim().length === 0) {return Attempts.err("'swap.unit' must be a unit label")}
        if (!Array.isArray(variations) || variations.length === 0) {return Attempts.err("'swap.variations' must be a non-empty list")}
        if (variations.length > MaxVariations) {return Attempts.err(`'swap' takes at most ${MaxVariations} variations (plus 'current')`)}
        const parsed: Array<MixVariation> = []
        for (const [index, entry] of variations.entries()) {
            if (!isObject(entry)) {return Attempts.err(`'swap.variations[${index}]' must be an object`)}
            const {label} = entry
            if (typeof label !== "string" || label.trim().length === 0) {return Attempts.err(`'swap.variations[${index}].label' must be a non-empty string`)}
            const name = label.trim()
            if (name === CurrentLabel || parsed.some(variation => variation.label === name)) {
                return Attempts.err(`Variation label '${name}' is taken ('${CurrentLabel}' is the project as it is)`)
            }
            const sound = AuditionSpec.parseSound(entry, `swap.variations[${index}]`)
            if (sound.isFailure()) {return Attempts.err(sound.failureReason())}
            const {device, preset, code, params} = sound.result()
            if (!isDefined(device) && !isDefined(preset) && !isDefined(code) && params.length === 0) {
                return Attempts.err(`Variation '${name}' changes nothing: give a device, preset, code or params`)
            }
            parsed.push({label: name, sound: sound.result()})
        }
        return Attempts.ok({unit: unit.trim(), variations: parsed})
    }

    const boxOf = <T>(scripted: ProjectImpl, uuid: string, type: Class<T>): T =>
        asInstanceOf(scripted.context.boxGraph.findBox(UUID.parse(uuid)).unwrap(`No box ${uuid}`), type)

    const isWclap = (id: string): id is `wclap:${string}` => id.startsWith("wclap:")

    const isInstrumentKey = (key: string): key is StockInstrumentKey => key !== "Wclap" && Object.hasOwn(InstrumentFactories.Named, key)

    // the plugin arrives on a unit of its own, then moves into the varied unit, which keeps its tracks, chain and routing
    const swapToWclap = async (host: ScriptHostProtocol, scripted: ProjectImpl, unit: InstrumentAudioUnit,
                               id: `wclap:${string}`): Promise<void> => {
        const label = unit.label
        const plugin = await new ApiImpl(host).add(id, scripted)
        if (plugin.key !== "Wclap" || plugin.audioUnit.kind !== "instrument") {return panic(`${id} is not an instrument`)}
        const carrier = plugin.audioUnit
        const unitBox = boxOf(scripted, unit.uuid, AudioUnitBox)
        const pluginBox = boxOf(scripted, plugin.uuid, WclapInstrumentBox)
        scripted.context.edit(() => {
            unitBox.input.pointerHub.incoming().forEach(pointer => pointer.box.delete())
            pluginBox.host.refer(unitBox.input)
            pluginBox.label.setValue(label)
        })
        carrier.remove()
    }

    const vary = async (host: ScriptHostProtocol, scripted: ProjectImpl, unit: InstrumentAudioUnit, {device, preset, code, params}: SoundSpec,
                        warnings: Optional<Array<string>>): Promise<void> => {
        const label = unit.label
        const api = new ApiImpl(host)
        const target = device?.replace(/^stock:/, "")
        if (isDefined(target) && isWclap(target)) {
            await swapToWclap(host, scripted, unit, target)
        } else if (isDefined(target) && target.startsWith("preset:")) {
            await api.applyPreset(unit, target)
        } else if (isDefined(target)) {
            if (!isInstrumentKey(target)) {return panic(`Unknown instrument '${target}': a stock key, wclap:<clapId> or preset:<uuid>`)}
            unit.setInstrument(target)
        }
        const instrument = unit.instrument
        if (isDefined(preset)) {
            if (instrument.key === "Wclap") {await instrument.loadPreset(preset)} else {await api.applyPreset(unit, preset)}
        }
        const current = unit.instrument
        if (isDefined(code)) {
            if (current.key !== "Apparat") {return panic(`'code' needs an Apparat instrument, '${label}' plays ${current.key}`)}
            current.code = code
        }
        if (current.key === "Wclap") {
            await AuditionSandbox.applyWclapParams(current, params, `params (${label})`, warnings)
        } else {
            AuditionSandbox.applyParams(current, params, `params (${label})`, warnings)
        }
        if (unit.label !== label) {unit.label = label}
    }

    /** The live project's copy with the variation applied; unknown parameter paths land in `warnings` when given. */
    export const build = async (host: ScriptHostProtocol, env: ProjectEnv, source: Project, unitLabel: string,
                                sound: SoundSpec, warnings?: Array<string>): Promise<Project> => {
        const scripted = new ProjectImpl(host, ProjectSkeleton.decode(source.toArrayBuffer() as ArrayBuffer), "A/B")
        const unit = scripted.findInstrumentUnit(unitLabel)
        if (unit === null) {
            const labels = scripted.instrumentUnits.map(entry => entry.label).join(", ")
            return panic(`'${unitLabel}' is no instrument unit. Instrument units: ${labels}`)
        }
        if (NotePlayers.includes(unit.instrument.key)) {return panic(`'${unitLabel}' plays audio regions (${unit.instrument.key}), it has no instrument to swap`)}
        await vary(host, scripted, unit, sound, warnings)
        const skeleton = ProjectSkeleton.decode(ProjectSkeleton.encode(scripted.context.skeleton.boxGraph))
        return Project.fromSkeleton(env, skeleton)
    }

    export const renderSeconds = (variations: int, seconds: number): number => (variations + 1) * seconds

    /** The render with one unit's stem scaled by `factor`, also inside the mix (past a master limiter only approximately). */
    export const matchUnit = (render: AgentRender, unit: string, factor: number): AgentRender => {
        const lower = unit.toLowerCase()
        const stem = render.stems.find(entry => entry.label.toLowerCase() === lower)
        if (!isDefined(stem)) {return render}
        const mix = render.mix.map((channel, index) => {
            const own = stem.channels[index] ?? stem.channels[0]
            return channel.map((sample, frame) => sample + (factor - 1) * (own?.[frame] ?? 0))
        })
        const stems = render.stems.map(entry => entry === stem
            ? {...entry, channels: entry.channels.map(channel => channel.map(sample => sample * factor))} : entry)
        return {...render, mix, stems}
    }
}
