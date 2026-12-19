import {isAbsent, isDefined, Optional, panic, UUID} from "@opendaw/lib-std"
import type {Project} from "@opendaw/studio-core"
import {AgentJson, JsonObject} from "@/agent/AgentTool"
import {SoundPreviewSpec} from "@/agent/sounds/SoundPreviewSpec"
import {MixSwap, MixVariations} from "@/agent/sounds/MixVariations"
import {InspectUnits} from "@/agent/inspect/InspectUnits"
import {ListenRequest} from "./ListenRequest"
import type {BarRange} from "./RenderTimeline"

type Proposal = {readonly label: string, readonly code: string}

export type ComparisonRequest = ComparisonRequest.Proposals | {
    readonly kind: "swap"
    readonly bars: BarRange
    readonly audio: boolean
    readonly swap: MixSwap
}

export namespace ComparisonRequest {
    export type Proposals = {
        readonly kind: "proposals"
        readonly bars: BarRange
        readonly audio: boolean
        readonly proposals: ReadonlyArray<Proposal>
        readonly trackId: Optional<string>
    }

    const MaxBars = 8
    const Limit = MixVariations.MaxVariations
    const Properties = {
        bars: {
            type: "object", additionalProperties: false, required: ["from", "to"],
            description: "1-based inclusive, up to eight bars.",
            properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}}
        },
        trackId: {type: "string", description: "Instrument audio unit ID (units[].id in inspect_project). Required with sounds."},
        sounds: {
            type: "array", minItems: 1, maxItems: Limit,
            description: "One to three replacement sounds. Use preview_sounds candidates[].sound, including exact preset paths.",
            items: {
                type: "object", additionalProperties: false,
                properties: {
                    device: {type: "string"}, preset: {type: "string"}, code: {type: "string"},
                    params: SoundPreviewSpec.paramsSchema("Instrument")
                }
            }
        },
        changes: {
            type: "array", minItems: 1, maxItems: Limit,
            description: "Independent TypeScript proposals using the edit_project API. Each starts from the current project.",
            items: {
                type: "object", additionalProperties: false, required: ["label", "code"],
                properties: {label: {type: "string"}, code: {type: "string"}}
            }
        },
        swap: {...MixVariations.Schema, description: "Preview only. Try phrases (position and duration in sixteenths) or mutes."},
        audio: ListenRequest.AudioSchema
    }
    export const Schema: JsonObject = {
        type: "object", additionalProperties: false, required: ["bars"], properties: Properties
    }

    const only = (entry: JsonObject, allowed: ReadonlyArray<string>): void => {
        const unknown = Object.keys(entry).find(key => !allowed.includes(key))
        if (isDefined(unknown)) {panic(`Unknown comparison field '${unknown}'`)}
    }

    const proposal = (entry: JsonObject, index: number, trackId: Optional<string>): Proposal => {
        if (isAbsent(trackId)) {
            only(entry, ["label", "code"])
            const {label, code} = entry
            if (typeof label !== "string" || label.trim().length === 0 || typeof code !== "string" || code.trim().length === 0) {
                return panic("Each change needs a non-empty label and code")
            }
            return {label: label.trim(), code}
        }
        only(entry, ["device", "preset", "code", "params"])
        for (const key of ["device", "preset", "code"]) {
            const value = entry[key]
            if (Object.hasOwn(entry, key) && (typeof value !== "string" || value.trim().length === 0)) {
                return panic(`sounds[${index}].${key} must be a non-empty string`)
            }
        }
        if (Array.isArray(entry.params)) {
            for (const setting of entry.params) {
                if (AgentJson.isJsonObject(setting)) {only(setting, ["path", "value"])}
            }
        }
        const parsed = SoundPreviewSpec.parseSound(entry, `sounds[${index}]`)
        if (parsed.isFailure()) {return panic(parsed.failureReason())}
        const sound = parsed.result()
        const {device, preset, code, params} = sound
        if ([device, preset, code].every(isAbsent) && params.length === 0) {return panic("Empty sound proposal")}
        if (SoundPreviewSpec.isSample(device) && (isDefined(preset) || isDefined(code))) {
            return panic("A sample sound takes no preset or code")
        }
        const data = JSON.stringify({trackId, sound})
        return {
            label: `${index + 1}. ${preset ?? device ?? "current instrument"}`,
            code: [
                "const project = await openDAW.getProject()",
                "const data = " + data,
                "const units = project.instrumentUnits.filter(entry => entry.uuid === data.trackId)",
                "if (units.length !== 1) throw new Error('Instrument missing')",
                "await units[0].setSound(data.sound, {acceptLosses: true})"
            ].join("\n")
        }
    }

    export const parse = (args: JsonObject, source: Project): ComparisonRequest => {
        only(args, Object.keys(Properties))
        const {bars, changes, sounds, trackId} = args
        if (!AgentJson.isJsonObject(bars)) {return panic("Pass bars as {from, to}")}
        only(bars, ["from", "to"])
        const {from, to} = bars
        if (typeof from !== "number" || typeof to !== "number" || !Number.isSafeInteger(from) || !Number.isSafeInteger(to)
            || from < 1 || to < from || to - from >= MaxBars) {
            return panic("Use 1-based inclusive bars, at most eight per comparison")
        }
        const audio = Object.hasOwn(args, "audio") ? args.audio : false
        if (typeof audio !== "boolean") {return panic("audio must be a boolean")}
        const modes = ["swap", "changes", "sounds"].filter(key => Object.hasOwn(args, key))
        if (modes.length !== 1 || Object.hasOwn(args, "trackId") !== (modes[0] === "sounds")) {
            return panic("Pass exactly one of changes, trackId with sounds, or a preview-only swap")
        }
        if (modes[0] === "swap") {
            if (!AgentJson.isJsonObject(args.swap)) {return panic("swap requires {unit, variations}")}
            const swap = MixVariations.parse(args.swap)
            if (swap.isFailure()) {return panic(swap.failureReason())}
            return {kind: "swap", bars: {from, to}, audio, swap: swap.result()}
        }
        const entries = changes ?? sounds
        if (!Array.isArray(entries) || entries.length === 0 || entries.length > Limit) {
            return panic(`Pass 1 to ${Limit} alternatives`)
        }
        const target = typeof trackId === "string" ? trackId : undefined
        if (modes[0] === "sounds" && (isAbsent(target) || !InspectUnits.list(source)
            .some(({adapter}) => adapter.isInstrument && UUID.toString(adapter.uuid) === target))) {
            return panic("trackId must be an instrument unit ID from inspect_project")
        }
        const proposals = entries.map((entry: unknown, index) => AgentJson.isJsonObject(entry)
            ? proposal(entry, index, target) : panic("Each alternative must be an object"))
        if (new Set([MixVariations.CurrentLabel, ...proposals.map(entry => entry.label)]).size !== proposals.length + 1) {
            return panic("Use unique labels. 'current' names the original mix")
        }
        return {kind: "proposals", bars: {from, to}, audio, proposals, trackId: target}
    }
}
