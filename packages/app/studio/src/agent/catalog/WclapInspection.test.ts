import {describe, expect, it} from "vitest"
import {isDefined} from "@opendaw/lib-std"

if (!isDefined(Reflect.get(globalThis, "AudioWorkletNode"))) {
    Reflect.set(globalThis, "AudioWorkletNode", class {})
}

const {WclapInspection} = await import("./WclapInspection")

// a VST2 program chunk as Surge XT ships its factory patches: 60 header bytes, then the plugin's state
const fxp = (state: ReadonlyArray<number>, magic: string = "FPCh"): Uint8Array<ArrayBuffer> => {
    const bytes = new Uint8Array(60 + state.length)
    bytes.set([..."CcnK"].map(char => char.charCodeAt(0)), 0)
    bytes.set([...magic].map(char => char.charCodeAt(0)), 8)
    bytes.set(state, 60)
    return bytes
}

describe("WclapInspection.fxpPresets", () => {
    it("names program chunks by their path below the shared folder and keeps the state after the header", () => {
        const presets = WclapInspection.fxpPresets([
            {path: "module.wasm", bytes: new Uint8Array(8)},
            {path: "ui/factory/patches_factory/Basses/Attacky.fxp", bytes: fxp([1, 2, 3])},
            {path: "ui/factory/patches_factory/Leads/Sync Lead.fxp", bytes: fxp([4])},
            {path: "ui/factory/patches_factory/Leads/Params.fxp", bytes: fxp([5], "FxCk")},
            {path: "ui/factory/fx_presets/Delay/Ping.srgfx", bytes: new Uint8Array(80)}
        ])
        expect(presets.map(({name, state}) => [name, [...state]])).toEqual([["Basses/Attacky", [1, 2, 3]], ["Leads/Sync Lead", [4]]])
        expect(WclapInspection.fxpPresets([{path: "patches/Init.fxp", bytes: fxp([9])}]).map(({name}) => name)).toEqual(["Init"])
        expect(WclapInspection.fxpPresets([])).toEqual([])
    })
})
