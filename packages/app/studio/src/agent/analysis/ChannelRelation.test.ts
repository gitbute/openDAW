import {describe, expect, it} from "vitest"
import {ChannelRelation, RelationHit} from "./ChannelRelation"

const SampleRate = 48_000
const BeatFrames = SampleRate / 2
const Beats = 8
const BarStarts = [0, 4 * BeatFrames]

// a 55 Hz kick per beat, decaying with tau 40 ms
const kickTrack = (): Float32Array => {
    const out = new Float32Array(Beats * BeatFrames)
    for (let beat = 0; beat < Beats; beat++) {
        for (let index = 0; index < BeatFrames; index++) {
            const time = index / SampleRate
            out[beat * BeatFrames + index] = 0.9 * Math.exp(-time / 0.04) * Math.sin(2 * Math.PI * 55 * time)
        }
    }
    return out
}

// a 55 Hz bass note per beat from onsetMs to 400 ms, its phase relative to the kick's
const bassTrack = (onsetMs: number, phase: number, gain: number = 0.4): Float32Array => {
    const out = new Float32Array(Beats * BeatFrames)
    for (let beat = 0; beat < Beats; beat++) {
        const from = Math.round(onsetMs / 1000 * SampleRate), to = Math.round(0.4 * SampleRate)
        for (let index = from; index < to; index++) {
            const time = index / SampleRate
            const fade = Math.min(1, (index - from) / 48, (to - index) / 48)
            out[beat * BeatFrames + index] = gain * fade * Math.sin(2 * Math.PI * 55 * time + phase)
        }
    }
    return out
}

const read = (kick: Float32Array, bass: Float32Array) =>
    ChannelRelation.read([kick], [bass], ["Kick", "Bass"], ChannelRelation.LowBand, SampleRate, BarStarts, 1, BeatFrames)

const measure = (kick: Float32Array, bass: Float32Array): ReadonlyArray<RelationHit> => read(kick, bass).hits

describe("ChannelRelation", () => {
    it("finds one hit per beat of the first channel with its tail and a positive gap to the second", () => {
        const hits = measure(kickTrack(), bassTrack(130, 0))
        expect(hits.length).toBe(Beats)
        hits.forEach(hit => {
            const tailMs = (hit.tailEndFrame - hit.frame) / SampleRate * 1000
            expect(tailMs).toBeGreaterThan(90)
            expect(tailMs).toBeLessThan(110)
            expect(hit.gapMs).toBeGreaterThan(18)
            expect(hit.gapMs).toBeLessThan(40)
            expect(hit.sumDb).toBeNull()
        })
        expect(hits.map(hit => [hit.bar, hit.beat])).toEqual([[1, 1], [1, 2], [1, 3], [1, 4], [2, 1], [2, 2], [2, 3], [2, 4]])
    })
    it("reads an overlap as a negative gap and anti-phase as cancellation", () => {
        measure(kickTrack(), bassTrack(50, Math.PI, 0.2)).forEach(hit => {
            expect(hit.gapMs).toBeLessThan(-40)
            expect(hit.gapMs).toBeGreaterThan(-65)
            expect(hit.sumDb).toBeLessThan(-6)
        })
        measure(kickTrack(), bassTrack(50, 0, 0.2)).forEach(hit => expect(hit.sumDb).toBeGreaterThan(2))
    })
    it("works on the full band too", () => {
        const hits = ChannelRelation.read([kickTrack()], [bassTrack(130, 0)], ["A", "B"], ChannelRelation.FullBand,
            SampleRate, BarStarts, 1, BeatFrames).hits
        expect(hits.length).toBe(Beats)
        hits.forEach(hit => expect(hit.gapMs).toBeGreaterThan(15))
    })
    it("summarizes compactly with the worst beats", () => {
        const summary = ChannelRelation.summarize(read(kickTrack(), bassTrack(50, Math.PI, 0.8)), SampleRate)
        expect(summary.pair).toEqual(["Kick", "Bass"])
        expect(summary.band).toBe("30-120 Hz")
        expect(summary.hits).toBe(Beats)
        expect(summary.overlapping).toBe(Beats)
        expect(Array.isArray(summary.worst) && summary.worst.length).toBe(3)
        console.info(`relation summary: ${JSON.stringify(summary).length} chars ${JSON.stringify(summary)}`)
        expect(JSON.stringify(summary).length).toBeLessThan(400)
    })
    it("reads a second channel already sounding at the hit as full overlap with its ducking depth", () => {
        const bass = new Float32Array(Beats * BeatFrames).map((_value, index) => 0.3 * Math.sin(2 * Math.PI * 55 * index / SampleRate))
        measure(kickTrack(), bass).forEach(hit => {
            expect(hit.onsetFrame).toBe(hit.frame)
            expect(hit.gapMs).toBeLessThan(-70)
            expect(Math.abs(hit.duckDb ?? -99)).toBeLessThan(1)
        })
    })
})
