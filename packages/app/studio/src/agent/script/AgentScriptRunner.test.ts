import {describe, expect, it, vi} from "vitest"
import {existsSync, readFileSync} from "node:fs"
import {dirname, join} from "node:path"
import {fileURLToPath} from "node:url"
import ts from "typescript"
import {BoxEditing} from "@opendaw/lib-box"
import {asInstanceOf, isDefined, isNull, Option, Optional, panic, UUID} from "@opendaw/lib-std"
import {ProjectSkeleton} from "@opendaw/studio-adapters"
import {ApparatDeviceBox, ProjectMetaBox, SelectionBox} from "@opendaw/studio-boxes"
import {AgentScriptExecutor, ScriptHostProtocol} from "@opendaw/studio-scripting"
import {ScriptCompilation, ScriptCompiler} from "@/script/ScriptCompiler"
import {ScriptDiagnostics} from "@/script/ScriptDiagnostics"
import {ScriptEdits} from "@/script/ScriptEdits"
import {ScriptExcerpt} from "@/script/ScriptExcerpt"
import {ScriptSourceMap} from "@/script/ScriptSourceMap"
import {AgentScriptEnvironment, AgentScriptRunner} from "./AgentScriptRunner"
import {EditProject} from "./EditProject"
import {ScriptReference} from "./ScriptReference"

// Monaco's TS worker cannot run under vitest. The runner takes its compiler as a seam, so these tests compile with
// the typescript package: transpile-only for runtime cases, a real program (the ES2023 lib, library.d.ts, plus the
// generated API declarations when present) for type errors. Execution runs the real worker-side executor in-process.

const scriptingSource = fileURLToPath(new URL("../../../../../studio/scripting/src/", import.meta.url))
const library = readFileSync(`${scriptingSource}library.d.ts`, "utf-8")
const declarationsPath = `${scriptingSource}api.declaration.d.ts`
const declarations = existsSync(declarationsPath) ? readFileSync(declarationsPath, "utf-8") : null
const libDirectory = dirname(ts.getDefaultLibFilePath({}))

