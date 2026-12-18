import {Attempt, Attempts, isDefined, Optional} from "@opendaw/lib-std"
import type {JsonObject, JsonValue} from "@/agent/AgentTool"
import {PitchFlag, PitchNote} from "@/agent/analysis/descriptors/PitchDescriptor"
import {ChannelRelation} from "@/agent/analysis/ChannelRelation"
import {ReferenceCompare} from "@/agent/analysis/ReferenceCompare"
import {SoundDescriptors} from "@/agent/analysis/SoundDescriptors"

export const ListenFieldNames = ["loudness", "spectrum", "stereo", "timing", "stems", "masking", "dynamics", "relations",
    "diagnosis", "reference", "load", "descriptors", "density"] as const

export type ListenField = typeof ListenFieldNames[number]

const MixKeys: Readonly<Record<string, ListenField>> = {
    lufs: "loudness", lra: "loudness", truePeakDbtp: "loudness", crestDb: "loudness", maxShortTermLufs: "loudness",
    lufsPerBar: "loudness", rmsPerBar: "loudness", lowRmsPerBar: "loudness", spectrumRegionsDb: "spectrum",
    thirdOctaveDb: "spectrum", stereoBands: "stereo", timing: "timing", sound: "descriptors"
}

const AnalysisKeys: Readonly<Record<string, ListenField>> = {
    masking: "masking", relations: "relations", loudnessDiagnosis: "diagnosis", reference: "reference", density: "density"
}

const VariationKeys: Readonly<Record<string, ListenField>> = {
    unit: "stems", masking: "masking", relations: "relations", loudnessDiagnosis: "diagnosis", dynamics: "dynamics",
    sound: "descriptors", density: "density", densityDelta: "density"
}

const FactKeys: Readonly<Record<string, ListenField>> = {
    mixPeakDb: "loudness", stems: "stems", stemSource: "stems", scriptLoad: "load", dynamics: "dynamics"
}

const isObject = (value: Optional<JsonValue>): value is JsonObject =>
    isDefined(value) && typeof value === "object" && !Array.isArray(value)

const isField = (value: JsonValue): value is ListenField => ListenFieldNames.some(name => name === value)

const pick = (object: JsonObject, keep: (key: string) => boolean): JsonObject =>
    Object.fromEntries(Object.entries(object).filter(([key]) => keep(key)))

export namespace ListenFields {
    export const takes = (variations: ReadonlyArray<JsonObject>): JsonObject => {
        if (variations.length < 2) {return {}}
        const failed = variations.filter(entry => isDefined(entry.error) || entry.silent === true)
        const clips = variations.filter(entry => isDefined(entry.audio))
        return {
            ...(failed.length > 0 ? {unusable: failed.map(entry => entry.label)} : {}),
            ...(clips.length > 0 ? {clipOrder: clips.map(entry => entry.label)} : {})
        }
    }

    export const Summary: ReadonlyArray<ListenField> = ["loudness", "stereo", "diagnosis", "density", "reference", "relations"]
    export const Schema: JsonObject = {
        type: "array",
        items: {type: "string", enum: [...ListenFieldNames]},
        minItems: 1,
        description: "Project only. Select details alongside mixSummary, range, warnings, notes and views. Choose loudness (LUFS,"
            + " per-bar LUFS/RMS), spectrum, stereo, timing, stems (per-stem numbers), masking, dynamics (compressor and"
            + " Maximizer gain reduction), relations (the relate pairs), diagnosis (what limits loudness), reference, load (script CPU), descriptors, density (stems playing at once per band, onsets, entries and exits)."
    }

    const SwapFields = ListenFieldNames.filter(field => field !== "reference" && field !== "load" && field !== "stereo" && field !== "timing")
    export const SwapSchema: JsonObject = {
        type: "array",
        items: {type: "string", enum: [...SwapFields]},
        minItems: 1,
        description: "Only with swap. Filters each project render. Descriptors describe the selected unit."
    }

    export const parse = (value: Optional<JsonValue>, swap = false): Attempt<Optional<ReadonlyArray<ListenField>>, string> => {
        if (!isDefined(value)) {return Attempts.ok(undefined)}
        const names: ReadonlyArray<ListenField> = swap ? SwapFields : ListenFieldNames
        if (!Array.isArray(value) || value.length === 0 || !value.every(field => isField(field) && names.includes(field))) {
            return Attempts.err(`'fields' must be a list of ${names.map(name => `'${name}'`).join(" | ")}`)
        }
        return Attempts.ok(value.filter(isField))
    }

    /** The project payload limited to the fields (keys outside the mapping always stay). */
    export const apply = (payload: JsonObject, fields: Optional<ReadonlyArray<ListenField>>): JsonObject => {
        if (!isDefined(fields)) {return payload}
        const wanted = (field: Optional<ListenField>): boolean => !isDefined(field) || fields.includes(field)
        const facts = pick(payload, key => wanted(FactKeys[key]))
        const {analysis} = payload
        if (!isObject(analysis)) {return facts}
        const {mix, stems} = analysis
        const kept = pick(analysis, key => key !== "mix" && key !== "stems" && wanted(AnalysisKeys[key]))
        const describe = fields.includes("descriptors")
        const stemList = Array.isArray(stems) ? stems.filter(isObject) : []
        return {
            ...facts,
            analysis: {
                ...(isObject(mix) ? {mix: pick(mix, key => wanted(MixKeys[key]))} : {}),
                ...(fields.includes("stems") ? {stems: describe ? stemList : stemList.map(stem => pick(stem, key => key !== "sound"))}
                    : describe ? {stems: stemList.map(stem => pick(stem, key => key === "label" || key === "sound"))} : {}),
                ...kept
            }
        }
    }

    /** A 'swap' answer limited to the fields, per variation. */
    export const applyVariations = (payload: JsonObject, fields: Optional<ReadonlyArray<ListenField>>): JsonObject => {
        if (!isDefined(fields)) {return payload}
        const {variations} = payload
        if (!Array.isArray(variations)) {return payload}
        const wanted = (field: Optional<ListenField>): boolean => !isDefined(field) || fields.includes(field)
        return {
            ...payload,
            variations: variations.map(variation => !isObject(variation) ? variation : {
                ...pick(variation, key => wanted(VariationKeys[key])),
                ...(isObject(variation.mix) ? {mix: pick(variation.mix, key => key === "lufs" || wanted(MixKeys[key]))} : {})
            })
        }
    }

    /** The long pitch advice once per answer, when any reading carries the short flag. */
    export const withPitchNote = (payload: JsonObject): JsonObject =>
        JSON.stringify(payload).includes(PitchFlag) ? {...payload, pitchNote: PitchNote} : payload

    /** withPitchNote plus a legend for the relations, reference and sound descriptors the answer carries. */
    export const withLegends = (payload: JsonObject): JsonObject => {
        const text = JSON.stringify(payload)
        const legend: JsonObject = {
            ...(text.includes("\"relations\":[") ? {relations: ChannelRelation.Legend} : {}),
            ...(text.includes("\"reference\":{") ? {reference: ReferenceCompare.Legend} : {}),
            ...(text.includes("\"envelope\":{") ? {descriptors: SoundDescriptors.summaries().join("; ")} : {})
        }
        const noted = withPitchNote(payload)
        return Object.keys(legend).length > 0 ? {...noted, legend} : noted
    }
}
