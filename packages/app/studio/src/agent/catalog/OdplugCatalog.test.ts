import {expect, it, vi} from "vitest"
import {EmptyExec, Option, panic} from "@opendaw/lib-std"
import {PluginCatalogue, ProjectSkeleton} from "@opendaw/studio-adapters"
import {ApiImpl, ProjectImpl, ScriptHostProtocol} from "@opendaw/studio-scripting"

vi.stubGlobal("AudioWorkletNode", class {})

it("uses a native bank, then overrides by script path and reads the live field without loading plugin scripts", async () => {
    const {OdplugCatalog} = await import("./OdplugCatalog")
    const {PluginLoader, PluginPresetFiles} = await import("@opendaw/studio-core")
    const id = "example.pluck"
    const device = "odplug:" + id
    const boxType = id + ":PluckDeviceBox"
    PluginCatalogue.installAdded(JSON.stringify([{
        id, name: "Pluck", key: "Pluck", kind: "instrument", boxType, module: "pluck.wasm", version: "1.0.0",
        brief: "Pluck", description: "", manual: "", icon: "Waveform", tags: [], script: "extra.js", presets: "bank.json",
        schema: {
            type: "box", tags: {type: "device", "device-type": "instrument", content: "notes"},
            class: {name: boxType, fields: {
                1: {type: "pointer", name: "host", pointerType: "InstrumentHost", mandatory: true},
                2: {type: "string", name: "label"}, 3: {type: "string", name: "icon"},
                4: {type: "boolean", name: "enabled", value: true}, 5: {type: "boolean", name: "minimized", value: false},
                10: {type: "int32", name: "voices", value: 4, constraints: {min: 1, max: 16}, unit: ""},
                11: {type: "boolean", name: "bright", value: false}
            }}
        }
    }]))
    const manifest = OdplugCatalog.find(device)
    const unused = (): never => panic("Unexpected host call")
    const load = vi.spyOn(PluginLoader, "load").mockResolvedValue({manifest, source: "packed", url: unused})
    const file = vi.spyOn(PluginPresetFiles, "of").mockReturnValue(Option.wrap({presets: [
        {name: "Solo", group: "Keys", values: {voices: 1, bright: true}},
        {name: "Solo", group: "Pads", values: {voices: 10}}
    ]}))
    const host: ScriptHostProtocol = {
        schemaOnlyOdplugs: true, fetchAddition: OdplugCatalog.resolve, openProject: EmptyExec, applyUpdates: EmptyExec,
        hasProject: unused, fetchProject: unused, showInfo: unused, showDialog: unused, addSample: unused, listSamples: unused,
        renderMixdown: unused, saveFile: unused, fetchPreset: unused, fetchTubularVoice: unused, queryWclap: unused
    }
    const project = new ProjectImpl(host, ProjectSkeleton.empty({createDefaultUser: true}), "odPlug")
    expect((await OdplugCatalog.bank(device)).names).toEqual(["Keys/Solo", "Pads/Solo"])
    await expect(OdplugCatalog.resolve(device, "Solo")).rejects.toThrow(/Expected one preset/)
    const unit = await new ApiImpl(host).addSound(project, {device, preset: "Keys/Solo", params: [{path: "voices", value: 8}]})
    const box = project.context.boxGraph.boxes().find(entry => entry.name === boxType) ?? panic("Missing plugin")
    const values = () => OdplugCatalog.values(manifest, box, ["voices", "bright", "unknown"])
    expect(values()).toEqual([{path: "voices", value: 8}, {path: "bright", value: true}])
    await unit.setSound({preset: "Pads/Solo"})
    expect(values()).toEqual([{path: "voices", value: 10}, {path: "bright", value: false}])
    expect(OdplugCatalog.controls(device)).toContainEqual(expect.objectContaining({path: "voices", writable: true}))
    file.mockRestore()
    load.mockRestore()
})