// the ES lib files as the editor's worker serves them, by bare name
const libFile = (fileName: string): Optional<string> => {
    const path = join(libDirectory, fileName.replace(/^\//, ""))
    return /^\/lib\.[\w.]+\.d\.ts$/.test(fileName) && existsSync(path) ? readFileSync(path, "utf-8") : undefined
}

const compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Node10,
    lib: ["lib.es2023.d.ts"], strict: true, sourceMap: true, moduleDetection: ts.ModuleDetectionKind.Force
}

const transpile = async (code: string): Promise<ScriptCompilation> => {
    const {outputText, sourceMapText} = ts.transpileModule(code, {compilerOptions, fileName: "main.ts"})
    return {diagnostics: [], output: ScriptCompiler.toOutput([{name: "main.js", text: outputText}, {name: "main.js.map", text: sourceMapText ?? ""}])}
}

const typecheck = async (code: string): Promise<ScriptCompilation> => {
    const files = new Map<string, string>([["/main.ts", code], ["/library.d.ts", library]])
    if (declarations !== null) {files.set("/opendaw.d.ts", declarations)}
    const outputs: Array<{ name: string, text: string }> = []
    const host: ts.CompilerHost = {
        getSourceFile: (fileName, version) => {
            const text = files.get(fileName) ?? libFile(fileName)
            return text === undefined ? undefined : ts.createSourceFile(fileName, text, version)
        },
        writeFile: (name, text) => outputs.push({name, text}),
        getDefaultLibFileName: () => "/lib.es2023.d.ts",
        getDefaultLibLocation: () => "/",
        getCurrentDirectory: () => "/",
        getCanonicalFileName: fileName => fileName,
        useCaseSensitiveFileNames: () => true,
        getNewLine: () => "\n",
        fileExists: fileName => files.has(fileName) || libFile(fileName) !== undefined,
        readFile: fileName => files.get(fileName) ?? libFile(fileName)
    }
    const program = ts.createProgram(Array.from(files.keys()), compilerOptions, host)
    const source = program.getSourceFile("/main.ts")
    const raw = [...program.getSemanticDiagnostics(source), ...program.getSyntacticDiagnostics(source)]
    const diagnostics = ScriptDiagnostics.convert(raw.map(({category, code, start, length, messageText}) =>
        ({category, code, start, length, file: undefined, messageText})), code)
    if (diagnostics.length > 0) {return {diagnostics, output: Option.None}}
    program.emit(source)
    return {diagnostics, output: ScriptCompiler.toOutput(outputs)}
}

const createLive = () => {
    const skeleton = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
    const {boxGraph, mandatoryBoxes: {timelineBox}} = skeleton
    const editing = new BoxEditing(boxGraph)
    const host: ScriptHostProtocol = {
        openProject: () => panic("unexpected openProject"),
        applyUpdates: () => panic("unexpected applyUpdates"),
        hasProject: async () => true,
        fetchProject: async () => ({buffer: ProjectSkeleton.encode(boxGraph) as ArrayBuffer, name: "Live"}),
        showInfo: async () => {},
        addSample: () => panic("unexpected addSample"),
        listSamples: async () => [],
        renderMixdown: () => panic("unexpected renderMixdown"),
        saveFile: () => panic("unexpected saveFile"),
        fetchPreset: () => panic("unexpected fetchPreset"),
        fetchTubularVoice: () => panic("unexpected fetchTubularVoice"),
        fetchAddition: async (id: string) => ({type: "wclap", role: "audio-effect", url: "opfs:/wclap/x", clapId: id.slice(6), name: "Plug"}),
        queryWclap: () => panic("unexpected queryWclap")
    }
    const executor = new AgentScriptExecutor(host)
    const calls = {executed: 0}
    const environment = (overrides: Partial<AgentScriptEnvironment> = {}): AgentScriptEnvironment => ({
        compile: transpile,
        execute: (js, context) => {
            calls.executed++
            return executor.executeAgentScript(js, context)
        },
        target: () => Option.wrap({boxGraph, editing, loadScriptDevices: () => {}}),
        context: () => ({sampleRate: 48000, baseFrequency: 440}),
        discardUnusedSamples: async () => {},
        settlePlugins: async () => [],
        terminate: () => {},
        ...overrides
    })
    return {boxGraph, editing, executor, calls, environment, bpm: () => timelineBox.bpm.getValue(), timelineBox, skeleton}
}

// Selects the master unit in the live project, the way clicking in the studio does while a script runs
const selectMaster = (live: ReturnType<typeof createLive>): SelectionBox => {
    const {mandatoryBoxes: {userInterfaceBoxes: [user], primaryAudioUnitBox}} = live.skeleton
    return live.editing.modify(() => SelectionBox.create(live.boxGraph, UUID.generate(), box => {
        box.selection.refer(user.selection)
        box.selectable.refer(primaryAudioUnitBox)
    })).unwrap()
}

describe("AgentScriptRunner", () => {
    it("releases the script queue when a compiler never responds", async () => {
        const live = createLive()
        const controller = new AbortController()
        const started = Promise.withResolvers<void>()
        const runner = new AgentScriptRunner(live.environment({
            compile: code => {
                if (code !== "stuck") {return transpile(code)}
                started.resolve()
                return Promise.withResolvers<ScriptCompilation>().promise
            }
        }))
        const stuck = runner.run({code: "stuck", apply: true}, controller.signal)
        await started.promise
        const next = runner.run({code: "return 42", apply: false})
        controller.abort()
        await expect(stuck).rejects.toThrow()
        expect((await next).returned).toBe(42)
        expect(live.calls.executed).toBe(1)
    })

    it("drops edits returned after cancellation and accepts the next script", async () => {
        const live = createLive()
        const start = live.bpm()
        const controller = new AbortController()
        const runner = new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                const outcome = await live.executor.executeAgentScript(js, context)
                controller.abort()
                return outcome
            }
        }))
        const request = {code: "const project = await openDAW.getProject(); project.bpm = 99", apply: true}
        await expect(runner.run(request, controller.signal)).rejects.toThrow()
        expect(live.bpm()).toBe(start)
        expect((await runner.run(request)).applied).toBe(true)
        expect(live.bpm()).toBe(99)
    })

    it("reports type errors with their line and runs nothing", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment({compile: typecheck}))
        const result = await runner.run({code: "const bpm: number = 120\nconst label: string = bpm\nreturn label", apply: true})
        expect(result.ok).toBe(false)
        expect(result.stage).toBe("typecheck")
        expect(result.diagnostics).toHaveLength(1)
        expect(result.diagnostics[0]).toMatchObject({line: 2, column: 7})
        expect(result.diagnostics[0].message).toContain("not assignable")
        expect(result.error?.line).toBe(2)
        expect(live.calls.executed).toBe(0)
        expect(result.applied).toBe(false)
        expect(live.editing.canUndo()).toBe(false)
    })

    it("accepts a top-level return (TS1108 is filtered)", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({compile: typecheck}))
            .run({code: "const value: number = 1\nreturn value * 2", apply: false})
        expect(result.diagnostics).toEqual([])
        expect(result.ok).toBe(true)
        expect(result.returned).toBe(2)
    })

    it("type-checks against the full ES library (RegExp, reflection, newer array methods)", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({
            code: [
                "const names = Object.getOwnPropertyNames(Object.getPrototypeOf([]))",
                "const hit = /^map$/i.test(names.find(name => name === \"map\") ?? \"\")",
                "const last = [1, 2, 3].findLast(value => value < 3)",
                "return [hit, last, Object.fromEntries([[\"a\", 1]]).a, \"a-b\".replaceAll(\"-\", \"+\")]"
            ].join("\n"),
            apply: false
        })
        expect(result.diagnostics).toEqual([])
        expect(result).toMatchObject({ok: true, returned: [true, 2, 1, "a+b"]})
    })

    it.skipIf(declarations === null)("type-checks against the scripting API declarations", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({
            code: "const project = await openDAW.getProject()\nproject.bpm = 99\nproject.bpm = \"fast\"", apply: true
        })
        expect(result.stage).toBe("typecheck")
        expect(result.diagnostics.map(({line}) => line)).toEqual([3])
        expect(live.calls.executed).toBe(0)
    })

    it("maps a runtime throw to the TypeScript line and applies nothing", async () => {
        const live = createLive()
        const before = live.bpm()
        const result = await new AgentScriptRunner(live.environment()).run({
            code: [
                "type Tempo = { bpm: number }",
                "interface Unused { value: string }",
                "",
                "const project = await openDAW.getProject()",
                "const tempo: Tempo = {bpm: 99}",
                "project.bpm = tempo.bpm",
                "console.log('before throw')",
                "",
                "throw new Error('boom')"
            ].join("\n"), apply: true
        })
        expect(result.ok).toBe(false)
        expect(result.stage).toBe("runtime")
        expect(result.error).toMatchObject({message: "Error: boom", line: 9})
        expect(result.error?.excerpt).toContain("9 | throw new Error('boom')")
        expect(result.error?.excerpt).toContain("   ^")
        expect(result.logs).toEqual(["before throw"])
        expect(result.applied).toBe(false)
        expect(live.bpm()).toBe(before)
        expect(live.editing.canUndo()).toBe(false)
    })

    it.skipIf(declarations === null)("links DSP library code into an Apparat from a type-checked script", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({
            code: [
                "const project = await openDAW.getProject()",
                "const synth = project.addInstrumentUnit(\"Apparat\", {label: \"Growl\"}).instrument",
                "synth.code = Dsp.link(`// @param cutoff 2000 80 18000 exp Hz",
                "class Processor { constructor() { this.filter = new Dsp.Svf(Dsp.LP) } process() {} }`)",
                "return [Dsp.isLinked(synth.code), synth.parameters.map(parameter => parameter.label).join()]"
            ].join("\n"),
            apply: true
        })
        expect(result.diagnostics).toEqual([])
        expect(result).toMatchObject({ok: true, applied: true, returned: [true, "cutoff"]})
        const apparat = live.boxGraph.boxes().find(box => box instanceof ApparatDeviceBox)
        expect(asInstanceOf(apparat, ApparatDeviceBox).code.getValue()).toContain("Dsp.Svf = class Svf")
    })

    it("applies a completed script as exactly one undo step", async () => {
        const live = createLive()
        const before = live.bpm()
        const result = await new AgentScriptRunner(live.environment()).run({
            code: "const project = await openDAW.getProject()\nproject.bpm = 99\nproject.addMarker({label: 'Intro'})\nconsole.log('done')\nreturn project.bpm",
            apply: true
        })
        expect(result).toMatchObject({ok: true, stage: "done", applied: true, returned: 99, logs: ["done"], error: null})
        expect(result.changeSummary).toEqual(["created 1 box: 1x MarkerBox", "modified 1 field on 1 box: 1x TimelineBox"])
        expect(live.bpm()).toBe(99)
        expect(live.editing.undo()).toBe(true)
        expect(live.bpm()).toBe(before)
        expect(live.boxGraph.boxes().some(box => box.name === "MarkerBox")).toBe(false)
        expect(live.editing.canUndo()).toBe(false)
    })

    it("reports units a run renamed and solo it left on", async () => {
        const result = await new AgentScriptRunner(createLive().environment()).run({
            code: [
                "const project = await openDAW.getProject()",
                "const kick = project.addInstrumentUnit('Apparat')",
                "const bass = project.addInstrumentUnit('Vaporisateur', {label: 'Bass'})",
                "bass.solo = true"
            ].join("\n"),
            apply: false
        })
        expect(result.ok).toBe(true)
        expect(result.notices).toEqual(["left soloed: 'Bass'; every render and the user hear only them until unsoloed"])
        const json = await EditProject.create(new AgentScriptRunner(createLive().environment()))
            .execute({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: false})
        expect(JSON.stringify(json.content)).not.toContain("notices")
    })

    it("keeps openInStudio() inside the script to the same single undo step", async () => {
        const live = createLive()
        const before = live.bpm()
        const result = await new AgentScriptRunner(live.environment()).run({
            code: "const project = await openDAW.getProject()\nproject.bpm = 99\nproject.openInStudio()\nproject.bpm = 101",
            apply: true
        })
        expect(result.applied).toBe(true)
        expect(live.bpm()).toBe(101)
        expect(live.editing.undo()).toBe(true)
        expect(live.bpm()).toBe(before)
        expect(live.editing.canUndo()).toBe(false)
    })

    it("dry-runs without touching the live project", async () => {
        const live = createLive()
        const before = live.bpm()
        const result = await new AgentScriptRunner(live.environment()).run({
            code: "const project = await openDAW.getProject()\nproject.bpm = 99\nreturn {bpm: project.bpm}", apply: false
        })
        expect(result).toMatchObject({ok: true, stage: "done", applied: false, returned: {bpm: 99}})
        expect(result.changeSummary).toEqual(["modified 1 field on 1 box: 1x TimelineBox"])
        expect(live.bpm()).toBe(before)
        expect(live.editing.canUndo()).toBe(false)
    })

    it("refuses to apply when the project changed while the script ran", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                const outcome = await live.executor.executeAgentScript(js, context)
                live.editing.modify(() => live.timelineBox.bpm.setValue(77))
                return outcome
            }
        })).run({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: true})
        expect(result).toMatchObject({ok: false, stage: "apply", applied: false})
        expect(result.error?.message).toContain("changed while the script ran")
        expect(live.bpm()).toBe(77)
        expect(live.editing.undo()).toBe(true)
        expect(live.editing.canUndo()).toBe(false)
    })

    it("attaches a caret excerpt to type errors in a one-line script", async () => {
        const live = createLive()
        const code = "const bpm: number = 120; const label: string = bpm; return label"
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({code, apply: false})
        const [diagnostic] = result.diagnostics
        expect(diagnostic).toMatchObject({line: 1, column: 32})
        const [source, caret] = (diagnostic.excerpt ?? "").split("\n")
        expect(source).toBe(`1 | ${code}`)
        expect(caret.indexOf("^") - "1 | ".length).toBe(31)
    })

    it("shows a window around the column of a long line", async () => {
        const live = createLive()
        const padding = Array.from({length: 30}, (_, index) => `const value${index}: number = ${index};`).join(" ")
        const code = `${padding} const label: string = value3; ${padding.replace(/value/g, "other")}`
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({code, apply: false})
        const [diagnostic] = result.diagnostics
        const [source, caret] = (diagnostic.excerpt ?? "").split("\n")
        expect(code.length).toBeGreaterThan(1000)
        expect(source.length).toBeLessThan(180)
        expect(source.startsWith("1 | …")).toBe(true)
        expect(source.endsWith("…")).toBe(true)
        expect(source.slice(caret.indexOf("^"))).toMatch(/^label: string = value3/)
    })

    it("maps a runtime throw in a one-line script to its column", async () => {
        const live = createLive()
        const code = "const project = await openDAW.getProject(); project.bpm = 99; throw new Error('boom')"
        const result = await new AgentScriptRunner(live.environment()).run({code, apply: true})
        expect(result.error).toMatchObject({message: "Error: boom", line: 1})
        const [source, caret] = (result.error?.excerpt ?? "").split("\n")
        expect(source).toBe(`1 | ${code}`)
        expect(source.slice(caret.indexOf("^"))).toMatch(/^(throw )?new Error/)
    })

    it("caps the excerpts of many diagnostics", async () => {
        const live = createLive()
        const code = Array.from({length: 60}, (_, index) => `const value${index}: string = ${index}`).join("\n")
        const result = await new AgentScriptRunner(live.environment({compile: typecheck})).run({code, apply: false})
        expect(result.diagnostics).toHaveLength(60)
        const total = result.diagnostics.reduce((sum, {excerpt}) => sum + (excerpt?.length ?? 0), 0)
        expect(total).toBeLessThan(2600)
        expect(result.diagnostics.at(-1)?.excerpt).toBeUndefined()
    })

    it("applies although the user selected something or saved while the script ran", async () => {
        const live = createLive()
        const {mandatoryBoxes: {rootBox}} = live.skeleton
        const meta = live.editing.modify(() => {
            const box = ProjectMetaBox.create(live.boxGraph, UUID.generate())
            rootBox.projectMeta.refer(box)
            return box
        }).unwrap()
        const result = await new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                const outcome = await live.executor.executeAgentScript(js, context)
                selectMaster(live)
                live.editing.modify(() => meta.modified.setValue(new Date().toISOString()), false)
                return outcome
            }
        })).run({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: true})
        expect(result).toMatchObject({ok: true, applied: true})
        expect(live.bpm()).toBe(99)
        expect(live.boxGraph.boxes().some(box => box.name === "SelectionBox")).toBe(true)
    })

    it("still refuses when a volatile change happened but the script read a state that never existed", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                const outcome = await live.executor.executeAgentScript(js, context)
                selectMaster(live)
                return {...outcome, edits: outcome.edits === null ? null : {...outcome.edits, checksum: new Int8Array(32)}}
            }
        })).run({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: true})
        expect(result).toMatchObject({ok: false, stage: "apply", applied: false})
    })

    it("names what changed when refusing", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                const outcome = await live.executor.executeAgentScript(js, context)
                selectMaster(live)
                live.editing.modify(() => live.timelineBox.bpm.setValue(77))
                return outcome
            }
        })).run({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: true})
        expect(result.error?.message).toContain("changed meanwhile: 1x SelectionBox, 1x TimelineBox")
        expect(live.bpm()).toBe(77)
    })

    it("reports a failing worker as a runtime error", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({
            execute: () => Promise.reject(new Error("Script did not finish within 1s and was stopped"))
        })).run({code: "while (true) {}", apply: true})
        expect(result).toMatchObject({ok: false, stage: "runtime", error: {message: "Script did not finish within 1s and was stopped"}})
    })

    it("discards unused samples after every run, once the edits are applied", async () => {
        const live = createLive()
        const bpmAtDiscard: Array<number> = []
        const runner = new AgentScriptRunner(live.environment({
            compile: typecheck,
            discardUnusedSamples: async () => {bpmAtDiscard.push(live.bpm())}
        }))
        await runner.run({code: "const bpm: number = 'fast'", apply: true})
        await runner.run({code: "throw new Error('boom')", apply: true})
        await runner.run({code: "const project = await openDAW.getProject()\nproject.bpm = 99", apply: false})
        await runner.run({code: "const project = await openDAW.getProject()\nproject.bpm = 101", apply: true})
        expect(bpmAtDiscard).toEqual([120, 120, 120, 101])
    })

    it("waits for the WebCLAPs an applied run added and reports them", async () => {
        const live = createLive()
        const settled: Array<number> = []
        const runner = new AgentScriptRunner(live.environment({
            settlePlugins: async uuids => {
                settled.push(uuids.length)
                return uuids.map(uuid => ({uuid: UUID.toString(uuid), state: "ready", parameters: [{label: "Mix", value: 0.5}]}))
            }
        }))
        const code = "const project = await openDAW.getProject()\nconst unit = project.addInstrumentUnit('Nano')\n" +
            "await openDAW.add('wclap:com.test.fx', unit)"
        const dry = await runner.run({code, apply: false})
        expect(dry.plugins).toEqual([])
        const applied = await runner.run({code, apply: true})
        expect(applied).toMatchObject({ok: true, applied: true, plugins: [{state: "ready", parameters: [{label: "Mix", value: 0.5}]}]})
        expect(settled).toEqual([1])
        const json = (await EditProject.create(runner).execute({code: "return 1", apply: true, editId: "read"})).content
        expect(JSON.stringify(json)).not.toContain("plugins")
    })

    it("keeps the run result when discarding fails", async () => {
        const live = createLive()
        const result = await new AgentScriptRunner(live.environment({
            discardUnusedSamples: () => Promise.reject(new Error("storage"))
        })).run({code: "return 1", apply: false})
        expect(result).toMatchObject({ok: true, returned: 1})
    })

    it("deduplicates concurrent commits, rejects collisions and ignores dry runs", async () => {
        const live = createLive()
        const tool = EditProject.create(new AgentScriptRunner(live.environment()))
        const request = {code: "const project = await openDAW.getProject(); project.bpm += 1", apply: true, editId: "tempo"}
        const before = live.bpm()
        expect((await tool.execute({...request, apply: false})).ok).toBe(true)
        expect(live.bpm()).toBe(before)
        const results = await Promise.all([tool.execute(request), tool.execute(request)])
        expect(results.every(result => result.ok)).toBe(true)
        expect(live.bpm()).toBe(before + 1)
        expect((await tool.execute({...request, code: "return 2"})).ok).toBe(false)
        expect(live.calls.executed).toBe(2)
    })

    it("preserves a receipt if plugin inspection is cancelled after commit", async () => {
        const live = createLive()
        const controller = new AbortController()
        const runner = new AgentScriptRunner(live.environment({
            settlePlugins: async () => {
                controller.abort()
                return Promise.withResolvers<ReadonlyArray<never>>().promise
            }
        }))
        const code = "const project = await openDAW.getProject(); const unit = project.addInstrumentUnit('Nano'); "
            + "await openDAW.add('wclap:com.test.fx', unit)"
        const request = {code, apply: true, editId: "synth"}
        expect(await runner.run(request, controller.signal)).toMatchObject({applied: true, plugins: [{state: "pending"}]})
        expect((await runner.run(request)).applied).toBe(true)
        expect(live.calls.executed).toBe(1)
    })

    it("serialises concurrent runs", async () => {
        const live = createLive()
        const events: Array<string> = []
        const runner = new AgentScriptRunner(live.environment({
            execute: async (js, context) => {
                events.push("start")
                const outcome = await live.executor.executeAgentScript(js, context)
                events.push("end")
                return outcome
            }
        }))
        const code = "const project = await openDAW.getProject()\nproject.bpm = project.bpm + 1"
        const before = live.bpm()
        const results = await Promise.all([runner.run({code, apply: true}), runner.run({code, apply: true})])
        expect(results.map(({applied}) => applied)).toEqual([true, true])
        expect(events).toEqual(["start", "end", "start", "end"])
        expect(live.bpm()).toBe(before + 2)
    })
})

