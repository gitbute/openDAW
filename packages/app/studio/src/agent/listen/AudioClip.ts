import {int} from "@opendaw/lib-std"
import {WavFile} from "@opendaw/lib-dsp"

export namespace AudioClip {
    // the model's audio input decodes everything to 24 kHz mono (measured), so clips are sent as that
    export const SampleRate = 24_000
    export const BitDepth = 16
    export const MaxSecondsPerCall = 90
    export const Hearing = "You hear a 24 kHz mono downmix: no stereo image, nothing above about 11 kHz, and absolute pitch "
        + "and key by ear are unreliable (intervals hold). Check stereo, air, sub and notes with listen and inspect_notes."
    export const CodeCell = "From a code cell the result is one string: the JSON, then one data:audio URL per line. Call "
        + "audio(line) for each line that starts with \"data:audio\" and text(line) for the rest; never pass the whole "
        + "result to text(), otherwise you hear nothing."
    const HalfTaps = 16
    const CutoffShare = 0.92
    const TableResolution = 512
    const ChunkBytes = 0x8000

    export const downmix = (channels: ReadonlyArray<Float32Array>): Float32Array => {
        const frames = channels.reduce((min, channel) => Math.min(min, channel.length), channels[0]?.length ?? 0)
        const mono = new Float32Array(frames)
        if (channels.length === 0) {return mono}
        const scale = 1.0 / channels.length
        channels.forEach(channel => {
            for (let frame = 0; frame < frames; frame++) {mono[frame] += channel[frame] * scale}
        })
        return mono
    }

    const kernelOf = (cutoff: number, span: number): Float32Array => {
        const kernel = new Float32Array(Math.ceil(span * TableResolution) + 2)
        for (let index = 0; index < kernel.length; index++) {
            const distance = index / TableResolution
            const window = distance >= span ? 0.0
                : 0.42 + 0.5 * Math.cos(Math.PI * distance / span) + 0.08 * Math.cos(2.0 * Math.PI * distance / span)
            const argument = Math.PI * cutoff * distance
            kernel[index] = cutoff * (argument === 0.0 ? 1.0 : Math.sin(argument) / argument) * window
        }
        return kernel
    }

    // Blackman-windowed sinc from a table, low-passed below the lower of both Nyquist frequencies
    export const resample = (input: Float32Array, fromRate: number, toRate: number): Float32Array => {
        if (fromRate === toRate) {return input}
        const ratio = toRate / fromRate
        const length: int = Math.max(0, Math.round(input.length * ratio))
        const output = new Float32Array(length)
        const span = HalfTaps / Math.min(1.0, ratio)
        const kernel = kernelOf(Math.min(1.0, ratio) * CutoffShare, span)
        for (let index = 0; index < length; index++) {
            const center = index / ratio
            const first = Math.max(0, Math.ceil(center - span))
            const last = Math.min(input.length - 1, Math.floor(center + span))
            let sum = 0.0
            for (let source = first; source <= last; source++) {
                const position = Math.abs(source - center) * TableResolution
                const lower = Math.floor(position)
                const fraction = position - lower
                sum += input[source] * (kernel[lower] + (kernel[lower + 1] - kernel[lower]) * fraction)
            }
            output[index] = sum
        }
        return output
    }

    export const base64 = (bytes: Uint8Array): string => {
        const chunks: Array<string> = []
        for (let offset = 0; offset < bytes.length; offset += ChunkBytes) {
            chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + ChunkBytes)))
        }
        return btoa(chunks.join(""))
    }

    export const wavDataUrl = (mono: Float32Array, sampleRate: number): string => {
        const wav = WavFile.encodeInts16({
            sampleRate, length: mono.length, numberOfChannels: 1, getChannelData: () => mono
        })
        return `data:audio/wav;base64,${base64(new Uint8Array(wav))}`
    }

    // what the model hears: downmixed, resampled to 24 kHz, 16-bit WAV
    export const encode = (channels: ReadonlyArray<Float32Array>, sampleRate: number): string =>
        wavDataUrl(resample(downmix(channels), sampleRate, SampleRate), SampleRate)

    export const scale = (channels: ReadonlyArray<Float32Array>, factor: number): ReadonlyArray<Float32Array> =>
        factor === 1.0 ? channels : channels.map(channel => channel.map(sample => sample * factor))

    export const format = {container: "wav", sampleRate: SampleRate, channels: 1, bitDepth: BitDepth}
}
