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
            device: "Verb", clapId: "com.acme.verb", uuid: UUID.toString(plugin.address.uuid), state: "ready",
            parameters: 1, changed: ["Decay=2.5"], find: expect.stringContaining("search"), usage: expect.stringContaining("addValueTrack")
        }])
        expect(terminated).toHaveLength(1)
        expect(WclapPlugins.parametersOf(boxGraph, "com.acme.verb")).toHaveLength(1)
        expect(WclapPlugins.parametersOf(boxGraph, "com.other")).toEqual([])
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
