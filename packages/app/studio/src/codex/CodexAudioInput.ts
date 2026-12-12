import {isDefined, Nullable} from "@opendaw/lib-std"
import {AudioClip} from "@/agent/listen/AudioClip"

export namespace CodexAudioInput {
    export type Attachment = {
        readonly name: string
        readonly seconds: number
        readonly trimmed: boolean
        readonly url: string
    }

    export const MaxSeconds = 180
    export const MaxFiles = 4

    const AudioExtensions = /\.(wav|wave|aif|aiff|flac|mp3|ogg|oga|opus|m4a|aac|webm)$/i

    export const filesOf = (data: Nullable<DataTransfer>): ReadonlyArray<File> => isDefined(data)
        ? Array.from(data.files).filter(file => file.type.startsWith("audio/") || AudioExtensions.test(file.name)) : []

    const duration = (seconds: number): string => seconds < 60 ? `${seconds.toFixed(1)} s`
        : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`

    export const label = ({name, seconds, trimmed}: Attachment): string =>
        `${name} · ${duration(seconds)}${trimmed ? " (first part)" : ""}`

    // tells the model which audio input is which file, in the order they follow the text
    export const prompt = (text: string, audio: ReadonlyArray<Attachment>): string => {
        if (audio.length === 0) {return text}
        const files = audio.map((attachment, index) => `${index + 1}. ${label(attachment)}`).join("; ")
        const note = `[The user attached ${audio.length === 1 ? "an audio file" : `${audio.length} audio files`}, `
            + `in this order: ${files}. You hear it as 24 kHz mono: no stereo image, nothing above about 11 kHz, `
            + "and absolute pitch and key by ear are unreliable.]"
        return text.length === 0 ? note : `${text}\n\n${note}`
    }

    export const fromChannels = (name: string, channels: ReadonlyArray<Float32Array>, sampleRate: number): Attachment => {
        const total = channels.at(0)?.length ?? 0
        const frames = Math.min(total, Math.round(MaxSeconds * sampleRate))
        const url = AudioClip.encode(channels.map(channel => channel.subarray(0, frames)), sampleRate)
        return {name, seconds: frames / sampleRate, trimmed: frames < total, url}
    }

    export const encode = async (file: File): Promise<Attachment> => {
        const context = new OfflineAudioContext(1, 1, AudioClip.SampleRate)
        const buffer = await context.decodeAudioData(await file.arrayBuffer())
        const channels = Array.from({length: buffer.numberOfChannels}, (_, channel) => buffer.getChannelData(channel))
        return fromChannels(file.name, channels, buffer.sampleRate)
    }
}
