import {int, Option} from "@opendaw/lib-std"
import {ppqn, PPQN} from "@opendaw/lib-dsp"
import {AudioUnitBoxAdapter, Euclid, Grooves} from "@opendaw/studio-adapters"
import {EuclidDeviceBox} from "@opendaw/studio-boxes"
import {Project} from "@opendaw/studio-core"
import {EuclidRhythm} from "@/ui/devices/midi-effects/Euclid/EuclidRhythm"

type Hit = { readonly position: ppqn, readonly duration: ppqn, readonly pitch: int, readonly velocity: number }

export type EuclidGenerated = { readonly notes: ReadonlyArray<Hit>, readonly remarks: ReadonlyArray<string> }

// The notes Euclid devices add to a unit, placed as device-euclid's collect places them.
export namespace EuclidHits {
    const Mask = (1n << 64n) - 1n

    // device-euclid unit_hash: the stable 0..1 value per lane note and grid step that decides a chance
    export const unitHash = (note: int, step: int): number => {
        let value = ((BigInt.asUintN(64, BigInt(step)) * 0x9E3779B97F4A7C15n) & Mask) ^ ((BigInt(note) * 0xC2B2AE3D27D4EB4Fn) & Mask)
        value ^= value >> 33n
        value = (value * 0xFF51AFD7ED558CCDn) & Mask
        value ^= value >> 33n
        return Number(value >> 40n) / (1 << 24)
    }

    export const devicesOf = (unit: AudioUnitBoxAdapter): ReadonlyArray<EuclidDeviceBox> => unit.midiEffects.mapOr(effects =>
        effects.adapters().filter(effect => effect.enabledField.getValue()).map(effect => effect.box)
            .filter((box): box is EuclidDeviceBox => box instanceof EuclidDeviceBox), [])

    const distanceToNext = (steps: ReadonlyArray<EuclidRhythm.Step>, index: int, left: number, step: number): number => {
        for (let ahead = 1; ahead <= steps.length; ahead++) {
            if (ahead * step >= left) {return left}
            if (steps[(index + ahead) % steps.length].hit) {return ahead * step}
        }
        return Math.min(steps.length * step, left)
    }

    const generate = (project: Project, device: EuclidDeviceBox, pattern: int, from: ppqn, to: ppqn): ReadonlyArray<Hit> => {
        const factor = Euclid.GlobalFactors[device.rate.getValue()] ?? 1
        const period = device.length.getValue() > 0 ? device.length.getValue() * PPQN.SemiQuaver / factor : Infinity
        const warp = device.patterns.fields()[pattern].groove.targetVertex.match({
            none: () => (position: ppqn): ppqn => position,
            some: ({box}) => {
                const adapter = Grooves.adapterOf(project, Grooves.asGrooveBox(box))
                return (position: ppqn): ppqn => adapter.warp(position)
            }
        })
        const lanes = Euclid.lanesOf(device)
        const soloed = lanes.some(lane => Euclid.rhythmOf(lane, pattern).solo.getValue())
        const low = Math.max(0, from - PPQN.Bar)
        const high = to + PPQN.Bar
        const hits: Array<Hit> = []
        lanes.forEach(lane => {
            const rhythm = Euclid.rhythmOf(lane, pattern)
            if (rhythm.mute.getValue() || (soloed && !rhythm.solo.getValue())) {return}
            const steps = EuclidRhythm.steps({
                steps: rhythm.steps.getValue(), pulses: rhythm.pulses.getValue(), rotate: rhythm.rotate.getValue(),
                accents: rhythm.accents.getValue(), accentRotate: rhythm.accentRotate.getValue(),
                bursts: rhythm.bursts.getValue(), burstRotate: rhythm.burstRotate.getValue()
            })
            const step = (Euclid.ValueQuarters[rhythm.rate.getValue()] ?? 0.25) * PPQN.Quarter / factor
            const pitch = lane.note.getValue(), chance = lane.chance.getValue(), gate = lane.gate.getValue()
            const repeats = Math.min(Euclid.MaxRepeats, Math.max(Euclid.MinRepeats, rhythm.repeats.getValue()))
            const fade = rhythm.fade.getValue()
            let periodStart = Number.isFinite(period) ? Math.max(0, Math.floor((low - step) / period) * period) : 0
            while (periodStart < high) {
                const periodEnd = periodStart + period
                for (let index = Math.max(0, Math.ceil((low - step - periodStart) / step)); ; index++) {
                    const start = periodStart + index * step
                    if (start >= high || start >= periodEnd) {break}
                    const {hit, accent, burst} = steps[index % steps.length]
                    if (!hit || (chance < 1.0 && unitHash(pitch, Math.round(start / step)) >= chance)) {continue}
                    const triggers = burst ? repeats : 1
                    const spacing = step / triggers
                    const base = accent ? 1.0 : lane.velocity.getValue()
                    for (let trigger = 0; trigger < triggers; trigger++) {
                        const at = start + trigger * spacing
                        if (at >= periodEnd) {continue}
                        const along = fade < 0.0 ? triggers - 1 - trigger : trigger
                        const velocity = base * (triggers < 2 ? 1.0 : 1.0 - Math.abs(fade) * along / (triggers - 1))
                        if (velocity <= 0.0) {continue}
                        const length = Math.min(gate === 1 && trigger === triggers - 1
                            ? distanceToNext(steps, index, periodEnd - start, step) - trigger * spacing : spacing, periodEnd - at)
                        const on = warp(at)
                        hits.push({position: on, duration: Math.max(1, warp(at + length) - on), pitch, velocity})
                    }
                }
                if (!Number.isFinite(period)) {break}
                periodStart = periodEnd
            }
        })
        const sorted = hits.sort((left, right) => left.position - right.position || left.pitch - right.pitch
            || right.velocity - left.velocity)
        return sorted.filter((hit, index) => hit.position >= from && hit.position < to && (index === 0
            || sorted[index - 1].position !== hit.position || sorted[index - 1].pitch !== hit.pitch))
    }

    // the hits of the unit's Euclid devices in [from, to), each in its current pattern
    export const of = (project: Project, unit: AudioUnitBoxAdapter, from: ppqn, to: ppqn): Option<EuclidGenerated> => {
        const devices = devicesOf(unit)
        if (devices.length === 0) {return Option.None}
        const effects = unit.midiEffects.mapOr(collection => collection.adapters(), [])
        const last = effects.findIndex(effect => effect.box === devices[devices.length - 1])
        const later = effects.slice(last + 1).filter(effect => effect.enabledField.getValue())
        const remarks: Array<string> = []
        const notes = devices.flatMap(device => {
            const pattern = device.pattern.getValue()
            const name = device.label.getValue()
            const automated = device.pattern.pointerHub.nonEmpty() ? ", pattern automation not followed" : ""
            if (pattern < 0) {
                remarks.push(`${name}: pattern off, no hits${automated}`)
                return []
            }
            const hits = generate(project, device, pattern, from, to)
            const groove = device.patterns.fields()[pattern].groove.targetVertex.nonEmpty() ? ", groove applied" : ""
            remarks.push(`${name}: ${hits.length} generated hits of pattern ${pattern + 1} included (chance as the engine plays it${groove}${automated})`)
            return hits
        })
        if (later.length > 0) {
            remarks.push(`MIDI effects after Euclid are not applied to its hits: ${later.map(effect => effect.labelField.getValue()).join(", ")}`)
        }
        return Option.wrap({notes, remarks})
    }
}
