import {describe, expect, it} from "vitest"
import {DensityInput, DensityStem, MixDensity} from "./MixDensity"

const sampleRate = 48_000
const stepSeconds = 0.125
const barSeconds = 2

const hz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12)

type Shape = (time: number, index: number) => number

// one event per listed 16th slot in every playing bar, each lasting until the next event
const part = (label: string, bars: number, slots: ReadonlyArray<number>, shape: Shape, playing?: ReadonlyArray<number>): DensityStem => {
    const out = new Float32Array(bars * barSeconds * sampleRate)
    const onsets: Array<number> = []
    let counter = 0
    for (let bar = 0; bar < bars; bar++) {
        if (playing !== undefined && !playing.includes(bar)) {continue}
        slots.forEach((slot, index) => {
            const start = bar * barSeconds + slot * stepSeconds
            const end = bar * barSeconds + (slots[index + 1] ?? 16) * stepSeconds
            onsets.push(start)
            for (let frame = Math.round(start * sampleRate); frame < Math.round(end * sampleRate); frame++) {
                out[frame] = shape(frame / sampleRate - start, counter)
            }
            counter++
        })
    }
    return {label, channels: [out, out], onsets}
}

const melody = (pitches: ReadonlyArray<number>, gain: number, decay: number = 0.3): Shape => (time, index) =>
    Math.sin(2 * Math.PI * hz(pitches[index % pitches.length]) * time) * gain * Math.exp(-time / decay)

const chord = (pitches: ReadonlyArray<number>, gain: number): Shape => time =>
    pitches.reduce((sum, pitch) => sum + Math.sin(2 * Math.PI * hz(pitch) * time), 0) * gain / pitches.length

const kick: Shape = time => Math.sin(2 * Math.PI * 55 * time) * 0.6 * Math.exp(-time / 0.04)

const noise = (gain: number): Shape => {
    let seed = 12345
    return time => {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        return (seed / 0x3fffffff - 1) * gain * Math.exp(-time / 0.02)
    }
}

const inputOf = (bars: number, stems: ReadonlyArray<DensityStem>): DensityInput => {
    const frames = bars * barSeconds * sampleRate
    const mix = new Float32Array(frames)
    stems.forEach(({channels: [channel]}) => channel.forEach((value, index) => mix[index] += value))
    return {
        sampleRate, mix: [mix, mix], stems, musicalEnd: frames, firstBar: 1, stepSeconds,
        barStartFrames: Array.from({length: bars}, (_entry, bar) => bar * barSeconds * sampleRate)
    }
}

const eighths = [0, 2, 4, 6, 8, 10, 12, 14]
const offbeats = [1, 3, 5, 7, 9, 11, 13, 15]
const sixteenths = Array.from({length: 16}, (_entry, slot) => slot)
const quarters = [0, 4, 8, 12]

const overloaded = (bars: number): ReadonlyArray<DensityStem> => [
    part("Kick", bars, quarters, kick),
    part("Hat", bars, sixteenths, noise(0.1)),
    part("Bass", bars, eighths, melody([36, 36, 43, 41], 0.4, 1)),
    part("Lead", bars, eighths, melody([96, 99, 101, 103], 0.2)),
    part("Guitar", bars, offbeats, melody([98, 100, 103, 97], 0.16)),
    part("Mallet", bars, [0, 3, 6, 8, 11, 14], melody([101, 96, 104, 99], 0.16)),
    part("Chops", bars, quarters, melody([100, 97, 102], 0.14))]

