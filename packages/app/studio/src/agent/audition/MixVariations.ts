import {asInstanceOf, Attempt, Attempts, Class, int, isDefined, Optional, panic, UUID} from "@opendaw/lib-std"
import {PPQN} from "@opendaw/lib-dsp"
import {AudioSinkDeviceBox, AudioUnitBox, WclapInstrumentBox} from "@opendaw/studio-boxes"
import {InstrumentFactories, ProjectSkeleton} from "@opendaw/studio-adapters"
import {ApiImpl, InstrumentAudioUnit, ProjectImpl, ScriptHostProtocol, StockInstrumentKey} from "@opendaw/studio-scripting"
import {Project, ProjectEnv} from "@opendaw/studio-core"
import type {JsonObject, JsonValue} from "@/agent/AgentTool"
import {InspectUnits} from "@/agent/inspect/InspectUnits"
import type {AgentRender} from "@/agent/listen/AgentRender"
import type {RenderSpan} from "@/agent/listen/RenderTimeline"
import {AgentRenderer} from "@/agent/listen/AgentRenderer"
import {AuditionSandbox} from "./AuditionSandbox"
import {AuditionNote, AuditionSpec, SoundSpec} from "./AuditionSpec"

export type MixPhrase = Pick<RenderSpan, "startPpqn" | "endPpqn"> & {readonly notes: ReadonlyArray<AuditionNote>}

export type MixVariation =
    | { readonly kind: "sound", readonly label: string, readonly sound: SoundSpec, readonly notes: Optional<ReadonlyArray<AuditionNote>> }
    | { readonly kind: "mute", readonly label: string }

export type MixSwap = { readonly unit: string, readonly variations: ReadonlyArray<MixVariation> }

const isObject = (value: Optional<JsonValue>): value is JsonObject =>
    isDefined(value) && typeof value === "object" && !Array.isArray(value)

export namespace MixVariations {
    export const MaxVariations = 3
    export const CurrentLabel = "current"

    export const Schema: JsonObject = {
        type: "object",
        additionalProperties: false,
        description: "Renders the requested bars unchanged ('current') and in one project copy per variation."
            + " Device replaces the instrument. Preset, code and params apply to the resulting instrument."
            + " Notes default to the arrangement. Tape supports mute only.",
        properties: {
            unit: {type: "string", description: "Unit label as inspect lists it (an instrument unit unless every variation mutes)"},
            variations: {
                type: "array", minItems: 1, maxItems: MaxVariations,
                items: {
                    type: "object", additionalProperties: false,
                    properties: {
                        label: {type: "string"}, device: {type: "string"}, preset: {type: "string"}, code: {type: "string"},
                        params: AuditionSpec.ShortParamsSchema,
                        notes: {
                            ...AuditionSpec.NotesSchema,
                            description: "Replacement phrase, alone or with sound changes. Same note format as top-level notes. Position 0 is the range start. Position and duration must fit in the range in 16th steps."
                        },
                        mute: {type: "boolean", description: "Alone. Removes the unit, sends and sinks from the mix. Sidechains remain active."}
                    },
                    required: ["label"]
                }
            }
        },
        required: ["unit", "variations"]
    }

    const changesSound = ({device, preset, code, params}: SoundSpec): boolean =>
        isDefined(device) || isDefined(preset) || isDefined(code) || params.length > 0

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
            const changes = changesSound(sound.result())
            const hasNotes = Object.hasOwn(entry, "notes")
            if (mute === true) {
                if (changes || hasNotes) {return Attempts.err(`Variation '${name}' mutes the unit. Sound changes and notes belong in a variation of their own.`)}
                parsed.push({kind: "mute", label: name})
                continue
            }
            const notes = hasNotes ? AuditionSpec.parseNotes(entry.notes) : Attempts.ok(undefined)
            if (notes.isFailure()) {return Attempts.err(`Variation '${name}': ${notes.failureReason()}`)}
            if (!changes && !isDefined(notes.result())) {
                return Attempts.err(`Variation '${name}' changes nothing. Expected device, preset, code, params, notes or mute: true.`)
            }
            parsed.push({kind: "sound", label: name, sound: sound.result(), notes: notes.result()})
        }
        return Attempts.ok({unit: unit.trim(), variations: parsed})
    }

    export const validateRange = (swap: MixSwap, {startPpqn, endPpqn}: RenderSpan): Attempt<void, string> => {
        const duration = endPpqn - startPpqn
        const steps = duration / PPQN.SemiQuaver
        for (const variation of swap.variations) {
            if (variation.kind === "mute" || !isDefined(variation.notes)) {continue}
            const outside = variation.notes.findIndex(note => {
                const event = AuditionSandbox.noteEvent(note)
                return note.position + note.duration > steps || event.position + event.duration > duration
            })
            if (outside >= 0) {return Attempts.err(`Variation '${variation.label}' notes[${outside}] must fit within ${steps} 16th steps from the start of the range.`)}
        }
        return Attempts.Ok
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

    export const build = async (host: ScriptHostProtocol, env: ProjectEnv, source: Project, unitLabel: string,
                                sound: SoundSpec, warnings?: Array<string>, phrase?: MixPhrase): Promise<Project> => {
        const instruments = InspectUnits.list(source).filter(({adapter}) => adapter.isInstrument)
        const target = InspectUnits.find(instruments, unitLabel)
        if (target.isEmpty()) {
            const labels = instruments.map(entry => entry.label).join(", ")
            return panic(`'${unitLabel}' is no instrument unit. Instrument units: ${labels}`)
        }
        const uuid = UUID.toString(target.unwrap("target").adapter.uuid)
        return buildByUuid(host, env, source, uuid, sound, warnings, phrase)
    }

    export const buildByUuid = async (host: ScriptHostProtocol, env: ProjectEnv, source: Pick<Project, "toArrayBuffer">,
                                      uuid: string, sound: SoundSpec, warnings?: Array<string>, phrase?: MixPhrase): Promise<Project> => {
        const scripted = new ProjectImpl(host, ProjectSkeleton.decode(source.toArrayBuffer()), "A/B")
        const unit = scripted.instrumentUnits.find(entry => entry.uuid === uuid)
        if (!isDefined(unit)) {return panic(`Missing instrument unit '${uuid}' in project copy`)}
        if (unit.instrument.key === "Tape") {return panic(`'${unit.label}' plays audio regions (Tape). Only mute is available.`)}
        if (changesSound(sound)) {await vary(host, scripted, unit, sound, warnings)}
        if (isDefined(phrase)) {
            const {notes, startPpqn, endPpqn} = phrase
            scripted.context.edit(() => {
                for (const track of unit.noteTracks) {
                    for (const region of track.regions) {
                        if (region.position < endPpqn && region.complete > startPpqn) {region.mute = true}
                    }
                }
                const region = unit.addNoteTrack().addRegion({position: startPpqn, duration: endPpqn - startPpqn})
                region.addEvents(notes.map(AuditionSandbox.noteEvent))
            })
        }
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