describe("compared changes", () => {
    const tempo = "const project = await openDAW.getProject(); project.bpm = 99"
    const record = async (runner: AgentScriptRunner) => {
        const prepared = await runner.prepareCandidate(tempo)
        await prepared.release()
        return runner.retainCandidate(prepared)
    }
    it("replays a group on a copy and commits identical generated IDs once, even on concurrent retry", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment())
        const tool = EditProject.create(runner)
        const before = live.boxGraph.checksum()
        const prepared = await runner.prepareCandidate([
            "const project = await openDAW.getProject()",
            "const group = project.addGroupUnit({label: 'Drums'})",
            "project.addInstrumentUnit('Nano').output = group",
            "group.addAudioEffect('Compressor')"
        ].join("\n"))
        await prepared.release()
        expect(prepared.result.error).toBeNull()
        const {edits} = prepared
        if (isNull(edits)) {return panic("missing edits")}
        const {boxGraph} = ProjectSkeleton.decode(ProjectSkeleton.encode(live.boxGraph))
        const copy = {boxGraph, editing: new BoxEditing(boxGraph), loadScriptDevices: () => {}}
        expect(ScriptEdits.apply(copy, edits.updates, edits.checksum)).toBe(true)
        expect(live.boxGraph.checksum()).toEqual(before)
        const {id, expiresAt} = runner.retainCandidate(prepared)
        expect(Date.parse(expiresAt)).toBeGreaterThan(Date.now())
        const request = {candidateId: id, editId: "group", apply: true}
        const results = await Promise.all([tool.execute(request), tool.execute(request)])
        expect(results.map(result => result.ok)).toEqual([true, true])
        expect(live.boxGraph.checksum()).toEqual(boxGraph.checksum())
        expect((await tool.execute({...request, editId: "repeat"})).ok).toBe(false)
        expect((await tool.execute({...request, candidateId: "another"})).ok).toBe(false)
        expect((await tool.execute({apply: true, code: tempo, editId: "group"})).ok).toBe(false)
        expect(live.calls.executed).toBe(1)
        expect(live.editing.undo()).toBe(true)
        expect(live.boxGraph.checksum()).toEqual(before)
        expect(live.editing.canUndo()).toBe(false)
        runner.terminate()
    })
    it("guards automation lanes and modulation links with the exact list of losses", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment())
        const setup = await runner.run({apply: true, code: [
            "const project = await openDAW.getProject()",
            "const unit = project.addInstrumentUnit('Vaporisateur', {label: 'Lead'})",
            "unit.addValueTrack(unit.instrument, 'cutoff')",
            "project.addModulator('LFO').assign(unit.instrument, 'cutoff')"
        ].join("\n")})
        expect(setup.error).toBeNull()
        const before = live.boxGraph.checksum()
        const prepared = await runner.prepareCandidate(
            "const project = await openDAW.getProject(); project.findInstrumentUnit('Lead').setInstrument('Nano')")
        await prepared.release()
        expect(prepared.result.error).toBeNull()
        expect(prepared.losses).toHaveLength(2)
        expect(prepared.losses.join(" ")).toMatch(/Automation /)
        expect(prepared.losses.join(" ")).toMatch(/Modulation /)
        const request = {candidateId: runner.retainCandidate(prepared).id, editId: "replace", apply: true}
        const tool = EditProject.create(runner)
        expect((await tool.execute(request)).ok).toBe(false)
        expect((await tool.execute({...request, acceptLosses: prepared.losses.slice(0, 1)})).ok).toBe(false)
        expect(live.boxGraph.checksum()).toEqual(before)
        expect((await tool.execute({...request, acceptLosses: prepared.losses})).ok).toBe(true)
        expect((await tool.execute(request)).ok).toBe(false)
        expect(live.editing.undo()).toBe(true)
        expect(live.boxGraph.checksum()).toEqual(before)
        runner.terminate()
    })
    it("refuses stale projects and changed dependencies without rerunning", async () => {
        const live = createLive()
        const dependencies = ["first"]
        const runner = new AgentScriptRunner(live.environment({dependencies: async () => dependencies.slice()}))
        const tool = EditProject.create(runner)
        const first = await record(runner)
        dependencies.push("changed")
        expect((await tool.execute({candidateId: first.id, apply: true, editId: "assets"})).ok).toBe(false)
        const next = await record(runner)
        live.editing.modify(() => live.timelineBox.bpm.setValue(81))
        expect((await tool.execute({candidateId: next.id, apply: true, editId: "changed"})).ok).toBe(false)
        expect(live.bpm()).toBe(81)
        expect(live.calls.executed).toBe(2)
        runner.terminate()
    })
    it("invalidates retained and pending proposals on disconnect, eviction and expiry", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment())
        const tool = EditProject.create(runner)
        const apply = async (candidateId: string) => tool.execute({candidateId, apply: true, editId: candidateId})
        const first = await record(runner)
        const entries = await Promise.all(Array.from({length: 9}, () => record(runner)))
        expect((await apply(first.id)).ok).toBe(false)
        const pending = await runner.prepareCandidate(tempo)
        await pending.release()
        runner.invalidateCandidates()
        expect(() => runner.retainCandidate(pending)).toThrow()
        expect((await apply(entries[8].id)).ok).toBe(false)
        const expiring = await record(runner)
        const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(expiring.expiresAt))
        const expired = await apply(expiring.id)
        clock.mockRestore()
        expect(expired.ok).toBe(false)
        expect(live.editing.canUndo()).toBe(false)
        runner.terminate()
    })
    it("prevents a late dependency check from applying after disconnect", async () => {
        const live = createLive()
        const begun = Promise.withResolvers<void>()
        const checked = Promise.withResolvers<ReadonlyArray<string>>()
        const dependencies = vi.fn(async () => ["resource"])
        const runner = new AgentScriptRunner(live.environment({dependencies}))
        const {id} = await record(runner)
        dependencies.mockImplementationOnce(async () => {
            begun.resolve()
            return Array.from(await checked.promise)
        })
        const applying = runner.run({candidateId: id, apply: true, editId: "pending"})
        await begun.promise
        runner.invalidateCandidates()
        checked.resolve(["resource"])
        expect((await applying).applied).toBe(false)
        expect(live.editing.canUndo()).toBe(false)
        runner.terminate()
    })
    it("rejects aborted, failed and empty proposals", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment())
        const controller = new AbortController()
        const pending = await runner.prepareCandidate(tempo, controller.signal)
        controller.abort()
        await pending.release()
        expect(() => runner.retainCandidate(pending)).toThrow()
        for (const code of ["throw new Error('bad script')", "return 1"]) {
            const candidate = await runner.prepareCandidate(code)
            await candidate.release()
            expect(() => runner.retainCandidate(candidate)).toThrow()
        }
        expect(live.editing.canUndo()).toBe(false)
        runner.terminate()
    })
    it("keeps temporary samples through preview, releases on abort and never issues a candidate ID", async () => {
        const live = createLive()
        const controller = new AbortController()
        const cleanup = vi.fn(async () => {})
        const runner = new AgentScriptRunner(live.environment({hasTemporarySamples: () => true, discardUnusedSamples: cleanup}))
        const prepared = await runner.prepareCandidate(tempo, controller.signal)
        expect(isDefined(prepared.edits)).toBe(true)
        expect(prepared.previewOnly).toMatch(/temporary samples/)
        expect(() => runner.retainCandidate(prepared)).toThrow()
        expect(cleanup).not.toHaveBeenCalled()
        controller.abort()
        await prepared.release()
        expect(cleanup).toHaveBeenCalledTimes(1)
        runner.terminate()
    })
    it("rejects malformed candidate requests without consuming the proposal", async () => {
        const live = createLive()
        const runner = new AgentScriptRunner(live.environment())
        const tool = EditProject.create(runner)
        const {id} = await record(runner)
        const request = {candidateId: id, apply: true, editId: "take"}
        expect((await tool.execute({...request, code: tempo})).ok).toBe(false)
        expect((await tool.execute({...request, apply: false})).ok).toBe(false)
        expect((await tool.execute({...request, acceptLosses: true})).ok).toBe(false)
        expect((await tool.execute({candidateId: id, apply: true})).ok).toBe(false)
        expect((await tool.execute(request)).ok).toBe(true)
        runner.terminate()
    })
})

