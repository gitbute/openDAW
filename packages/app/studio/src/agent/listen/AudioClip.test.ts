import {describe, expect, it} from "vitest"
import {WavFile} from "@opendaw/lib-dsp"
import {AudioClip} from "./AudioClip"

const sine = (frequency: number, sampleRate: number, seconds: number, amplitude: number = 0.5): Float32Array =>
    Float32Array.from({length: Math.round(sampleRate * seconds)}, (_value, index) => amplitude * Math.sin(2 * Math.PI * frequency * index / sampleRate))

// peak away from the edges, where the filter has no history
const innerPeak = (samples: Float32Array): number => {
    const margin = Math.floor(samples.length / 10)
    return samples.subarray(margin, samples.length - margin).reduce((max, sample) => Math.max(max, Math.abs(sample)), 0)
}

describe("AudioClip", () => {
    it("averages the channels to mono", () => {
        const mono = AudioClip.downmix([new Float32Array([1, 0.5]), new Float32Array([0, -0.5])])
        expect(Array.from(mono)).toEqual([0.5, 0])
    })

    it("keeps a tone in the passband and its length when resampling 48 kHz and 44.1 kHz to 24 kHz", () => {
        for (const rate of [48_000, 44_100]) {
            const output = AudioClip.resample(sine(1000, rate, 1), rate, AudioClip.SampleRate)
            expect(output.length).toBe(AudioClip.SampleRate)
            expect(innerPeak(output)).toBeCloseTo(0.5, 2)
        }
    })

    it("removes content above the new Nyquist frequency instead of folding it back", () => {
        const output = AudioClip.resample(sine(15_000, 48_000, 1), 48_000, AudioClip.SampleRate)
        expect(innerPeak(output)).toBeLessThan(0.005)
    })

    it("upsamples without changing a tone", () => {
        const output = AudioClip.resample(sine(440, 16_000, 1), 16_000, AudioClip.SampleRate)
        expect(output.length).toBe(AudioClip.SampleRate)
        expect(innerPeak(output)).toBeCloseTo(0.5, 2)
    })

    it("encodes what the model hears: a 24 kHz mono 16-bit WAV data URL", () => {
        const url = AudioClip.encode([sine(1000, 48_000, 0.5), sine(1000, 48_000, 0.5)], 48_000)
        const prefix = "data:audio/wav;base64,"
        expect(url.startsWith(prefix)).toBe(true)
        const bytes = Uint8Array.from(atob(url.slice(prefix.length)), character => character.charCodeAt(0))
        const audio = WavFile.decodeFloats(bytes.buffer)
        expect(audio.sampleRate).toBe(24_000)
        expect(audio.numberOfChannels).toBe(1)
        expect(audio.numberOfFrames).toBe(12_000)
    })

    it("encodes base64 across chunk boundaries like Buffer", () => {
        const bytes = Uint8Array.from({length: 70_000}, (_value, index) => (index * 7) % 256)
        expect(AudioClip.base64(bytes)).toBe(Buffer.from(bytes).toString("base64"))
    })
})
