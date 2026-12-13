import {asInstanceOf, Attempt, Attempts, Class, int, isDefined, Optional, panic, UUID} from "@opendaw/lib-std"
import {AudioSinkDeviceBox, AudioUnitBox, WclapInstrumentBox} from "@opendaw/studio-boxes"
import {InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {ApiImpl, InstrumentAudioUnit, ProjectImpl, ScriptHostProtocol, StockInstrumentKey} from "@opendaw/studio-scripting"
import {Project, ProjectEnv} from "@opendaw/studio-core"
import type {JsonObject, JsonValue} from "@/agent/AgentTool"
import type {AgentRender} from "@/agent/listen/AgentRender"
import {AgentRenderer} from "@/agent/listen/AgentRenderer"
import {AuditionSandbox} from "./AuditionSandbox"
import {AuditionSpec, SoundSpec} from "./AuditionSpec"

export type MixVariation =
    | { readonly kind: "sound", readonly label: string, readonly sound: SoundSpec }
    | { readonly kind: "mute", readonly label: string }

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
        description: "Project only. A/B inside the real arrangement: the bars render once as they are ('current') and once per variation,"
            + " each a copy of the project where only this unit changes, with the same stems and numbers (the unit's descriptors with"
            + " fields ['descriptors']). 'device' swaps the instrument (stock key or browse instrument/sample id; notes, effects,"
            + " sends and automation stay), else 'preset', 'code' and 'params' change the current one; matched on the unit's stem loudness"
            + " (gainToMatchDb). {label, mute: true} is the removal test: the mix without the unit (any unit; its sends and sinks removed,"
            + " sidechains it drives keep ducking), matched on mix loudness (mixGainToMatchDb), with densityDelta.",
        properties: {
            unit: {type: "string", description: "Unit label as inspect lists it (an instrument unit unless every variation mutes)"},
            variations: {
                type: "array", minItems: 1, maxItems: MaxVariations,
                items: {
                    type: "object", additionalProperties: false,
                    properties: {
                        label: {type: "string"}, device: {type: "string"}, preset: {type: "string"}, code: {type: "string"},
                        params: AuditionSpec.ShortParamsSchema, mute: {type: "boolean"}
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
            const {mute} = entry
            if (isDefined(mute) && typeof mute !== "boolean") {return Attempts.err(`'swap.variations[${index}].mute' must be true or false`)}
            const sound = AuditionSpec.parseSound(entry, `swap.variations[${index}]`)
            if (sound.isFailure()) {return Attempts.err(sound.failureReason())}
            const {device, preset, code, params} = sound.result()
            const changes = isDefined(device) || isDefined(preset) || isDefined(code) || params.length > 0
            if (mute === true) {
                if (changes) {return Attempts.err(`Variation '${name}' mutes the unit; device, preset, code and params belong in a variation of their own`)}
                parsed.push({kind: "mute", label: name})
                continue
            }
            if (!changes) {
                return Attempts.err(`Variation '${name}' changes nothing: give a device, preset, code or params, or mute: true`)
            }
            parsed.push({kind: "sound", label: name, sound: sound.result()})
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
        } else if (AuditionSpec.isSample(target)) {
            await AuditionSandbox.setSample(host, unit.setInstrument("Nano"), target)
        } else if (isDefined(target) && (target.startsWith("community:") || target.startsWith("soundfont:"))) {
            const addition = await host.fetchAddition(target)
            if (addition.type === "soundfont") {
                unit.setInstrument("Soundfont").file = {uuid: addition.uuid, name: addition.name}
            } else if (addition.type === "script" && addition.device === "Apparat") {
                unit.setInstrument("Apparat").code = addition.code
            } else {return panic(`${target} is not an instrument`)}
        } else if (isDefined(target) && target.startsWith("preset:")) {
            await api.applyPreset(unit, target)
        } else if (isDefined(target)) {
            if (!isInstrumentKey(target)) {return panic(`Unknown instrument '${target}': use an instrument id from browse`)}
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
        return AuditionSandbox.materialize(env, scripted)
    }

    /** The live project's copy without one unit: muted, its aux sends deleted and its audio sinks disabled. */
    export const buildMuted = (source: Project, unitLabel: string): Project => buildWithout(source, [unitLabel])

    /** The live project's copy without these units, each removed as in buildMuted. */
    export const buildWithout = (source: Project, unitLabels: ReadonlyArray<string>): Project => {
        const copy = source.copy()
        const units = AgentRenderer.stemLabels(copy)
        const entries = unitLabels.map(unitLabel => units.find(({label}) => label.toLowerCase() === unitLabel.trim().toLowerCase()))
        const unknown = unitLabels.filter((_label, index) => !isDefined(entries[index]))
        if (unknown.length > 0) {
            copy.terminate()
            return panic(`'${unknown.join("', '")}' ${unknown.length === 1 ? "is no unit" : "are no units"}. Units: ${units.map(({label}) => label).join(", ")}`)
        }
        const {boxGraph} = copy
        boxGraph.beginTransaction()
        entries.forEach(entry => {
            if (!isDefined(entry)) {return}
            const {unit} = entry
            unit.box.mute.setValue(true)
            unit.auxSends.adapters().forEach(send => send.box.delete())
            unit.audioEffects.ifSome(effects => effects.adapters().forEach(({box}) => {
                if (box instanceof AudioSinkDeviceBox) {box.enabled.setValue(false)}
            }))
        })
        boxGraph.endTransaction()
        return copy
    }

    export const renderSeconds = (variations: int, seconds: number): number => (variations + 1) * seconds

    /** The whole render (mix and stems) scaled by `factor`. */
    export const matchMix = (render: AgentRender, factor: number): AgentRender => {
        const scale = (channels: ReadonlyArray<Float32Array>) => channels.map(channel => channel.map(sample => sample * factor))
        return {...render, mix: scale(render.mix), stems: render.stems.map(stem => ({...stem, channels: scale(stem.channels)}))}
    }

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
