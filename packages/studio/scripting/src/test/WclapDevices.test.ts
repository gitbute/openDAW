import {describe, expect, it} from "vitest"
import {UUID} from "@opendaw/lib-std"
import {ScriptWclapAnswer, ScriptWclapParameter, ScriptWclapQuery} from "../ScriptHostProtocol"
import {createFixture, impl} from "./Fixture"

// MNO-like: two modules with the same parameter names, a stepped wave and plain values with texts
const Reported: ReadonlyArray<ScriptWclapParameter> = [
    {id: 1, name: "Wave", module: "Oscillator 1", flags: 1, min: 0, max: 2, defaultValue: 0, value: 0, text: "Sine",
        steps: [{value: 0, text: "Sine"}, {value: 1, text: "Saw"}, {value: 2, text: "Square"}]},
    {id: 2, name: "Decay", module: "Envelope 1", flags: 0, min: 0, max: 5, defaultValue: 0.2, value: 0.2, text: "0.200 s", steps: []},
    {id: 3, name: "Decay", module: "Envelope 2", flags: 0, min: 0, max: 5, defaultValue: 0.2, value: 0.2, text: "0.200 s", steps: []},
    {id: 4, name: "Bypass", module: "", flags: 1 | (1 << 4), min: 0, max: 1, defaultValue: 0, value: 0, text: "Off", steps: []},
    {id: 5, name: "Hidden", module: "", flags: 1 << 2, min: 0, max: 1, defaultValue: 0, value: 0, text: "", steps: []}
]

const Empty: ScriptWclapAnswer = {parameters: [], presets: [], texts: [], value: null, state: null}

const fakePlugin = (query: ScriptWclapQuery): ScriptWclapAnswer => {
    switch (query.type) {
        case "describe":
            return {...Empty, parameters: Reported, presets: ["Init", "Pluck"]}
        case "texts":
            return {...Empty, texts: query.values.map(({value}) => `${value.toFixed(3)} s`)}
        case "parse": {
            const match = /^([\d.]+)\s*s$/.exec(query.text)
            return {...Empty, value: match === null ? null : Number(match[1])}
        }
        case "preset":
            return {...Empty, state: new Int8Array([1, 2, 3]), parameters: Reported.map(parameter =>
                parameter.id === 2 ? {...parameter, value: 1.5, text: "1.500 s"} : parameter)}
    }
}

