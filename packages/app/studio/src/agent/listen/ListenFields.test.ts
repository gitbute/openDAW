import {describe, expect, it} from "vitest"
import type {JsonObject} from "@opendaw/studio-codex"
import {ListenFields} from "./ListenFields"
import {PitchFlag, PitchNote} from "@/agent/analysis/descriptors/PitchDescriptor"

const payload: JsonObject = {
    range: {bars: {from: 1, to: 2}}, mixPeakDb: -1, stems: [{label: "Bass"}], stemSource: "isolated", scriptLoad: [],
    dynamics: [{unit: "Master"}], warnings: [], views: [],
    analysis: {
        mix: {lufs: -9, lufsPerBar: [-9], rmsPerBar: [-12], spectrumRegionsDb: {}, thirdOctaveDb: [], stereoBands: [], timing: null},
        stems: [{label: "Bass", lufs: -12, sound: {pitch: {warning: `centsOff unreliable, ${PitchFlag}`}}}],
        masking: [], relations: [{pair: ["Kick", "Bass"]}], loudnessDiagnosis: {verdict: "x"}, warnings: []
    }
}

describe("ListenFields", () => {
    it("parses known field names only", () => {
        expect(ListenFields.parse(undefined).result()).toBeUndefined()
        expect(ListenFields.parse(["loudness", "relations"]).result()).toEqual(["loudness", "relations"])
        expect(ListenFields.parse(["loudness", "everything"]).isFailure()).toBe(true)
        expect(ListenFields.parse([]).isFailure()).toBe(true)
    })
    it("keeps only the requested parts, always range, warnings and views", () => {
        const trimmed = ListenFields.apply(payload, ["loudness", "relations"])
        expect(Object.keys(trimmed).sort()).toEqual(["analysis", "mixPeakDb", "range", "views", "warnings"])
        expect(trimmed.analysis).toEqual({mix: {lufs: -9, lufsPerBar: [-9], rmsPerBar: [-12]}, relations: [{pair: ["Kick", "Bass"]}], warnings: []})
        const described = ListenFields.apply(payload, ["descriptors"]).analysis as JsonObject
        expect(described.stems).toEqual([{label: "Bass", sound: {pitch: {warning: `centsOff unreliable, ${PitchFlag}`}}}])
        expect(JSON.stringify(ListenFields.apply(payload, ["dynamics"])).length).toBeLessThan(JSON.stringify(payload).length / 2)
        expect(ListenFields.apply(payload, undefined)).toBe(payload)
    })
    it("adds the pitch note once when any reading carries the short flag", () => {
        expect(ListenFields.withPitchNote(payload).pitchNote).toBe(PitchNote)
        expect(ListenFields.withPitchNote({analysis: {}}).pitchNote).toBeUndefined()
    })
})