describe("edit_project", () => {
    it("declares a strict schema", () => {
        const tool = EditProject.create(new AgentScriptRunner(createLive().environment()))
        expect(tool.name).toBe("edit_project")
        expect(tool.resource).toBe("project")
        expect(tool.description).toContain(ScriptReference.Guide)
        expect(tool.description.replace(ScriptReference.Guide, "").length).toBeLessThan(1500)
        expect(tool.description.length).toBeLessThan(5000)
        expect(tool.description).toContain("dry run")
        expect(tool.description).toContain("one undo step")
        expect(tool.description).toContain("identical retries")
        expect(tool.description).not.toMatch(/YouTube|before composing/i)
        expect(tool.inputSchema).toMatchObject({type: "object", required: ["apply"], additionalProperties: false})
    })

    it("rejects malformed arguments", async () => {
        const tool = EditProject.create(new AgentScriptRunner(createLive().environment()))
        expect((await tool.execute({code: 1, apply: true})).ok).toBe(false)
    })

    it("includes a typed correction for a failed dry run without executing the script", async () => {
        const live = createLive()
        const tool = EditProject.create(new AgentScriptRunner(live.environment({compile: typecheck})))
        const code = "const project = await openDAW.getProject()\nproject.addMarkr({position:0})"
        const result = await tool.execute({code, apply: false})
        expect(result.ok).toBe(false)
        const [content] = result.content
        const payload = content.type === "inputText" ? JSON.parse(content.text) : null
        expect(payload).toMatchObject({applied: false, diagnostics: [{line: 2, hint: expect.stringContaining("Project.addMarker(")}]})
        expect(live.calls.executed).toBe(0)
    })

    it("returns the run result as JSON", async () => {
        const tool = EditProject.create(new AgentScriptRunner(createLive().environment()))
        const result = await tool.execute({code: "throw new Error('nope')", apply: false})
        expect(result.ok).toBe(false)
        const [content] = result.content
        const payload = content.type === "inputText" ? JSON.parse(content.text) : null
        expect(payload).toMatchObject({ok: false, stage: "runtime", error: {message: "Error: nope", line: 1}, applied: false})
    })
})