describe("WebCLAP devices in one script", () => {
    it("swaps by unit identity and replays the exact plugin patch and ordered parameter edits", async () => {
        const {api, host, project} = createFixture()
        host.wclap = fakePlugin
        const device = "wclap:com.test.mno"
        host.additions.set(device, {type: "wclap", role: "instrument", url: "opfs:/wclap/m", clapId: "com.test.mno", name: "MNO"})
        const first = project.addInstrumentUnit("Vaporisateur", {label: "Lead"})
        const second = project.addInstrumentUnit("Nano")
        second.label = first.label
        project.openInStudio()
        const copy = await api.getProject()
        const preset = "Banks/Folder A/Pluck"
        const params = [{path: "Envelope 2/Decay", value: 2.5}, {path: "3", value: "0.75 s"}]
        await copy.instrumentUnits[1].setSound({device, preset, params})
        copy.openInStudio()
        expect(host.wclapQueries.find(query => query.type === "preset")).toMatchObject({name: preset})
        const reopened = await api.getProject()
        expect(reopened.instrumentUnits.map(unit => unit.uuid)).toEqual([first.uuid, second.uuid])
        expect(reopened.instrumentUnits[0].instrument.key).toBe("Vaporisateur")
        const unit = reopened.instrumentUnits[1]
        if (!unit.hasInstrument("Wclap")) {throw Error("Expected WebCLAP")}
        expect(unit.label).toBe(first.label)
        expect(unit.instrument.parameter(2).value).toBe(1.5)
        expect(unit.instrument.parameter(3).value).toBe(0.75)
        const lane = unit.addValueTrack(unit.instrument.parameter(3), "value")
        await unit.setSound({preset})
        expect(unit.valueTracks).toEqual([lane])
        await expect(unit.setSound({device: "Nano"})).rejects.toThrow(lane.uuid)
    })

    it("loads parameters with ready(), resolves paths and ids, reads and writes texts", async () => {
        const {api, host, project} = createFixture()
        host.wclap = fakePlugin
        host.additions.set("wclap:com.test.mno", {type: "wclap", role: "instrument", url: "opfs:/wclap/m", clapId: "com.test.mno", name: "MNO"})
        const synth = await api.add("wclap:com.test.mno", project)
        expect(() => synth.parameter("Decay")).toThrow(/await device.ready\(\)/)
        const parameters = await synth.ready()
        expect(parameters.map(parameter => parameter.path)).toEqual(["Oscillator 1/Wave", "Envelope 1/Decay", "Envelope 2/Decay", "Bypass"])
        expect(parameters.map(parameter => parameter.kind)).toEqual(["stepped", "continuous", "continuous", "bypass"])
        expect(() => synth.parameter("Decay")).toThrow(/"Envelope 1\/Decay" \(id 2\), "Envelope 2\/Decay" \(id 3\)/)
        expect(synth.parameter("envelope 2/decay").id).toBe(3)
        expect(synth.parameter(3).path).toBe("Envelope 2/Decay")
        expect(synth.parameter("#2").path).toBe("Envelope 1/Decay")
        const wave = synth.parameter("Wave")
        expect([wave.text, wave.steps.map(step => step.text)]).toEqual(["Sine", ["Sine", "Saw", "Square"]])
        wave.value = 2
        expect(wave.text).toBe("Square")
        expect(await wave.setText("saw")).toBe(1)
        const decay = synth.parameter("Envelope 2/Decay")
        expect(decay.text).toBe("0.200 s")
        expect(await decay.setText("0.75 s")).toBeCloseTo(0.75)
        expect(decay.text).toBe("0.750 s")
        decay.value = 2
        expect(decay.text).toBeNull()
        expect(await decay.format()).toBe("2.000 s")
        expect(decay.text).toBe("2.000 s")
        await expect(decay.setText("loud")).rejects.toThrow(/cannot read 'loud'/)
        expect(await synth.presets()).toEqual(["Init", "Pluck"])
        await synth.loadPreset("Pluck")
        expect(synth.parameter(2).value).toBeCloseTo(1.5)
        expect(synth.parameter(2).text).toBe("1.500 s")
        const lane = synth.audioUnit.addValueTrack(decay, "value")
        lane.addRegion({position: 0, duration: 3840}).addEvent({position: 0, nativeValue: 2.5})
        expect(lane.regions[0].events[0].value).toBeCloseTo(0.5)
        const lfo = project.addModulator("LFO")
        lfo.assign(decay, "value", 0.5)
        expect(impl(project).validate()).toBeUndefined()
        expect(host.wclapQueries.filter(query => query.type === "describe")).toHaveLength(2)
    })

    it("refuses out-of-range and misread texts and asks for ready() before texts", async () => {
        const {api, host, project} = createFixture()
        // a plugin that wraps "4.5 s" around to 0.5 s
        host.wclap = query => query.type === "parse" && query.text === "4.5 s" ? {...Empty, value: 0.5} : fakePlugin(query)
        host.additions.set("wclap:com.test.mno", {type: "wclap", role: "instrument", url: "opfs:/wclap/m", clapId: "com.test.mno", name: "MNO"})
        const synth = await api.add("wclap:com.test.mno", project)
        expect(() => synth.parameters).toThrow(/await device.ready\(\)/)
        await synth.ready()
        const decay = synth.parameter("Envelope 2/Decay")
        await expect(decay.setText("9 s")).rejects.toThrow("'9 s' is out of range (0.000 s to 5.000 s)")
        expect(decay.value).toBeCloseTo(0.2)
        await expect(decay.setText("4.5 s")).rejects.toThrow("the plugin read it as '0.500 s'")
        expect(decay.value).toBeCloseTo(0.2)
        expect(await decay.setText("4 s")).toBeCloseTo(4)
        project.openInStudio()
        const reopened = await api.getProject()
        const plugin = reopened.instrumentUnits[0].instrument
        if (plugin.key !== "Wclap") {throw new Error("expected the WebCLAP")}
        expect(plugin.parameters).toHaveLength(4)
        expect(() => plugin.parameter(3).text).toThrow(/await device.ready\(\)/)
        await plugin.ready()
        expect(plugin.parameter(3).text).toBe("4.000 s")
    })

    it("keeps the parameter boxes the studio would create, so its later report finds them", async () => {
        const {api, host, project} = createFixture()
        host.wclap = fakePlugin
        host.additions.set("wclap:com.test.mno", {type: "wclap", role: "instrument", url: "opfs:/wclap/m", clapId: "com.test.mno", name: "MNO"})
        const synth = await api.add("wclap:com.test.mno", project)
        await synth.ready()
        await synth.ready()
        expect(synth.parameters).toHaveLength(4)
        const studioUuid = (device: string, id: number): string => {
            const bytes = new Uint8Array(UUID.parse(device))
            const view = new DataView(bytes.buffer)
            view.setUint32(0, view.getUint32(0) ^ id)
            bytes[15] ^= 0xA5
            return UUID.toString(bytes as UUID.Bytes)
        }
        expect(synth.parameters.map(parameter => parameter.uuid)).toEqual(synth.parameters.map(parameter => studioUuid(synth.uuid, parameter.id)))
    })

    it("creates WebCLAP instruments only through openDAW.add, never in a layer, a pad or by setInstrument", () => {
        const {project} = createFixture()
        const composite = project.addInstrumentUnit("InstrumentComposite").instrument
        const layer = composite.addLayer("Vaporisateur")
        const playfield = project.addInstrumentUnit("Playfield").instrument
        const unit = project.addInstrumentUnit("Vaporisateur", {label: "Lead"})
        const layers = composite.layers.length, pads = playfield.pads.length
        const layerInstrument = layer.instrument, unitInstrument = unit.instrument
        expect(() => composite.addLayer("Wclap" as "Vaporisateur")).toThrow("openDAW.add")
        expect(() => layer.setInstrument("Wclap" as "Vaporisateur")).toThrow("openDAW.add")
        expect(() => playfield.addPad("Wclap" as "OpenDrumKick")).toThrow("openDAW.add")
        expect(() => unit.setInstrument("Wclap" as "Vaporisateur")).toThrow("openDAW.add")
        expect(composite.layers.length).toBe(layers)
        expect(layer.instrument).toBe(layerInstrument)
        expect(playfield.pads.length).toBe(pads)
        expect(unit.instrument).toBe(unitInstrument)
        expect(() => project.validate()).not.toThrow()
    })
})
