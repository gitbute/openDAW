import {describe, expect, it} from "vitest"
import ts from "typescript"
import declarations from "@opendaw/studio-scripting/api.declaration?raw"
import library from "@opendaw/studio-scripting/library?raw"
import {EditorCompilerOptions, EditorLibraryUris} from "@/ui/pages/code-editor/EditorCompilerOptions"
import {TopLevelReturn} from "@/ui/pages/code-editor/TopLevelReturn"
import {ScriptReference} from "./ScriptReference"

// edit type-checks in Monaco's worker: noLib, our library.d.ts and the generated declarations, nothing else.
// This compiles the same files with the same options (the typescript package instead of Monaco's bundled copy), so a
// library regression (round 2: Math, Array, Number, Error missing) fails here instead of in every live script.

const ScriptUri = "file:///agent/edit.ts"

const diagnosticsOf = (code: string, standard: string = library): ReadonlyArray<string> => {
    const files = new Map<string, string>([
        [EditorLibraryUris.library, standard], [EditorLibraryUris.declarations, declarations], [ScriptUri, code]
    ])
    const host: ts.CompilerHost = {
        getSourceFile: (fileName, version) => {
            const text = files.get(fileName)
            return text === undefined ? undefined : ts.createSourceFile(fileName, text, version)
        },
        writeFile: () => {},
        getDefaultLibFileName: () => "lib.d.ts",
        getCurrentDirectory: () => "/",
        getCanonicalFileName: fileName => fileName,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        fileExists: fileName => files.has(fileName),
        readFile: fileName => files.get(fileName)
    }
    const program = ts.createProgram(Array.from(files.keys()), {...EditorCompilerOptions}, host)
    const source = program.getSourceFile(ScriptUri)
    return [...program.getGlobalDiagnostics(), ...program.getSemanticDiagnostics(source), ...program.getSyntacticDiagnostics(source)]
        .filter(({code}) => code !== TopLevelReturn)
        .map(({messageText}) => ts.flattenDiagnosticMessageText(messageText, "\n"))
}

