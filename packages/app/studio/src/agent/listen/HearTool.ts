import {Attempt, Attempts, isDefined, Optional, Provider, tryCatch} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {WavFile} from "@opendaw/lib-dsp"
import type {AgentTool, JsonObject} from "@opendaw/studio-codex"
import {AgentToolResult, CodexJson} from "@opendaw/studio-codex"
import type {Project} from "@opendaw/studio-core"
import {AgentRender, AgentRenderRequest, AgentRenderStem} from "./AgentRender"
import {AgentRenderer} from "./AgentRenderer"
import {BarRange, RenderSpan} from "./RenderTimeline"

export type HearToolDeps = {
    readonly project: Provider<Project>
    readonly render?: (project: Project, request: AgentRenderRequest) => Promise<AgentRender>
    readonly resolveSpan?: (project: Project, bars: Optional<BarRange>) => RenderSpan
}

export type HearRequest = {
    readonly bars: Optional<BarRange>
    readonly stems: ReadonlyArray<string>
}

export namespace HearTool {
    export const Name = "hear"
    export const MaxSeconds = 60
    export const BitDepth = 16
    const ChunkBytes = 0x8000

    export const description = "Hear the project: renders bars of the mix, or of chosen units alone, and attaches the audio (WAV). "
        + "Use it to judge what numbers miss: timbre, groove, phrasing, coherence, perceived balance, harshness, transitions. "
        + "Hear what is there before substantial edits and the result before you call it done; use listen to measure "
        + "(loudness, peaks, spectrum, low end, stereo, masking), images to locate a problem. Hear short excerpts (4-8 bars) "
        + `while iterating, at most ${MaxSeconds} s per call; every result reports the conversation's remaining audio budget. `
        + "Say what you heard apart from what you measured or read. From a code cell the result is one string: the JSON, "
        + "then one data:audio URL per line. Call audio(line) for each line that starts with \"data:audio\" and text(line) "
        + "for the rest; never pass the whole result to text(), otherwise you hear nothing."

    export const inputSchema: JsonObject = {
        type: "object",
        additionalProperties: false,
        properties: {
            bars: {
                type: "object",
                additionalProperties: false,
                description: "1-based inclusive bar range; omit for the whole arrangement.",
                properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                required: ["from", "to"]
            },
            stems: {
                type: "array",
                items: {type: "string"},
                description: "Unit labels (as inspect_project lists them) to hear together without the rest: each with its "
                    + "effects and sends, summed without the master's devices. Omit for the full mix."
            }
        }
    }

    export const parseArguments = (args: JsonObject): Attempt<HearRequest, string> => {
        const {bars, stems} = args
        if (isDefined(bars) && !(CodexJson.isJsonObject(bars) && Number.isInteger(bars.from) && Number.isInteger(bars.to))) {
            return Attempts.err("'bars' needs integer 'from' and 'to'")
        }
        if (isDefined(stems) && !(Array.isArray(stems) && stems.every(label => typeof label === "string"))) {
            return Attempts.err("'stems' is a list of unit labels")
        }
        const range = CodexJson.isJsonObject(bars) && typeof bars.from === "number" && typeof bars.to === "number"
            ? {from: bars.from, to: bars.to} : undefined
        if (isDefined(range) && range.to < range.from) {return Attempts.err("'bars.to' is before 'bars.from'")}
        const labels = Array.isArray(stems) ? stems.flatMap(label => typeof label === "string" && label.trim().length > 0 ? [label.trim()] : []) : []
        return Attempts.ok({bars: range, stems: labels.filter((label, index) => labels.indexOf(label) === index)})
    }

