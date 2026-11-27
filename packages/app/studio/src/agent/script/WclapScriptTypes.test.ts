import {describe, expect, it} from "vitest"
import {existsSync, readFileSync} from "node:fs"
import {dirname, join} from "node:path"
import {fileURLToPath} from "node:url"
import ts from "typescript"
import {Optional} from "@opendaw/lib-std"

// A run_script using WebCLAPs type-checks against the generated API without casts: openDAW.add("wclap:...") is a
// WebCLAP device, its parameters take modulators and value tracks with nativeValue

const scriptingSource = fileURLToPath(new URL("../../../../../studio/scripting/src/", import.meta.url))
const declarationsPath = `${scriptingSource}api.declaration.d.ts`
const declarations = existsSync(declarationsPath) ? readFileSync(declarationsPath, "utf-8") : null

const libDirectory = dirname(ts.getDefaultLibFilePath({}))

const libFile = (fileName: string): Optional<string> => {
    const path = join(libDirectory, fileName.replace(/^\//, ""))
    return /^\/lib\.[\w.]+\.d\.ts$/.test(fileName) && existsSync(path) ? readFileSync(path, "utf-8") : undefined
}

const diagnosticsOf = (code: string): ReadonlyArray<string> => {
    const files = new Map<string, string>([
        ["/main.ts", `export {}\n${code}`], ["/library.d.ts", readFileSync(`${scriptingSource}library.d.ts`, "utf-8")],
        ["/opendaw.d.ts", declarations ?? ""]
    ])
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, lib: ["lib.es2023.d.ts"], strict: true, noEmit: true
    }
    const host: ts.CompilerHost = {
        getSourceFile: (fileName, version) => {
            const text = files.get(fileName) ?? libFile(fileName)
            return text === undefined ? undefined : ts.createSourceFile(fileName, text, version)
        },
        writeFile: () => {},
        getDefaultLibFileName: () => "/lib.es2023.d.ts",
        getDefaultLibLocation: () => "/",
        getCurrentDirectory: () => "/",
        getCanonicalFileName: fileName => fileName,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        fileExists: fileName => files.has(fileName) || libFile(fileName) !== undefined,
        readFile: fileName => files.get(fileName) ?? libFile(fileName)
    }
    const program = ts.createProgram(Array.from(files.keys()), options, host)
    return program.getSemanticDiagnostics(program.getSourceFile("/main.ts"))
        .map(({messageText}) => ts.flattenDiagnosticMessageText(messageText, "\n"))
}

describe.skipIf(declarations === null)("WebCLAP script types", () => {
    it("needs no casts for parameters, modulation, automation, texts and presets", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const synth = await openDAW.add(\"wclap:com.charlieculbert.mno\", project)",
            "const parameters = await synth.ready()",
            "const decay = synth.parameter(\"Envelope 2/Decay\")",
            "decay.value = 0.4",
            "const shown: string | null = decay.text",
            "await synth.parameter(1296957441).setText(\"2\")",
            "const lfo = project.addModulator(\"LFO\")",
            "lfo.assign(decay, \"value\", 0.5)",
            "const lane = synth.audioUnit.addValueTrack(decay, \"value\")",
            "lane.addRegion({position: 0, duration: PPQN.Bar}).addEvents([{position: 0, nativeValue: 0.2}, {position: PPQN.Bar, nativeValue: 2}])",
            "const names: ReadonlyArray<string> = await synth.presets()",
            "await synth.loadPreset(names[0])",
            "const comp = await openDAW.add(\"wclap:com.zlaudio.zlcompressor\", synth.audioUnit)",
            "await comp.ready()",
            "await comp.parameter(\"Threshold (dB)\").setText(\"-18\")",
            "console.log(parameters.map(parameter => `${parameter.path} ${parameter.kind} ${parameter.steps.length} ${shown}`))"
        ].join("\n"))).toEqual([])
    })

    it("types openDAW.add by its id without casts", () => {
        expect(diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const korpus = await openDAW.add(\"stock:Korpus\", project)",
            "korpus.exciter = 2",
            "const ducker = await openDAW.add(\"stock:Compressor\", korpus.audioUnit)",
            "ducker.threshold = -24",
            "const arp = await openDAW.add(\"stock:Arpeggio\", korpus.audioUnit)",
            "arp.mode = 3",
            "const surge = await openDAW.add(\"wclap:org.surge-synth-team.surge-xt\", project)",
            "const key: \"Wclap\" = surge.key",
            "await surge.loadPreset(\"Leads/Scream Lead\")",
            "const plate = await openDAW.add(\"wclap:com.acme.plate\", surge.audioUnit)",
            "await plate.ready()",
            "const shaper = await openDAW.add(\"community:my-shaper\", surge.audioUnit)",
            "const code: string = shaper.userCode",
            "const synth = await openDAW.add(\"community:my-synth\", project)",
            "const apparat: \"Apparat\" = synth.key",
            "const rhodes = (await openDAW.add(\"preset:5a1c0c52-3f0e-4c8e-9b4e-2f6c8d0a7e11\", project)).audioUnit",
            "rhodes.output = null",
            "rhodes.addAudioEffect(\"Compressor\").threshold = -20",
            "rhodes.noteTracks[0].addRegion({position: 0, duration: PPQN.Bar})",
            "const chain = await openDAW.add(\"preset:5a1c0c52-3f0e-4c8e-9b4e-2f6c8d0a7e12\", rhodes, 0)",
            "chain.enabled = false",
            "const vinyl = openDAW.findAudioEffect(rhodes, \"Werkstatt\", \"Vinyl\")",
            "if (vinyl !== null) {vinyl.parameter(\"crackle\").value = 0.2}",
            "const limiter = openDAW.findAudioEffect(rhodes, \"Wclap\")",
            "if (limiter !== null) {await limiter.ready()}",
            "const lead = project.findInstrumentUnit(\"Lead\", \"Apparat\")",
            "if (lead !== null) {lead.instrument.code = vinyl?.userCode ?? \"\"}",
            "if (rhodes.hasInstrument(\"Apparat\")) {rhodes.instrument.code = \"\"}",
            "console.log(key, code, apparat, plate.parameter(\"Mix\").value)"
        ].join("\n"))).toEqual([])
    })

    it("still rejects paths a WebCLAP parameter does not automate", () => {
        const errors = diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const synth = await openDAW.add(\"wclap:x\", project)",
            "synth.audioUnit.addValueTrack(synth.parameter(\"Cutoff\"), \"min\")"
        ].join("\n"))
        expect(errors.join("\n")).toContain("\"min\"")
    })
})
