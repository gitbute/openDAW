import {describe, expect, it} from "vitest"
import {ReferenceCompare} from "./ReferenceCompare"

const SampleRate = 48_000
const Seconds = 4
const Centers = [63, 125, 250, 500, 1000, 2000, 4000, 8000]

// equal sines per octave, one of them boosted, plus a 55 Hz kick per beat (120 BPM)
const track = (boostHz: number, boost: number, gain: number, kick: number, sampleRate: number = SampleRate): ReadonlyArray<Float32Array> => {
    const frames = Seconds * sampleRate
    const left = new Float32Array(frames), right = new Float32Array(frames)
    for (let index = 0; index < frames; index++) {
        const time = index / sampleRate
        let value = 0
        Centers.forEach((hz, band) => value += (hz === boostHz ? boost : 1) * 0.04 * Math.sin(2 * Math.PI * hz * time + band))
        const beat = time % 0.5
        value += kick * Math.exp(-beat / 0.05) * Math.sin(2 * Math.PI * 55 * beat)
        left[index] = gain * value
        right[index] = gain * (value + 0.01 * Math.sin(2 * Math.PI * 3000 * time))
    }
    return [left, right]
}

describe("ReferenceCompare", () => {
    it("reads band balance, loudness gap and the kick-to-bass ratio against a reference", () => {
        const mix = track(1000, 1, 1, 0.6)
        const reference = {name: "ref.wav", channels: track(1000, 2, 0.5, 0.2, 44_100), sampleRate: 44_100}
        const result = ReferenceCompare.compare(mix, SampleRate, reference)
        const balance = result.balanceDb as Record<string, number>
        expect(balance["1k"] - balance["250"]).toBeLessThan(-5)
        expect(balance["1k"] - balance["250"]).toBeGreaterThan(-7)
        expect(Math.abs(balance["2k"] - balance["250"])).toBeLessThan(1)
        expect(balance["63"]).toBeGreaterThan(balance["250"])
        const [mixLufs, refLufs] = result.lufs as Array<number>
        expect(mixLufs - refLufs).toBeGreaterThan(4)
        const [mixRatio, refRatio] = result.lowPulseDb as Array<number>
        expect(mixRatio).toBeGreaterThan(refRatio + 3)
        expect(result.sample).toBe("ref.wav")
        expect(result.seconds).toBe(4)
        console.info(`reference: ${JSON.stringify(result).length} chars ${JSON.stringify(result)}`)
        expect(JSON.stringify(result).length).toBeLessThan(600)
    })
})