describe("script helpers", () => {
    it("decodes TypeScript source maps", () => {
        const {outputText, sourceMapText} = ts.transpileModule("type A = number\n\nconst a: A = 1\n\n\nthrow a",
            {compilerOptions, fileName: "main.ts"})
        const map = ScriptSourceMap.parse(sourceMapText ?? "").unwrap()
        const throwLine = outputText.split("\n").findIndex(line => line.startsWith("throw")) + 1
        expect(map.originalLine(throwLine, 1)).toBe(6)
        expect(ScriptSourceMap.parse("not json").isEmpty()).toBe(true)
    })

    it("nets out boxes created and deleted by the same script", () => {
        const {boxGraph} = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
        const uuid = UUID.generate()
        expect(ScriptEdits.summarize([
            {type: "new", name: "MarkerBox", uuid, buffer: new ArrayBuffer(0)},
            {type: "delete", uuid}
        ], boxGraph)).toEqual([])
    })

    it("rejects volatile changes that collide with the script's edits", () => {
        const live = createLive()
        const {mandatoryBoxes: {primaryAudioUnitBox}} = live.skeleton
        const origin = live.boxGraph.checksum()
        const watch = new ScriptEdits.Watch(live.boxGraph)
        const selection = selectMaster(live)
        watch.terminate()
        expect(watch.changedSince(origin)?.map(({name}) => name)).toEqual(["SelectionBox"])
        expect(watch.accepts(origin, [])).toBe(true)
        expect(watch.accepts(origin, [{type: "delete", uuid: primaryAudioUnitBox.address.uuid}])).toBe(false)
        expect(watch.accepts(origin, [{type: "delete", uuid: selection.address.uuid}])).toBe(false)
        expect(watch.accepts(new Int8Array(32), [])).toBe(false)
    })

    it("formats excerpts with neighbouring lines", () => {
        expect(ScriptExcerpt.of("const a = 1\nconst b: string = a\n\nreturn b", 2, 19))
            .toBe("1 | const a = 1\n2 | const b: string = a\n  |                   ^")
        expect(ScriptExcerpt.of(Array.from({length: 12}, (_, index) => `line${index + 1}`).join("\n"), 9, 1))
            .toBe(" 8 | line8\n 9 | line9\n   | ^\n10 | line10")
        expect(ScriptExcerpt.of("x", 5, 1)).toBe("")
        expect(ScriptExcerpt.of("a\nb", 1, undefined)).toBe("1 | a\n2 | b")
    })

    it("maps generated positions to source columns", () => {
        const {outputText, sourceMapText} = ts.transpileModule("type A = number; const a: A = 1; throw a",
            {compilerOptions, fileName: "main.ts"})
        const map = ScriptSourceMap.parse(sourceMapText ?? "").unwrap()
        const line = outputText.split("\n").findIndex(text => text.includes("throw")) + 1
        const column = outputText.split("\n")[line - 1].indexOf("throw") + 1
        expect(map.originalPosition(line, column)).toEqual({line: 1, column: 34})
    })

    it("locates diagnostics by character offset", () => {
        expect(ScriptDiagnostics.locate("ab\ncd\r\nef", 8)).toEqual({line: 3, column: 2})
        expect(ScriptDiagnostics.flatten({messageText: "outer", category: 1, code: 1, next: [{messageText: "inner", category: 1, code: 2}]}))
            .toBe("outer\n  inner")
    })
})
