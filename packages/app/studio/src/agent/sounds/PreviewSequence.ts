import {isDefined} from "@opendaw/lib-std"
import type {JsonObject} from "@/agent/AgentTool"
import type {AgentRender} from "@/agent/listen/AgentRender"
import {AudioClip} from "@/agent/listen/AudioClip"
import type {SoundVariation} from "./SoundPreviewSpec"

export namespace PreviewSequence {
    export const controlHints = (variations: ReadonlyArray<SoundVariation>): JsonObject => {
        const devices = new Set(variations.flatMap(({sound: {device}}) =>
            isDefined(device) && device.startsWith("wclap:") ? [device] : []))
        return devices.size === 0 ? {} : {
            followUp: Array.from(devices, device => ({tool: "browse_library", arguments: {controls: [device]}}))
        }
    }

    export const candidate = ({sound: {device, preset, code, params}}: SoundVariation, result: JsonObject): JsonObject => ({
        ...result,
        sound: {
            ...(isDefined(device) ? {device} : {}), ...(isDefined(preset) ? {preset} : {}),
            ...(isDefined(code) ? {code} : {}), params
        }
    })

    export const append = (clips: Array<Float32Array>, {mix, sampleRate}: AgentRender): JsonObject => {
        const start = clips.reduce((sum, clip) => sum + clip.length, 0)
        const mono = AudioClip.resample(AudioClip.downmix(mix), sampleRate, AudioClip.SampleRate)
        clips.push(mono)
        return {fromSeconds: start / AudioClip.SampleRate, toSeconds: (start + mono.length) / AudioClip.SampleRate}
    }

    export const encode = (clips: ReadonlyArray<Float32Array>): string => {
        const mono = new Float32Array(clips.reduce((sum, clip) => sum + clip.length, 0))
        clips.reduce((start, clip) => {
            mono.set(clip, start)
            return start + clip.length
        }, 0)
        const peak = mono.reduce((maximum, sample) => Math.max(maximum, Math.abs(sample)), 1)
        return AudioClip.wavDataUrl(peak > 1 ? mono.map(sample => sample / peak) : mono, AudioClip.SampleRate)
    }
}