    export const base64 = (bytes: Uint8Array): string => {
        const chunks: Array<string> = []
        for (let offset = 0; offset < bytes.length; offset += ChunkBytes) {
            chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + ChunkBytes)))
        }
        return btoa(chunks.join(""))
    }

    export const sum = (stems: ReadonlyArray<AgentRenderStem>, frames: number): ReadonlyArray<Float32Array> => {
        const channels = Math.max(1, ...stems.map(stem => stem.channels.length))
        const summed = Array.from({length: channels}, () => new Float32Array(frames))
        stems.forEach(stem => stem.channels.forEach((channel, index) => {
            const target = summed[index]
            for (let frame = 0; frame < frames; frame++) {target[frame] += channel[frame] ?? 0}
        }))
        return summed
    }

    // a requested unit that feeds another requested one is heard twice in the sum
    export const doubled = (stems: ReadonlyArray<AgentRenderStem>): ReadonlyArray<string> => {
        const labels = stems.map(stem => stem.label.toLowerCase())
        return stems.flatMap(stem => stem.feeds.some(target => labels.includes(target.toLowerCase()))
            ? [`'${stem.label}' also reaches ${stem.feeds.filter(target => labels.includes(target.toLowerCase())).join(", ")}, so it is heard twice`]
            : [])
    }

    export const wavDataUrl = (channels: ReadonlyArray<Float32Array>, sampleRate: number): string => {
        const wav = WavFile.encodeInts16({
            sampleRate,
            length: channels[0]?.length ?? 0,
            numberOfChannels: channels.length,
            getChannelData: (channel: number) => channels[channel]
        })
        return `data:audio/wav;base64,${base64(new Uint8Array(wav))}`
    }

    export const run = async (deps: HearToolDeps, {bars, stems}: HearRequest): Promise<AgentToolResult> => {
        const render = deps.render ?? ((source: Project, request: AgentRenderRequest) => AgentRenderer.render(source, request))
        const resolveSpan = deps.resolveSpan ?? ((source: Project, range: Optional<BarRange>) =>
            AgentRenderer.resolveSpan(source, {bars: range}, AgentRenderer.DefaultSampleRate))
        const source = deps.project()
        const planned = tryCatch(() => resolveSpan(source, bars))
        if (planned.status === "failure") {return AgentToolResult.failure(CodexJson.errorMessage(planned.error))}
        const seconds = planned.value.musicalFrames / AgentRenderer.DefaultSampleRate
        if (seconds > MaxSeconds) {
            return AgentToolResult.failure(`Bars ${planned.value.bars.from}-${planned.value.bars.to} last ${Math.round(seconds)} s, `
                + `more than ${MaxSeconds} s; hear fewer bars (4-8 bars of the part in question).`)
        }
        const rendered = await Promises.tryCatch(render(source, {bars: planned.value.bars, stems: stems.length > 0 ? stems : "none"}))
        if (rendered.status === "rejected") {return AgentToolResult.failure(`Render failed: ${CodexJson.errorMessage(rendered.error)}`)}
        const result = rendered.value
        const frames = AgentRender.frameCount(result)
        const channels = stems.length > 0 ? sum(result.stems, frames) : result.mix
        const silent = stems.length > 0 ? result.stems.filter(stem => stem.silent).map(stem => stem.label) : []
        const notes = [...result.warnings, ...doubled(result.stems), ...silent.map(label => `'${label}' is silent here`)]
        const payload: JsonObject = {
            heard: stems.length > 0 ? result.stems.map(stem => stem.label) : "mix",
            bars: {from: result.bars.from, to: result.bars.to},
            seconds: Math.round(frames / result.sampleRate * 100) / 100,
            tailSeconds: Math.round(result.tailSeconds * 100) / 100,
            bpm: result.bpm,
            format: {container: "wav", sampleRate: result.sampleRate, channels: channels.length, bitDepth: BitDepth},
            ...(notes.length > 0 ? {notes} : {})
        }
        return AgentToolResult.withAudio(AgentToolResult.json(payload), [wavDataUrl(channels, result.sampleRate)])
    }
}

export const createHearTool = (deps: HearToolDeps): AgentTool => ({
    name: HearTool.Name,
    description: HearTool.description,
    inputSchema: HearTool.inputSchema,
    requires: ["audio"],
    execute: (args: JsonObject): Promise<AgentToolResult> => HearTool.parseArguments(args).match({
        err: (message: string) => Promise.resolve(AgentToolResult.failure(message)),
        ok: (request: HearRequest) => HearTool.run(deps, request)
    })
})
