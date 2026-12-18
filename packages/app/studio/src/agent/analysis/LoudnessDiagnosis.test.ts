import {describe, expect, it} from "vitest"
import type {AgentRender, AgentRenderStem} from "@/agent/listen/AgentRender"
import type {ReductionSeries} from "@/agent/listen/DynamicsMeter"
import {LoudnessDiagnosis} from "./LoudnessDiagnosis"

const SampleRate = 48_000
const Frames = SampleRate * 2
const BeatFrames = SampleRate / 2
const Quantum = 128

// kick bursts of 60 ms on each beat (peak 0.9), a steady pad at 0.25 and a bass at 0.4 between the kicks
const kick = Float32Array.from({length: Frames}, (_value, index) =>
    index % BeatFrames < 0.06 * SampleRate ? 0.9 * Math.sin(2 * Math.PI * 60 * index / SampleRate) : 0)
const pad = Float32Array.from({length: Frames}, (_value, index) => 0.25 * Math.sin(2 * Math.PI * 440 * index / SampleRate))
const bass = Float32Array.from({length: Frames}, (_value, index) =>
    index % BeatFrames > 0.15 * SampleRate ? 0.4 * Math.sin(2 * Math.PI * 55 * index / SampleRate) : 0)
const mix = Float32Array.from({length: Frames}, (_value, index) => kick[index] + pad[index] + bass[index])

const stem = (label: string, channel: Float32Array, feeds: ReadonlyArray<string> = []): AgentRenderStem =>
    ({label, unitUuid: label, channels: [channel, channel], silent: false, feeds})

const render = (reductions: ReadonlyArray<ReductionSeries>, stems: ReadonlyArray<AgentRenderStem>): AgentRender => ({
    sampleRate: SampleRate, mix: [mix, mix], stems, bars: {from: 1, to: 1}, startSeconds: 0, durationSeconds: 2,
    tailSeconds: 0, barStartFrames: [0], stepSeconds: 0.125, bpm: 120, signature: [4, 4], warnings: [], reductions
})

// gain reduction while the mix exceeds 0.8
const limiter = (threshold: number): ReductionSeries => {
    const quanta = Math.ceil(Frames / Quantum)
    const reductionDb = new Float32Array(quanta)
    for (let quantum = 0; quantum < quanta; quantum++) {
        let peak = 0
        for (let index = quantum * Quantum; index < Math.min(Frames, (quantum + 1) * Quantum); index++) {peak = Math.max(peak, Math.abs(mix[index]))}
        reductionDb[quantum] = peak > threshold ? 20 * Math.log10(threshold / peak) : 0
    }
    return {unit: "Master", device: "Maximizer #1", kind: "Maximizer", quantumFrames: Quantum, reductionDb}
}

describe("LoudnessDiagnosis", () => {
    it("attributes the limiter's gain reduction to the stem whose peaks drive it", () => {
        const result = LoudnessDiagnosis.diagnose(render([limiter(0.8)], [stem("PsyKick", kick), stem("Pad", pad), stem("Bass", bass)]))
        expect(result?.limiter).toBe("Master Maximizer #1")
        const drivers = result?.drivenBy
        expect(Array.isArray(drivers) && drivers[0]).toEqual({stem: "PsyKick", share: 1})
        expect(result?.verdict).toBe("'PsyKick' peaks carry 100% of the gain reduction")
        console.info(`loudness diagnosis: ${JSON.stringify(result).length} chars`)
        expect(JSON.stringify(result).length).toBeLessThan(400)
    })
    it("leaves buses fed by other stems out and falls back to the mix peaks without a limiter", () => {
        const stems = [stem("PsyKick", kick, ["Drums"]), stem("Drums", kick), stem("Pad", pad), stem("Bass", bass)]
        expect(LoudnessDiagnosis.sources(stems).map(entry => entry.label)).toEqual(["PsyKick", "Pad", "Bass"])
        const result = LoudnessDiagnosis.diagnose(render([], stems))
        expect(String(result?.basis)).toContain("loudest 1%")
        const drivers = result?.drivenBy
        expect(Array.isArray(drivers) && drivers[0]).toEqual({stem: "PsyKick", share: 1})
    })
    it("says nothing without at least two source stems", () => {
        expect(LoudnessDiagnosis.diagnose(render([limiter(0.8)], [stem("PsyKick", kick)]))).toBeUndefined()
    })
})
