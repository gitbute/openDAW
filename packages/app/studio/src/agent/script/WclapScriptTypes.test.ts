import {describe, expect, it} from "vitest"
import {existsSync, readFileSync} from "node:fs"
import {fileURLToPath} from "node:url"
import ts from "typescript"

// A run_script using WebCLAPs type-checks against the generated API without casts: openDAW.add("wclap:...") is a
// WebCLAP device, its parameters take modulators and value tracks with nativeValue

const scriptingSource = fileURLToPath(new URL("../../../../../studio/scripting/src/", import.meta.url))
const declarationsPath = `${scriptingSource}api.declaration.d.ts`
const declarations = existsSync(declarationsPath) ? readFileSync(declarationsPath, "utf-8") : null

const diagnosticsOf = (code: string): ReadonlyArray<string> => {
    const files = new Map<string, string>([
        ["/main.ts", `export {}\n${code}`], ["/library.d.ts", readFileSync(`${scriptingSource}library.d.ts`, "utf-8")],
        ["/opendaw.d.ts", declarations ?? ""]
    ])
    const options: ts.CompilerOptions = {
        target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, noLib: true, strict: true, noEmit: true
    }
    const host: ts.CompilerHost = {
        getSourceFile: (fileName, version) => {
            const text = files.get(fileName)
            return text === undefined ? undefined : ts.createSourceFile(fileName, text, version)
        },
        writeFile: () => {},
        getDefaultLibFileName: () => "/library.d.ts",
        getCurrentDirectory: () => "/",
        getCanonicalFileName: fileName => fileName,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        fileExists: fileName => files.has(fileName),
        readFile: fileName => files.get(fileName)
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

    it("still rejects paths a WebCLAP parameter does not automate", () => {
        const errors = diagnosticsOf([
            "const project = await openDAW.getProject()",
            "const synth = await openDAW.add(\"wclap:x\", project)",
            "synth.audioUnit.addValueTrack(synth.parameter(\"Cutoff\"), \"min\")"
        ].join("\n"))
        expect(errors.join("\n")).toContain("\"min\"")
    })
})
