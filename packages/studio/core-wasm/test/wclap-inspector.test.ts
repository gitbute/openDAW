// The agent's WebCLAP inspector (an instance of its own, no engine) against real plugins: value texts, parsed texts,
// the choices of stepped parameters, modules for unique paths and factory presets through clap.preset-discovery.
// Local: Signalsmith Basics (test/assets/basics.wclap.tar.gz), Radar and Xenon. Cloud (downloaded once into the
// temp folder, skipped offline): MNO (two modules share every name, six factory presets) and ZL Compressor (JUCE
// choices normalised to 0..1).
import {describe, expect, it} from "vitest"
import * as os from "node:os"
import * as path from "node:path"
import {existsSync, mkdirSync, readFileSync, writeFileSync} from "node:fs"
import {WclapBundles} from "../../core/src/wclap/WclapBundles"
import {createWclapInspector, WclapParamDescription} from "../src/wclap/wclap-inspector"

const asset = (name: string): ArrayBuffer => {
    const bytes = readFileSync(path.resolve(__dirname, "assets", name))
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

const Cloud = "https://assets.opendaw.studio/wclaps"
const cacheDir = path.join(os.tmpdir(), "opendaw-wclap-test")

const download = async (uuid: string): Promise<ArrayBuffer | null> => {
    const file = path.join(cacheDir, `${uuid}.wclap`)
    if (!existsSync(file)) {
        const response = await fetch(`${Cloud}/${uuid}.wclap`).catch(() => null)
        if (response === null || !response.ok) {return null}
        mkdirSync(cacheDir, {recursive: true})
        writeFileSync(file, new Uint8Array(await response.arrayBuffer()))
    }
    const bytes = readFileSync(file)
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
}

const MNO = await download("9b900441-c074-4c67-9de4-2beb5ac17d1f")
const ZL = await download("5f216e49-86f2-4d04-9396-a8badb8f30b9")

const pathsOf = (params: ReadonlyArray<WclapParamDescription>): ReadonlyArray<string> =>
    params.map(({name, module}) => module.length > 0 ? `${module}/${name}` : name)

describe("WclapInspector", () => {
    it("reads value texts and parses them back (Signalsmith Basics, Radar, Xenon)", async () => {
        await WclapBundles.register("test:basics", asset("basics.wclap.tar.gz"))
        await WclapBundles.register("test:radar", asset("radar.wasm"))
        await WclapBundles.register("test:xenon", asset("xenon.wasm"))
        const inspector = createWclapInspector(WclapBundles.fetch)
        for (const [url, clapId] of [["test:basics", "uk.co.signalsmith.basics.reverb"], ["test:radar", "com.andremichelle.radar"],
            ["test:xenon", "studio.opendaw.commons.xenon"]]) {
            const params = await inspector.describe(url, clapId)
            expect(params.length).toBeGreaterThan(0)
            expect(params.filter(param => param.text.length > 0).length).toBeGreaterThan(params.length / 2)
            const continuous = params.find(param => param.steps.length === 0 && param.text.length > 0 && param.max > param.min)
            if (continuous === undefined) {continue}
            const value = continuous.min + (continuous.max - continuous.min) * 0.25
            const [text] = await inspector.texts(url, clapId, [{id: continuous.id, value}])
            expect(text).toBeDefined()
            const parsed = await inspector.parse(url, clapId, continuous.id, text ?? "")
            if (parsed !== undefined) {expect(parsed).toBeCloseTo(value, 0)}
        }
        inspector.release()
    }, 60000)

    it.skipIf(MNO === null)("gives MNO's twin names unique module paths and loads its factory presets", async () => {
        await WclapBundles.register("test:mno", MNO ?? new ArrayBuffer(0))
        const inspector = createWclapInspector(WclapBundles.fetch)
        const params = await inspector.describe("test:mno", "com.charlieculbert.mno")
        const names = params.map(({name}) => name)
        expect(names.filter(name => name === "Decay").length).toBe(2)
        const paths = pathsOf(params)
        expect(new Set(paths).size).toBe(paths.length)
        expect(paths).toEqual(expect.arrayContaining(["Envelope 1/Decay", "Envelope 2/Decay", "Filter/Cutoff"]))
        const cutoff = params.find(({name}) => name === "Cutoff")
        expect(cutoff?.text).toMatch(/Hz$/)
        expect(await inspector.parse("test:mno", "com.charlieculbert.mno", cutoff?.id ?? 0, "440 Hz")).toBeCloseTo(440, 0)
        const presets = await inspector.presets("test:mno", "com.charlieculbert.mno")
        expect(presets.map(({name}) => name)).toEqual(expect.arrayContaining(["Init", "Warm Stack"]))
        const loaded = await inspector.loadPreset("test:mno", "com.charlieculbert.mno", "Warm Stack")
        expect(loaded?.state.length).toBeGreaterThan(0)
        const loadedCutoff = loaded?.params.find(({id}) => id === cutoff?.id)
        expect(loadedCutoff?.value).not.toBe(cutoff?.value)
        const reloaded = await inspector.describe("test:mno", "com.charlieculbert.mno", loaded?.state)
        expect(reloaded.find(({id}) => id === cutoff?.id)?.value).toBeCloseTo(loadedCutoff?.value ?? 0)
        const fresh = await inspector.describe("test:mno", "com.charlieculbert.mno")
        expect(fresh.find(({id}) => id === cutoff?.id)?.value).toBeCloseTo(cutoff?.value ?? 0)
        expect(await inspector.loadPreset("test:mno", "com.charlieculbert.mno", "Nope")).toBeUndefined()
        inspector.release()
    }, 60000)

    it.skipIf(ZL === null)("lists the choices of ZL Compressor's normalised stepped parameters", async () => {
        await WclapBundles.register("test:zl", ZL ?? new ArrayBuffer(0))
        const inspector = createWclapInspector(WclapBundles.fetch)
        const params = await inspector.describe("test:zl", "com.zlaudio.zlcompressor")
        const style = params.find(({name}) => name === "Compressor Style")
        expect(style?.steps.map(({text}) => text)).toEqual(["Clean", "Classic", "Optical", "Vocal"])
        const order = params.find(({name}) => name === "Order0")
        expect(order?.steps.map(({text}) => text)).toContain("24 dB/oct")
        const threshold = params.find(({name}) => name === "Threshold (dB)")
        expect(threshold?.text).toBe("-32.0")
        const parsed = await inspector.parse("test:zl", "com.zlaudio.zlcompressor", threshold?.id ?? 0, "-18")
        expect(parsed).toBeDefined()
        const [shown] = await inspector.texts("test:zl", "com.zlaudio.zlcompressor", [{id: threshold?.id ?? 0, value: parsed ?? 0}])
        expect(Number(shown)).toBeCloseTo(-18, 0)
        expect(await inspector.presets("test:zl", "com.zlaudio.zlcompressor")).toEqual([])
        inspector.release()
    }, 60000)
})