describe("edit types in the editor's compiler setup", () => {
    it("compiles the example delivered with edit_project", () => {
        expect(diagnosticsOf(ScriptReference.Example)).toEqual([])
    })

    it("knows the standard library a script uses", () => {
        expect(diagnosticsOf([
            "const peak = Math.max(...[1, 2, 3].map(value => Math.abs(value)), Math.round(2.5), Math.log10(100))",
            "const steps = Array.from({length: 16}, (_, index) => index * 240).filter(step => step % 960 === 0)",
            "const sum = steps.reduce((total, step) => total + step, 0)",
            "const finite = Number.isFinite(peak) && !Number.isNaN(sum) && Number.parseFloat(\"1.5\") > 1",
            "const errors: Array<Error> = [new Error(\"boom\"), new RangeError(\"range\"), new TypeError(\"type\")]",
            "const byName = new Map<string, number>([[\"kick\", 36]])",
            "byName.set(\"snare\", 38)",
            "const kick: number | undefined = byName.get(\"kick\")",
            "const seen = new Set<string>(byName.keys())",
            "const matched = /^kick/i.test(\"Kick 909\") && /(\\d+)/.exec(\"Kick 909\") !== null",
            "const proto = Object.getPrototypeOf(errors[0])",
            "const names = Object.getOwnPropertyNames(proto).concat(Object.keys({a: 1}))",
            "const table = Object.fromEntries(Object.entries({a: 1}).map(([key, value]) => [key, value * 2]))",
            "const text = JSON.stringify({peak, sum, finite, kick, matched, names, table, size: seen.size}).padStart(4, \" \")",
            "const parts = \"a,b\".split(/,/).map(part => part.toUpperCase().trim())",
            "await Promise.all([Promise.resolve(1)])",
            "console.log(text, parts, errors.map(error => error.message).join(\", \"))",
            "return {text}"
        ].join("\n"))).toEqual([])
    })

    it("types the API without casts", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "project.chordTrack.addEvent({position: 0, degree: 2, shape: \"m9\"})",
            "const keys = (await openDAW.add(\"preset:5a1c0c52-3f0e-4c8e-9b4e-2f6c8d0a7e11\", project)).audioUnit",
            "keys.addAudioEffect(\"Compressor\").threshold = -18",
            "const vinyl = openDAW.findAudioEffect(keys, \"Werkstatt\")",
            "if (vinyl !== null) {vinyl.parameter(\"crackle\").value = 0.1}",
            "keys.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar})"
        ].join("\n"))).toEqual([])
    })

    it("types openDAW.add over a list of string ids by its target: an instrument with its unit, or an effect", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const out: Record<string, unknown> = {}",
            "for (const id of [\"preset:1e28a6f3-7b42-80bd-954d-e46026414169\", \"preset:17b30dda-11a7-8dee-b96a-add46ea241c8\"]) {",
            "    const sampler = await openDAW.add(id, project)",
            "    const unit = sampler.audioUnit",
            "    unit.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar})",
            "    if (sampler.key === \"Sampler\") {out[unit.label] = {groups: sampler.groups.length, zones: sampler.zones.length}}",
            "    const effect = await openDAW.add(String(\"stock:Reverb\"), unit)",
            "    effect.enabled = false",
            "}",
            "return out"
        ].join("\n"))).toEqual([])
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const id: string = \"preset:1e28a6f3-7b42-80bd-954d-e46026414169\"",
            "const sampler = await openDAW.add(id, project)",
            "const groups = sampler.instrument.groups"
        ].join("\n"))).toEqual([expect.stringContaining("Property 'instrument' does not exist on type 'AnyInstrument'")])
    })

    it("takes a Playfield pad as a sidechain source and gives a Euclid pattern a groove", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const drums = project.addInstrumentUnit(\"Playfield\", {label: \"Drums\"})",
            "const kick = drums.instrument.addPad(\"OpenDrumKick\", {}, {note: 36})",
            "const bass = project.addInstrumentUnit(\"Nano\", {label: \"Bass\"})",
            "bass.addAudioEffect(\"Compressor\").sideChain = kick",
            "const euclid = drums.addMIDIEffect(\"Euclid\")",
            "euclid.setGroove(0, project.groove)",
            "const groove = euclid.grooveOf(0)",
            "return groove === null ? null : groove.kind"
        ].join("\n"))).toEqual([])
    })

    it("assigns keyed instrument units to the plain unit type", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const unit: InstrumentAudioUnit = project.addInstrumentUnit(\"Nano\")",
            "const units: Array<InstrumentAudioUnit> = [unit, project.addInstrumentUnit(\"Apparat\")]",
            "const lead = project.findInstrumentUnit(\"Lead\", \"Vaporisateur\")",
            "if (lead !== null) {lead.instrument.cutoff = 1800; units.push(lead)}",
            "const any: InstrumentAudioUnit | null = project.findInstrumentUnit(\"Pad\")",
            "if (any !== null && any.instrument.key === \"Noop\") {any.setInstrument(\"Nano\")}",
            "const none: InstrumentAudioUnit | null = project.findInstrumentUnit(\"Pad\", undefined)",
            "const optional: \"Nano\" | undefined = Math.random() > 0.5 ? \"Nano\" : undefined",
            "const forwarded: InstrumentAudioUnit | null = project.findInstrumentUnit(\"Pad\", optional)",
            "console.log(none, forwarded)"
        ].join("\n"))).toEqual([])
    })

    it("rejects a WebCLAP key in setInstrument at compile time", () => {
        const errors = diagnosticsOf([
            "const project = await openDAW.getProject()",
            "project.addInstrumentUnit(\"Nano\").setInstrument(\"Wclap\")"
        ].join("\n"))
        expect(errors).toHaveLength(1)
        expect(errors[0]).toContain("\"Wclap\"")
    })

    it("still reports real type errors", () => {
        const errors = diagnosticsOf([
            "const count: number = \"many\"",
            "Math.nope(1)",
            "const project = await openDAW.getProject()",
            "project.chordTrack.addEvent({shape: \"m13\"})"
        ].join("\n"))
        expect(errors).toHaveLength(3)
        expect(errors.join("\n")).toMatch(/not assignable to type 'number'[\s\S]*nope[\s\S]*"m13"/)
    })

    it("has no lib but library.d.ts, as Monaco's worker", () => {
        const withoutMath = library.replace(/declare (var|const) Math\b/, "declare var MathGone")
        expect(withoutMath).not.toBe(library)
        expect(diagnosticsOf("const peak = Math.max(1, 2)", withoutMath).join("\n")).toContain("'Math' only refers to a type")
    })
})
