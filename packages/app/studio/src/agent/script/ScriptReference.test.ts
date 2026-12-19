import {describe, expect, it} from "vitest"
import {ScriptReference} from "./ScriptReference"

describe("edit_project inline scripting reference", () => {
    it("supplies current timeline, sound and routing signatures without a chapter lookup", () => {
        const text = ScriptReference.Guide
        expect(text.length).toBeLessThan(4100)
        expect(text).toContain(ScriptReference.Example)
        for (const fragment of [
            "name: string", "duration: ppqn", "loop: LoopArea", "addMarker(props?", "type MarkerProps",
            "findInstrumentUnit<", "NoteTrack {", "addRegion(props?", "type NoteRegionProps",
            "NoteRegion {", "addEvents(events:", "AudioUnit {", "output: Nullable", "Send {",
            "findAudioEffect<", "addSound(project:"
        ]) {expect(text).toContain(fragment)}
        expect(text).not.toContain("get_studio_docs")
    })

    it("returns matching receiver signatures or the actual expected properties on type errors", () => {
        const typo = "Property 'addMarkr' does not exist on type 'Project'. Did you mean 'addMarker'?"
        expect(ScriptReference.diagnostic(typo).unwrap("typo")).toContain("Project.addMarker(props?: MarkerProps)")
        const badProps = "Object literal may only specify known properties, and 'time' does not exist in type 'NoteRegionProps'."
        expect(ScriptReference.diagnostic(badProps).unwrap("badProps")).toContain('"position"')
        expect(ScriptReference.diagnostic("Property 'end' does not exist on type 'LoopArea'.").unwrap("loop")).toContain("to: ppqn")
        expect(ScriptReference.diagnostic("Property 'fn' does not exist on type 'MyClass'.").isEmpty()).toBe(true)
    })
})
