import {isDefined} from "@opendaw/lib-std"
import {AgentJson, JsonObject, JsonValue} from "@/agent/AgentTool"
import {AgentRender} from "@/agent/listen/AgentRender"
import {MeasureMath} from "./descriptors/dsp/MeasureMath"
import {StereoBands} from "./descriptors/dsp/StereoBands"

export namespace MixSummary {
    export const stereo = (channels: AgentRender["mix"]): JsonObject => {
        if (channels.length < 2) {return {mono: true}}
        const [left, right] = channels
        const power: StereoBands.Power = {ll: 0, rr: 0, lr: 0}
        const frames = Math.min(left.length, right.length)
        for (let index = 0; index < frames; index++) {
            power.ll += left[index] * left[index]
            power.rr += right[index] * right[index]
            power.lr += left[index] * right[index]
        }
        if (StereoBands.total(power) === 0) {return {silent: true}}
        return {
            rightMinusLeftDb: MeasureMath.round(StereoBands.balanceDb(power), 1),
            correlation: MeasureMath.round(StereoBands.correlation(power), 2),
            sideToMidDb: MeasureMath.round(StereoBands.sideDb(power), 1)
        }
    }

    export const of = (render: AgentRender, analysis: JsonObject): JsonObject => {
        const {mix, masking, relations, reference} = analysis
        const audible = render.stems.filter(stem => !stem.silent)
        const measured = Array.isArray(masking) && audible.some((first, index) =>
            audible.some((second, other) => other > index && !AgentRender.related(first, second)))
        const overlaps: ReadonlyArray<JsonValue> = measured ? masking.slice(0, 3) : []
        const strongest = overlaps.at(0)
        const checkedPairs = Array.isArray(relations) ? relations.filter(pair =>
            AgentJson.isJsonObject(pair) && !isDefined(pair.error)).length : 0
        const reduction = render.dynamics?.flatMap(({unit, device, grMaxDb}) =>
            isDefined(grMaxDb) ? [{unit, device, grMaxDb}] : []).sort((left, right) => left.grMaxDb - right.grMaxDb).at(0)
        const barLevels: ReadonlyArray<JsonValue> = AgentJson.isJsonObject(mix) && Array.isArray(mix.lufsPerBar)
            ? mix.lufsPerBar : []
        const loudest = barLevels.flatMap((level, index) => typeof level === "number"
            ? [{bar: render.bars.from + index, level}] : []).sort((left, right) => right.level - left.level).at(0)
        const passage = isDefined(loudest) ? `bar ${loudest.bar} (highest bar LUFS)` : "a bar where two sources play together"
        const followUp: JsonObject = !measured
            ? {followUp: `Try ${passage} with two audible source labels in stems and as a relate pair for masking and timing.`}
            : AgentJson.isJsonObject(strongest) && checkedPairs === 0
                ? {followUp: {bars: render.bars, relate: [strongest.pair], fields: ["relations"]}} : {}
        const levels = AgentJson.isJsonObject(mix)
            ? MeasureMath.compact({lufs: mix.lufs, truePeakDbtp: mix.truePeakDbtp, crestDb: mix.crestDb}) : {}
        return {
            ...levels,
            stereo: stereo(render.mix),
            ...(isDefined(reduction) ? {deepestReduction: reduction} : {}),
            renderedStems: render.stems.length,
            ...(measured ? {strongestSpectralOverlaps: overlaps}
                : {masking: "Unavailable without two audible stems that do not feed each other."}),
            ...(overlaps.length > 0 ? {note: "Spectral overlap alone cannot establish audible masking."} : {}),
            checkedPairs, referenceCompared: AgentJson.isJsonObject(reference),
            ...followUp
        }
    }
}
