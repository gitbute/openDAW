import {describe, expect, it} from "vitest"
import {CatalogKnowledge} from "./CatalogKnowledge"

describe("CatalogKnowledge", () => {
    it("teaches the script devices keyAt/chordAt, @sidechain, @latency and custom views", () => {
        const devices = CatalogKnowledge.devices()
        const apparat = devices.card(devices.find("Apparat").unwrap())
        expect(apparat).toContain("keyAt")
        expect(apparat).toContain("@sidechain")
        expect(apparat).toContain("device.sidechain(\"<name>\").source = kickUnit")
        const reference = CatalogKnowledge.reference()
        expect(reference.lookup("ScriptSidechain").unwrap()).toContain("source: Nullable<SideChainSource>")
        expect(reference.lookup("WerkstattEffect.sideChain").unwrap()).toContain("inherited from ScriptSidechainHost")
        expect(reference.lookup("ChordShapeName").unwrap()).toContain("7b9 1171")
        expect(reference.lookup("ChordEventProps").unwrap()).toContain("shape?: int | ChordShapeName")
        const sends = reference.lookup("members:AuxSend").unwrap()
        expect(sends).toMatch(/^\(no type 'AuxSend'; the scripting API calls it Send\)\ninterface Send/)
        expect(sends).toContain("readonly target: AuxAudioUnit | GroupAudioUnit")
        expect(reference.lookup("members:AudioUnitImpl").unwrap()).toContain("calls it AudioUnit")
        expect(reference.lookup("members:Zzzz").isEmpty()).toBe(true)
        const members = reference.lookup("members:WerkstattEffect").unwrap()
        expect(members).toMatch(/^interface WerkstattEffect \(extends AudioEffect, ScriptDevice, ScriptSidechainHost\)/)
        expect(members).toContain("from ScriptDevice:\n- code: string")
        expect(members).toContain("- sidechain(label: string): ScriptSidechain")
        expect(members).toContain("from AudioEffect:")
        expect(members.length).toBeLessThan(6000)
        expect(reference.lookup("WclapEffect.*").unwrap()).toContain("- ready(): Promise<ReadonlyArray<WclapParameter>>")
        expect(reference.lookup("members AnyWclapDevice").unwrap()).toContain("is one of: WclapInstrument | WclapEffect | WclapMIDIEffect")
        expect(apparat).not.toContain("## Custom views")
        expect(devices.views(devices.find("Apparat").unwrap()).unwrap()).toContain("// @view")
        expect(apparat).toContain("## Entry points of class Processor")
        expect(apparat).toContain("## DSP library")
        expect(apparat).toContain("section \"views\" custom-view guide")
        expect(apparat.length).toBeLessThan(28_000)
        const werkstatt = devices.card(devices.find("Werkstatt").unwrap())
        expect(werkstatt).toContain("@latency")
        expect(werkstatt).toContain("this.latency = frames")
        expect(werkstatt.length).toBeLessThan(26_000)
        expect(devices.card(devices.find("Spielwerk").unwrap())).toContain("chordAt")
    })

    it("knows Korpus and the WebCLAP hosts with their manuals", () => {
        const devices = CatalogKnowledge.devices()
        const korpus = devices.find("Korpus").unwrap()
        expect(devices.card(korpus)).toContain("exciter")
        expect(devices.manual(korpus).nonEmpty()).toBe(true)
        const wclap = devices.find("WclapMidi").unwrap()
        expect(devices.card(wclap)).toContain("openDAW.add(\"wclap:<clapId>\", unit, index?)")
        expect(devices.manual(wclap).nonEmpty()).toBe(true)
        expect(devices.manual(devices.find("NoteFilter").unwrap()).nonEmpty()).toBe(true)
        expect(devices.palette()).toContain("Korpus")
    })

    it("indexes the new manual topics", () => {
        expect(CatalogKnowledge.Topics.map(topic => topic.slug)).toEqual([
            "community-scripts", "community-webclaps", "delay-compensation", "device-browser", "grooves", "group-bus",
            "key-and-chords", "mastering"
        ])
        expect(CatalogKnowledge.Topics.every(topic => topic.markdown.length > 200 && topic.title.length > 0)).toBe(true)
    })
})
