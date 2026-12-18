import {isDefined, Optional, panic} from "@opendaw/lib-std"
import {AudioMetrics} from "@opendaw/lib-dsp"
import type {JsonObject} from "@/agent/AgentTool"
import {MixSummary} from "@/agent/analysis/MixSummary"
import {MeasureMath} from "@/agent/analysis/descriptors/dsp/MeasureMath"
import {AgentRender} from "./AgentRender"
import {AudioClip} from "./AudioClip"

type Clip = {readonly samples: Float32Array, readonly level: AudioMetrics.Loudness}

export type ComparisonAudio = {readonly summary: JsonObject, readonly silent: boolean, readonly clip?: Clip}

export namespace ComparisonAudio {
    export const measure = (result: AgentRender, audio: boolean): ComparisonAudio => {
        const {mix, sampleRate, warnings, dynamics = []} = result
        if (AgentRender.frameCount(result) === 0 || mix.some(channel => !channel.every(Number.isFinite))) {
            return panic("The render contains no frames or invalid samples")
        }
        const {integratedLufs, truePeakDbtp, crestDb, silent} = AudioMetrics.loudness(mix, sampleRate)
        const summary = {
            mix: {
                lufs: silent ? null : MeasureMath.round(integratedLufs, 2),
                truePeakDbtp: MeasureMath.round(truePeakDbtp, 2),
                crestDb: MeasureMath.round(crestDb, 2), stereo: MixSummary.stereo(mix)
            },
            dynamics: dynamics.map(({unit, device, grAvgDb, grMaxDb, reducingShare}) =>
                ({unit, device, grAvgDb, grMaxDb, reducingShare})),
            warnings, silent
        }
        if (!audio || silent) {return {summary, silent}}
        const samples = AudioClip.resample(AudioClip.downmix(mix), sampleRate, AudioClip.SampleRate)
        const level = AudioMetrics.loudness([samples], AudioClip.SampleRate)
        if (level.silent) {return {summary: {...summary, audioUnavailable: "Silent mono downmix"}, silent}}
        return {summary, silent, clip: {samples, level}}
    }

    export const match = (takes: ReadonlyArray<Optional<ComparisonAudio>>) => {
        const clips = takes.flatMap(take => isDefined(take?.clip) ? [take.clip] : [])
        const target = Math.min(...clips.map(({level}) =>
            level.integratedLufs - Math.max(0, level.truePeakDbtp + 1)))
        const urls: Array<string> = []
        const metadata = takes.map((take): JsonObject => {
            if (!isDefined(take?.clip)) {return {}}
            const {samples, level} = take.clip
            const gain = target - level.integratedLufs
            const factor = 10 ** (gain / 20)
            const audio = urls.push(AudioClip.wavDataUrl(samples.map(sample => sample * factor), AudioClip.SampleRate)) - 1
            return {audio, audioGainDb: MeasureMath.round(gain, 2)}
        })
        return {urls, metadata}
    }
}
