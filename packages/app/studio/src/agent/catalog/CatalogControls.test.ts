import {describe, expect, it, vi} from "vitest"
import {Option} from "@opendaw/lib-std"
import type {WclapParamDescription} from "@opendaw/studio-core-wasm"
import declarations from "@opendaw/studio-scripting/api.declaration?raw"
import {CatalogControls} from "./CatalogControls"
import {ApiReference} from "./ApiReference"
import {DeviceCatalog} from "./DeviceCatalog"

const devices = new DeviceCatalog(new ApiReference(declarations, []).declarations, {}, () => Option.None)
const device = "wclap:example"
const controls = [device]
const parameter = (id: number, module: string): WclapParamDescription => ({
    id, module, name: "Mode", flags: 1, min: 0, max: 1, defaultValue: 0, value: 0, text: "Off", defaultText: "Off",
    steps: [{value: 0, text: "Off"}, {value: 1, text: "On"}]
})
const parameters = vi.fn(async () => [...Array.from({length: 21}, (_, index) => parameter(index, "A Filters")), parameter(21, "")])
const sources: CatalogControls.Sources = {
    devices, parameters,
    wclaps: async () => [{
        role: "instrument", wclap: {
            id: "example", name: "Example", description: "", license: "", size: 500, local: false,
            info: {name: "Example", clapId: "example", vendor: "", description: "", features: ["instrument"]}
        }
    }]
}

describe("browse_library controls", () => {
    it("provides exact stock paths, choices and processor contracts without a plugin download", async () => {
        parameters.mockClear()
        const result = await CatalogControls.list(sources, {controls: ["stock:Revamp", "Compressor", "Apparat", "Werkstatt"]})
        expect(result.items).toMatchObject([
            {device: "stock:Revamp", controls: expect.arrayContaining([
                expect.objectContaining({path: "highPass.frequency", unit: "Hz", writable: true}),
                expect.objectContaining({path: "lowPass.order", type: "0|1|2|3"})
            ])},
            {device: "stock:Compressor", controls: expect.arrayContaining([expect.objectContaining({path: "threshold"})])},
            {device: "stock:Apparat", processor: expect.stringContaining("noteOn(pitch, velocity, cent, id)")},
            {device: "stock:Werkstatt", processor: expect.stringContaining("process(io, block)")}
        ])
        expect(JSON.stringify(result)).not.toContain("get_studio_docs")
        expect(parameters).not.toHaveBeenCalled()
    })

    it("groups modules, preserves disambiguated paths and pages only within the selected module", async () => {
        expect(await CatalogControls.list(sources, {controls})).toEqual({
            device, modules: [{module: "A Filters", count: 21}, {module: "", count: 1}]
        })
        const module = "A Filters"
        const first = await CatalogControls.list(sources, {controls, module})
        expect(first.items).toHaveLength(20)
        const cursor = first.nextCursor
        expect(typeof cursor).toBe("string")
        const last = await CatalogControls.list(sources, {controls, module, cursor})
        expect(last.items).toHaveLength(1)
        expect(last.nextCursor).toBeUndefined()
        expect(first.items).toContainEqual(expect.objectContaining({
            path: "A Filters/Mode#1", min: 0, max: 1, steps: [{value: 0, text: "Off"}, {value: 1, text: "On"}]
        }))
        expect((await CatalogControls.list(sources, {controls, module: ""})).items).toMatchObject([{path: "Mode"}])
        await expect(CatalogControls.list(sources, {controls, module: "", cursor})).rejects.toThrow(/cursor/)
        await expect(CatalogControls.list(sources, {controls, module: "B"})).rejects.toThrow(/module/)
    })

    it("rejects mixed sources, oversized batches and unrelated options", async () => {
        parameters.mockClear()
        await expect(CatalogControls.list(sources, {controls: [device, "Revamp"]})).rejects.toThrow(/one WebCLAP/)
        await expect(CatalogControls.list(sources, {controls: Array<string>(5).fill("Revamp")})).rejects.toThrow(/four/)
        await expect(CatalogControls.list(sources, {controls, kind: "preset"})).rejects.toThrow(/separately/)
        await expect(CatalogControls.list(sources, {controls, module: null})).rejects.toThrow(/module/)
        await expect(CatalogControls.list(sources, {controls: ["manual:group-bus"]})).rejects.toThrow(/Unknown/)
        expect(parameters).not.toHaveBeenCalled()
    })
})
