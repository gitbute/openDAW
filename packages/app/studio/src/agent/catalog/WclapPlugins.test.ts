import {describe, expect, it} from "vitest"
import {Procedure, TimeSpan, UUID} from "@opendaw/lib-std"
import {ProjectSkeleton} from "@opendaw/studio-adapters"
import {WclapDeviceBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {PluginStatus, WclapPlugins} from "./WclapPlugins"

const setup = () => {
    const {boxGraph, mandatoryBoxes: {primaryAudioUnitBox}} = ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false})
    boxGraph.beginTransaction()
    const plugin = WclapDeviceBox.create(boxGraph, UUID.generate(), box => {
        box.host.refer(primaryAudioUnitBox.audioEffects)
        box.label.setValue("Verb")
        box.clapId.setValue("com.acme.verb")
    })
    boxGraph.endTransaction()
    const report = (label: string, flags: number = 0) => {
        boxGraph.beginTransaction()
        WclapParameterBox.create(boxGraph, UUID.generate(), param => {
            param.owner.refer(plugin.parameters)
            param.label.setValue(label)
            param.min.setValue(0)
            param.max.setValue(10)
            param.defaultValue.setValue(2)
            param.value.setValue(2.5)
            param.flags.setValue(flags)
        })
        boxGraph.endTransaction()
    }
    return {boxGraph, plugin, report}
}

describe("WclapPlugins", () => {
    it("waits until a new plugin is ready and its parameters arrived", async () => {
        const {boxGraph, plugin, report} = setup()
        const terminated: Array<string> = []
        const statusOf = (uuid: string, listener: Procedure<PluginStatus>) => {
            listener({state: "loading", message: ""})
            setTimeout(() => listener({state: "ready", message: ""}), 20)
            setTimeout(() => {
                report("Decay")
                report("Hidden", 1 << 2)
            }, 150)
            return {terminate: () => terminated.push(uuid)}
        }
        const cards = await WclapPlugins.settle(boxGraph, statusOf, [plugin.address.uuid], TimeSpan.seconds(5))
        expect(cards).toEqual([{
            device: "Verb", clapId: "com.acme.verb", id: "wclap:com.acme.verb", uuid: UUID.toString(plugin.address.uuid), state: "ready",
            parameters: 1, changed: ["Decay=2.5"], find: expect.stringContaining("browse_library({controls:[id]})"), usage: expect.stringContaining("addValueTrack")
        }])
        expect(terminated).toHaveLength(1)
        expect(WclapPlugins.parametersOf(boxGraph, "com.acme.verb")).toHaveLength(1)
        expect(WclapPlugins.parametersOf(boxGraph, "com.other")).toEqual([])
    })

    // live run 2026-12-01: Surge XT read "FX Chain Bypass=All FX" as changed after loadPreset, its value is 0.005
    // for the default step "All FX" (every effect plays), "All FX Off" is the bypass
    it("does not list a stepped parameter as changed while it sits on its default's step", () => {
        const {boxGraph, plugin} = setup()
        const stepped = (label: string, value: number) => {
            boxGraph.beginTransaction()
            const param = WclapParameterBox.create(boxGraph, UUID.generate(), box => {
                box.owner.refer(plugin.parameters)
                box.label.setValue(label)
                box.clapId.setValue(label.length)
                box.max.setValue(1)
                box.defaultValue.setValue(0)
                box.value.setValue(value)
                box.flags.setValue(1 << 16)
            })
            boxGraph.endTransaction()
            return param
        }
        stepped("FX Chain Bypass", 0.005)
        const steps = [{value: 0, text: "All FX"}, {value: 0.332, text: "No Send FX"},
            {value: 0.6641, text: "No Send and Global FX"}, {value: 1, text: "All FX Off"}]
        const views = new Map([["FX Chain Bypass".length, {text: "All FX", steps}]])
        expect(WclapPlugins.changed(plugin, views)).toEqual([])
        const mode = stepped("Mode", 0.33)
        views.set("Mode".length, {text: "No Send FX", steps})
        expect(WclapPlugins.changed(plugin, views)).toEqual(["Mode=No Send FX"])
        expect(WclapPlugins.changed(plugin)).toEqual(["FX Chain Bypass=0.005", "Mode=0.33"])
        expect(mode.value.getValue()).toBeCloseTo(0.33)
    })

    it("summarises a big plugin in counts instead of listing every parameter", () => {
        const {plugin, report} = setup()
        for (let index = 0; index < 400; index++) {report(`Gain ${index}`)}
        const summary = WclapPlugins.summary(plugin, {state: "ready", message: ""})
        expect(summary).toMatchObject({parameters: 400, moreChanged: 400 - WclapPlugins.MaxChanged})
        expect(summary.changed).toHaveLength(WclapPlugins.MaxChanged)
        expect(JSON.stringify(summary).length).toBeLessThan(1500)
    })

    it("gives up after the timeout and reports failures", async () => {
        const {boxGraph, plugin} = setup()
        const pending = await WclapPlugins.settle(boxGraph, () => ({terminate: () => {}}), [plugin.address.uuid], TimeSpan.millis(50))
        expect(pending).toEqual([expect.objectContaining({state: "loading", parameters: 0})])
        const failed = await WclapPlugins.settle(boxGraph, (_uuid, listener) => {
            listener({state: "failed", message: "not stored"})
            return {terminate: () => {}}
        }, [plugin.address.uuid])
        expect(failed).toEqual([expect.objectContaining({state: "failed", message: "not stored"})])
    })
})