describe("MixDensity", () => {
    it("reports a part entering halfway with a range of element counts", () => {
        const stems = [...overloaded(8), part("Chords", 8, [0], chord([72, 76, 79], 0.1), [4, 5, 6, 7])]
        const summary = MixDensity.summarize(MixDensity.measure(inputOf(8, stems)), false)
        expect(summary.parts).toMatchObject({Chords: "pad G5"})
        expect(summary.rows).toHaveLength(2)
        expect((summary.rows as ReadonlyArray<string>)[1]).toMatch(/^bars 5-8: 8 stems, 7 elements .*; in: Chords$/)
        expect(summary.flags).toContain("6-7 elements in bars 1-8")
        expect(String(summary.line)).toMatch(/^bars 1-8: up to 7 elements .*; 1 entry or exit, longest unchanged 4 bars$/)
    })
    it("classifies parts and counts elements, foreground, crowding and collisions of an overloaded drop", () => {
        const reading = MixDensity.measure(inputOf(8, overloaded(8)))
        const summary = MixDensity.summarize(reading, false)
        expect(summary.parts).toEqual({
            Kick: "perc", Hat: "perc", Bass: "melodic F2", Lead: "melodic F7", Guitar: "melodic E7", Mallet: "melodic F7", Chops: "melodic E7"
        })
        reading.spans.forEach(span => expect(span.elements).toEqual(["Bass", "Lead", "Guitar", "Mallet", "Chops", "percussion"]))
        expect(reading.spans[0].foreground).toEqual(["Lead", "Guitar", "Mallet", "Chops"])
        const presence = MixDensity.Bands.findIndex(({key}) => key === "presence")
        expect([...reading.spans[0].bands[presence]].sort()).toEqual(["Chops", "Guitar", "Lead", "Mallet"])
        expect(reading.collisions.map(({first, second}) => [first, second].sort().join(" x "))).toEqual(expect.arrayContaining(["Guitar x Lead"]))
        const flags = summary.flags as ReadonlyArray<string>
        expect(flags).toContain("6 elements in bars 1-8")
        expect(flags.some(flag => flag.startsWith("2-4 kHz: 4 stems at once in bars 1-8"))).toBe(true)
        expect(flags).toContain("4 foreground parts at once in bars 1-8 (Lead, Guitar, Mallet, Chops)")
        expect(flags).toContain("Guitar x Lead collide: same register, different rhythm (bars 1-8)")
        expect(flags).toContain("no entries or exits for 8 bars (bars 1-8)")
        expect(summary.line).toBe("bars 1-8: 6 elements (4 foreground: Lead, Guitar, Mallet, Chops); 2-4 kHz: Lead, Guitar, Mallet, Chops; collisions: Guitar x Lead, Mallet x Lead, Mallet x Guitar, Chops x Guitar, Chops x Mallet; no entries/exits for 8 bars")
        expect(summary.rows).toBeUndefined()
    })
    it("reads a sparse arrangement: one foreground part, separate bands, entries and exits, no flags", () => {
        const stems = [
            part("Bass", 4, eighths, melody([36, 36, 43, 41], 0.4, 1)),
            part("Pad", 4, [0], chord([67, 71, 74], 0.15), [0, 1, 2]),
            part("Lead", 4, eighths, melody([84, 87, 89, 91], 0.2), [2, 3])]
        const summary = MixDensity.summarize(MixDensity.measure(inputOf(4, stems)), false)
        expect(summary.parts).toEqual({Bass: "melodic F2", Pad: "pad D5", Lead: "melodic F6"})
        expect(summary.line).toBe("bars 1-4: up to 3 elements (1 foreground: Lead); 2 entries/exits, longest unchanged 2 bars")
        expect(summary.rows).toEqual([
            "bars 1-2: 2 stems, 2 elements (0 foreground); 2.3 onsets/beat",
            "bar 3: 3 stems, 3 elements (1 foreground: Lead); 4.3 onsets/beat; in: Lead",
            "bar 4: 2 stems, 2 elements (1 foreground: Lead); 4 onsets/beat; out: Pad"])
        expect(summary.flags).toBeUndefined()
        expect(summary.overall).toMatchObject({activeMean: 2.3, collisions: 0, changesPer8Bars: 5.3, longestUnchangedBars: 2})
    })
    it("fuses a doubling into one element and flags it as redundant when it sits close in level", () => {
        const stems = [
            part("Lead", 4, eighths, melody([84, 87, 89, 91], 0.2)),
            part("Double", 4, eighths, melody([96, 99, 101, 103], 0.15)),
            part("Bass", 4, eighths, melody([36, 36, 43, 41], 0.4, 1))]
        const reading = MixDensity.measure(inputOf(4, stems))
        expect(reading.spans[0].elements).toEqual(["Lead+Double", "Bass"])
        expect(MixDensity.flags(reading)).toContain("Double doubles Lead at -2.5 dB (bars 1-4)")
        expect(reading.spans[0].foreground).toHaveLength(1)
        expect(reading.doublings.map(({first, second}) => `${second} doubles ${first}`)).toEqual(["Double doubles Lead"])
        expect(reading.collisions).toEqual([])
    })
    it("measures turn-taking between two foreground parts", () => {
        const stems = [
            part("Lead", 4, [0, 2, 4, 6], melody([84, 87, 89, 91], 0.2, 0.15)),
            part("Answer", 4, [8, 10, 12, 14], melody([86, 82, 84, 79], 0.2, 0.15))]
        const reading = MixDensity.measure(inputOf(4, stems))
        expect(reading.turnTaking?.correlation).toBeLessThan(0)
        expect(reading.turnTaking?.leadRests).toBeGreaterThan(0.3)
        expect(reading.turnTaking?.overlap).toBeLessThan(MixDensity.TalkOverOverlap)
        expect(reading.spans.every(span => span.foreground.length === 1)).toBe(true)
        expect(MixDensity.flags(reading).some(flag => flag.includes("foreground"))).toBe(false)
    })
    it("counts the kit as one element, sums onsets per beat and groups stems on the same grid", () => {
        const stems = [
            part("Kick", 4, quarters, kick), part("Hat", 4, sixteenths, noise(0.1)), part("Shaker", 4, sixteenths, noise(0.08)),
            part("Rim", 4, [3, 7, 11, 15], noise(0.1)), part("Arp", 4, sixteenths, melody([84, 88, 91, 96], 0.15, 0.1))]
        const reading = MixDensity.measure(inputOf(4, stems))
        expect(reading.spans[0].elements).toEqual(["Arp", "percussion"])
        expect(reading.spans[0].grids.find(({grid}) => grid === "1/16")?.stems).toEqual(["Hat", "Shaker", "Rim", "Arp"])
        const [line] = MixDensity.summarize(reading, true).rows as ReadonlyArray<Record<string, unknown>>
        expect(line.onsetsPerBeat).toBe(14)
        expect(MixDensity.summarize(reading, false).line).toBe("bars 1-4: 2 elements (1 foreground: Arp); no entries/exits for 4 bars")
    })
    it("groups long ranges into spans of 2 or 4 bars and reports the change between two readings", () => {
        expect([1, 16, 17, 32, 33, 64].map(MixDensity.spanBarsOf)).toEqual([1, 1, 2, 2, 4, 4])
        const stems = overloaded(4)
        const before = MixDensity.summarize(MixDensity.measure(inputOf(4, stems), 2), false)
        const after = MixDensity.summarize(MixDensity.measure(inputOf(4, stems.filter(({label}) => label !== "Mallet")), 2), false)
        expect(MixDensity.delta(before, after)).toMatchObject({activeMean: -1, elementsMean: -1})
        expect(MixDensity.delta(before, {note: "no stems"})).toBeUndefined()
    })
})
