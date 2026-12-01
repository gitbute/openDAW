import {int, isDefined, Optional} from "@opendaw/lib-std"
import {AudioMetrics, FFT} from "@opendaw/lib-dsp"
import type {JsonObject, JsonValue} from "@opendaw/studio-codex"
import {CodexJson} from "@opendaw/studio-codex"

export type DensityStem = { readonly label: string, readonly channels: AudioMetrics.Channels, readonly onsets: ReadonlyArray<number> }

export type DensityInput = {
    readonly sampleRate: number
    readonly mix: AudioMetrics.Channels
    readonly stems: ReadonlyArray<DensityStem>
    readonly barStartFrames: ReadonlyArray<int>
    readonly musicalEnd: int
    readonly firstBar: int
    readonly stepSeconds: number
}

export type StemKind = "perc" | "pad" | "melodic" | "pitched"

export type StemProfile = { readonly label: string, readonly kind: StemKind, readonly pitch: Optional<number>, readonly onsetsPerBar: number }

export type DensityGrid = { readonly grid: string, readonly stems: ReadonlyArray<string> }

export type DensitySpan = {
    readonly from: int
    readonly to: int
    readonly beats: int
    readonly active: ReadonlyArray<string>
    readonly elements: ReadonlyArray<string>
    readonly foreground: ReadonlyArray<string>
    readonly bands: ReadonlyArray<ReadonlyArray<string>>
    readonly onsets: int
    readonly grids: ReadonlyArray<DensityGrid>
}

export type DensityPair = { readonly first: string, readonly second: string, readonly from: int, readonly to: int, readonly levelDb: number }

export type TurnTaking = { readonly parts: readonly [string, string], readonly correlation: number, readonly overlap: number, readonly leadRests: number }

export type DensityReading = {
    readonly stems: ReadonlyArray<StemProfile>
    readonly firstBar: int
    readonly barActive: ReadonlyArray<ReadonlyArray<string>>
    readonly spans: ReadonlyArray<DensitySpan>
    readonly collisions: ReadonlyArray<DensityPair>
    readonly doublings: ReadonlyArray<DensityPair>
    readonly turnTaking: Optional<TurnTaking>
}

type DensityBand = { readonly key: string, readonly lowHz: number, readonly highHz: number, readonly text: string }

type Powers = { readonly bands: Float64Array, readonly full: Float64Array, readonly focus: Float64Array, readonly frames: int }

type Range = readonly [int, int]

type Bar = {
    readonly start: int, readonly end: int, readonly beats: ReadonlyArray<Range>, readonly active: ReadonlyArray<int>
    readonly slots: ReadonlyArray<ReadonlySet<int>>, readonly elementOf: ReadonlyMap<int, string>, readonly elements: ReadonlyArray<string>
}

const round = (value: number, digits: int = 1): number => {
    const scale = 10 ** digits
    return Math.round(value * scale) / scale
}

const ratioOf = (db: number): number => 10 ** (db / 10)

const dbOf = (power: number): number => 10 * Math.log10(Math.max(power, 1e-20))

const median = (values: ReadonlyArray<number>): Optional<number> => {
    const sorted = [...values].sort((left, right) => left - right)
    return sorted[Math.floor(sorted.length / 2)]
}

const unique = <T>(values: ReadonlyArray<T>): ReadonlyArray<T> => values.filter((value, index, array) => array.indexOf(value) === index)

const NoteNames = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]

const noteName = (midi: number): string => `${NoteNames[((Math.round(midi) % 12) + 12) % 12]}${Math.floor(Math.round(midi) / 12) - 1}`

const plural = (count: int, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`

const SilentPower = 1e-12

// heuristics, all relative: thresholds are named so the tool description can quote them
export namespace MixDensity {
    export const Bands: ReadonlyArray<DensityBand> = [
        {key: "sub", lowHz: 20, highHz: 60, text: "20-60 Hz"},
        {key: "low", lowHz: 60, highHz: 250, text: "60-250 Hz"},
        {key: "lowMid", lowHz: 250, highHz: 500, text: "250-500 Hz"},
        {key: "mid", lowHz: 500, highHz: 1000, text: "0.5-1 kHz"},
        {key: "upperMid", lowHz: 1000, highHz: 2000, text: "1-2 kHz"},
        {key: "presence", lowHz: 2000, highHz: 4000, text: "2-4 kHz"},
        {key: "brilliance", lowHz: 4000, highHz: 8000, text: "4-8 kHz"},
        {key: "air", lowHz: 8000, highHz: 20000, text: "8-20 kHz"}]
    export const FlagBands: ReadonlyArray<string> = ["upperMid", "presence", "brilliance"]
    export const FocusHz: Range = [1000, 6000]
    export const ActiveBelowMixDb = 30
    export const BandWithinDb = 10
    export const BandFloorDb = 40
    export const ForegroundWithinDb = 6
    export const ForegroundMinPitch = 48
    export const CrowdedStems = 3
    export const ManyElements = 6
    export const UnchangedBars = 8
    export const MaxRows = 16
    export const SameRhythm = 0.7
    export const FuseSemitones = 24
    export const CollisionSync = 0.5
    export const DoublingWithinDb = 6
    export const BusyOnsetsPerBar = 4
    export const PadOnsetsPerBar = 2
    export const KitClusters = 3
    export const TransientDbPer100ms = 8
    export const TonalProminenceDb = 20
    export const MelodicPitches = 3
    export const MelodicChangeShare = 0.25
    export const TalkOverOverlap = 0.5
    export const RestBelowPeakDb = 15
    export const GridToleranceSeconds = 0.035
    export const GridShare = 0.75
    export const MinGridOnsets = 2
    export const FftSize = 2048
    export const PitchFftSize = 4096
    export const MaxProfileOnsets = 96
    export const Grids: ReadonlyArray<readonly [string, number]> = [["1/4", 4], ["1/8", 2], ["1/8T", 4 / 3], ["1/16", 1], ["1/16T", 2 / 3]]
    export const OffGrid = "off-grid"
    export const Legend = "'density' (heuristic, from the leaf stems; buses and aux returns left out): 'line' sums the range, 'rows' per"
        + ` bar or span (2/4 bars past ${MaxRows} bars), 'parts' classifies each stem (perc, pad, pitched, melodic + median pitch).`
        + ` Stems are active within ${ActiveBelowMixDb} dB of the mix; stems within two octaves sharing a ${round(SameRhythm * 100, 0)}% equal 16th-grid rhythm form one element,`
        + ` all percussion counts as one element (two past ${KitClusters} rhythms). Foreground: melodic elements from C3 up within ${ForegroundWithinDb} dB`
        + ` of the loudest in ${FocusHz[0] / 1000}-${FocusHz[1] / 1000} kHz per beat. Bands name the non-percussive stems within ${BandWithinDb} dB`
        + ` of the loudest in the band per beat. Collisions: busy pitched pairs within an octave whose rhythms differ (synchrony < ${CollisionSync});`
        + ` doublings: same rhythm, redundant within ${DoublingWithinDb} dB. turnTaking: the top two foreground parts, correlation of their beat envelopes, overlap (share of their beats both sound;`
        + ` above ${TalkOverOverlap} = talking over each other) and how often the lead rests. Flags: ${ManyElements}+ elements, 2+ foreground parts talking over each`
        + ` other, ${CrowdedStems}+ stems in 1-8 kHz bands, collisions, ${UnchangedBars}+ bars without entries or exits.`

    const hopOf = (): int => FftSize >> 1

    const midOf = (channels: AudioMetrics.Channels, frames: int): Float32Array => {
        const mid = new Float32Array(frames)
        channels.forEach(channel => {
            const length = Math.min(frames, channel.length)
            for (let index = 0; index < length; index++) {mid[index] += channel[index] / channels.length}
        })
        return mid
    }

    const hann = (size: int): Float32Array => {
        const window = new Float32Array(size)
        for (let index = 0; index < size; index++) {window[index] = 0.5 - 0.5 * Math.cos(2.0 * Math.PI * index / size)}
        return window
    }

    // two real signals share one complex FFT (real and imaginary input)
    const powersOf = (signals: ReadonlyArray<Float32Array>, sampleRate: number, frames: int): ReadonlyArray<Powers> => {
        const half = FftSize >> 1, hop = hopOf(), binHz = sampleRate / FftSize, mask = FftSize - 1
        const windows = frames >= FftSize ? Math.floor((frames - FftSize) / hop) + 1 : 1
        const window = hann(FftSize)
        const bandOfBin = new Int8Array(half + 1).fill(-1)
        const focusBin = new Uint8Array(half + 1)
        for (let bin = 1; bin <= half; bin++) {
            bandOfBin[bin] = Bands.findIndex(({lowHz, highHz}) => bin * binHz >= lowHz && bin * binHz < highHz)
            focusBin[bin] = bin * binHz >= FocusHz[0] && bin * binHz < FocusHz[1] ? 1 : 0
        }
        const fft = new FFT(FftSize)
        const real = new Float32Array(FftSize), imag = new Float32Array(FftSize)
        const result: Array<Powers> = signals.map(() => ({
            bands: new Float64Array(windows * Bands.length), full: new Float64Array(windows), focus: new Float64Array(windows), frames: windows
        }))
        const add = (out: Powers, frame: int, bin: int, power: number): void => {
            out.full[frame] += power
            if (bandOfBin[bin] >= 0) {out.bands[frame * Bands.length + bandOfBin[bin]] += power}
            if (focusBin[bin] === 1) {out.focus[frame] += power}
        }
        for (let pair = 0; pair < signals.length; pair += 2) {
            const first = signals[pair], second = signals[pair + 1]
            const firstOut = result[pair], secondOut = result[pair + 1]
            for (let frame = 0; frame < windows; frame++) {
                const offset = frame * hop
                for (let index = 0; index < FftSize; index++) {
                    real[index] = (first[offset + index] ?? 0) * window[index]
                    imag[index] = isDefined(second) ? (second[offset + index] ?? 0) * window[index] : 0
                }
                fft.process(real, imag)
                for (let bin = 1; bin <= half; bin++) {
                    const mirror = (FftSize - bin) & mask
                    const re = real[bin], im = imag[bin], mirrorRe = real[mirror], mirrorIm = imag[mirror]
                    const firstRe = (re + mirrorRe) * 0.5, firstIm = (im - mirrorIm) * 0.5
                    add(firstOut, frame, bin, firstRe * firstRe + firstIm * firstIm)
                    if (isDefined(secondOut)) {
                        const secondRe = (im + mirrorIm) * 0.5, secondIm = (mirrorRe - re) * 0.5
                        add(secondOut, frame, bin, secondRe * secondRe + secondIm * secondIm)
                    }
                }
            }
        }
        return result
    }

    // windows whose centre lies in [start, end), at least the nearest one
    const windowRange = (start: int, end: int, windows: int): Range => {
        const hop = hopOf(), centre = FftSize >> 1
        const first = Math.max(0, Math.ceil((start - centre) / hop))
        const last = Math.min(windows - 1, Math.ceil((end - centre) / hop) - 1)
        if (last >= first) {return [first, last]}
        const nearest = Math.min(windows - 1, Math.max(0, Math.round(((start + end) / 2 - centre) / hop)))
        return [nearest, nearest]
    }

    const mean = (values: Float64Array, [first, last]: Range, stride: int = 1, offset: int = 0): number => {
        let sum = 0.0
        for (let frame = first; frame <= last; frame++) {sum += values[frame * stride + offset]}
        return sum / (last - first + 1)
    }

    type Tone = { readonly tonal: boolean, readonly midi: number }

    // the strongest peak (60 Hz-5 kHz) of an 85 ms spectrum and whether it stands out of its octave neighbourhood
    const toneAt = (mid: Float32Array, frame: int, sampleRate: number, fft: FFT, window: Float32Array): Optional<Tone> => {
        const real = new Float32Array(PitchFftSize), imag = new Float32Array(PitchFftSize)
        for (let index = 0; index < PitchFftSize; index++) {real[index] = (mid[frame + index] ?? 0) * window[index]}
        fft.process(real, imag)
        const binHz = sampleRate / PitchFftSize
        const power = (bin: int): number => real[bin] * real[bin] + imag[bin] * imag[bin]
        let peak = -1, peakPower = 0.0
        for (let bin = Math.ceil(60 / binHz); bin <= Math.min(PitchFftSize / 2 - 2, Math.floor(5000 / binHz)); bin++) {
            const value = power(bin)
            if (value > peakPower) {
                peak = bin
                peakPower = value
            }
        }
        if (peak < 1 || peakPower <= SilentPower) {return undefined}
        const neighbours: Array<number> = []
        for (let bin = Math.max(1, Math.floor(peak / 2)); bin <= Math.min(PitchFftSize / 2, peak * 2); bin++) {neighbours.push(power(bin))}
        const tonal = dbOf(peakPower) - dbOf(median(neighbours) ?? 0) >= TonalProminenceDb
        const [left, centre, right] = [dbOf(power(peak - 1)), dbOf(peakPower), dbOf(power(peak + 1))]
        const denominator = left - 2 * centre + right
        const shift = denominator === 0 ? 0 : Math.max(-0.5, Math.min(0.5, 0.5 * (left - right) / denominator))
        return {tonal, midi: 69 + 12 * Math.log2((peak + shift) * binHz / 440)}
    }

    const evenly = <T>(values: ReadonlyArray<T>, count: int): ReadonlyArray<T> => values.length <= count ? values
        : Array.from({length: count}, (_entry, index) => values[Math.floor(index * values.length / count)])

    const profileOf = (label: string, mid: Float32Array, {full}: Powers, onsets: ReadonlyArray<number>, activeBars: ReadonlyArray<{ readonly start: int, readonly end: int }>,
                       sampleRate: number, pitchFft: FFT, pitchWindow: Float32Array): StemProfile => {
        const hop = hopOf(), centre = FftSize >> 1
        const frameAt = (seconds: number): int => Math.min(full.length - 1, Math.max(0, Math.round((seconds * sampleRate - centre) / hop)))
        const rates = evenly(onsets.map((time, index) => [time, onsets[index + 1] ?? Infinity] as const), MaxProfileOnsets)
            .flatMap(([time, next]) => {
                const later = Math.min(time + 0.15, next - 0.03)
                if (later - time < 0.05) {return []}
                const start = frameAt(time)
                const peak = Math.max(full[start], full[Math.min(full.length - 1, start + 1)], full[Math.min(full.length - 1, start + 2)])
                return [(dbOf(peak) - dbOf(full[frameAt(later)])) / (later - time) * 0.1]
            })
        const transient = (median(rates) ?? 0) >= TransientDbPer100ms
        const probes = onsets.length >= 4 ? evenly(onsets, MaxProfileOnsets).map(time => time + 0.02)
            : activeBars.slice(0, 16).map(({start, end}) => (start + end) / 2 / sampleRate)
        const tones = probes.flatMap(time => toneAt(mid, Math.round(time * sampleRate), sampleRate, pitchFft, pitchWindow) ?? [])
        const tonal = tones.filter(tone => tone.tonal).map(({midi}) => Math.round(midi))
        const pitched = tonal.length >= 2 && tonal.length >= 0.5 * tones.length
        const changes = tonal.filter((midi, index) => index > 0 && midi !== tonal[index - 1]).length
        const melodic = pitched && unique(tonal).length >= MelodicPitches && changes >= MelodicChangeShare * (tonal.length - 1)
        const onsetsPerBar = activeBars.length > 0 ? onsets.length / activeBars.length : 0
        const kind: StemKind = !pitched || (transient && !melodic) ? "perc"
            : onsetsPerBar < PadOnsetsPerBar ? "pad" : melodic ? "melodic" : "pitched"
        return {label, kind, pitch: pitched ? median(tonal) : undefined, onsetsPerBar: round(onsetsPerBar)}
    }

    const gridOf = (offsets: ReadonlyArray<number>, stepSeconds: number): string => {
        for (const [grid, steps] of Grids) {
            const spacing = steps * stepSeconds
            const tolerance = Math.min(GridToleranceSeconds, 0.25 * spacing)
            const onGrid = offsets.filter(offset => Math.abs(offset - Math.round(offset / spacing) * spacing) <= tolerance).length
            if (onGrid >= GridShare * offsets.length) {return grid}
        }
        return OffGrid
    }

    const jaccard = (first: ReadonlySet<int>, second: ReadonlySet<int>): number => {
        const shared = [...first].filter(slot => second.has(slot)).length
        const union = first.size + second.size - shared
        return union > 0 ? shared / union : 0
    }

    // single linkage over the 16th-grid rhythm; stems with fewer than two onsets stay alone
    const clusters = (members: ReadonlyArray<int>, slots: ReadonlyArray<ReadonlySet<int>>, near: (first: int, second: int) => boolean): ReadonlyArray<ReadonlyArray<int>> => {
        const groups: Array<Array<int>> = []
        members.forEach(stem => {
            const joined = groups.filter(group => slots[stem].size >= MinGridOnsets && group.some(other =>
                slots[other].size >= MinGridOnsets && near(stem, other) && jaccard(slots[stem], slots[other]) >= SameRhythm))
            const merged = [...joined.flat(), stem]
            joined.forEach(group => groups.splice(groups.indexOf(group), 1))
            groups.push(merged)
        })
        return groups
    }

    export const spanBarsOf = (bars: int): int => {
        let span = 1
        while (Math.ceil(bars / span) > MaxRows) {span *= 2}
        return span
    }

    export const PercussionElement = "percussion"

    /** Density over spans of `spanBars` bars (activity, elements and changes always per bar). */
    export const measure = ({sampleRate, mix, stems, barStartFrames, musicalEnd, firstBar, stepSeconds}: DensityInput,
                            spanBars: int = 1): DensityReading => {
        const frames = Math.max(1, musicalEnd)
        const mids = stems.map(({channels}) => midOf(channels, frames))
        const [mixPowers, ...stemPowers] = powersOf([midOf(mix, frames), ...mids], sampleRate, frames)
        const windows = mixPowers.frames
        const beatFrames = 4 * stepSeconds * sampleRate, stepFrames = stepSeconds * sampleRate
        const labels = stems.map(({label}) => label)
        const timed = barStartFrames.map((start, index) => ({start, end: Math.min(barStartFrames[index + 1] ?? musicalEnd, musicalEnd)}))
            .filter(({start, end}) => end > start)
        const activeOf = timed.map(({start, end}) => {
            const range = windowRange(start, end, windows)
            const mixPower = mean(mixPowers.full, range)
            return stemPowers.flatMap((power, stem) => {
                const stemPower = mean(power.full, range)
                return stemPower > SilentPower && stemPower >= mixPower * ratioOf(-ActiveBelowMixDb) ? [stem] : []
            })
        })
        const pitchFft = new FFT(PitchFftSize), pitchWindow = hann(PitchFftSize)
        const profiles = stems.map(({label, onsets}, stem) => {
            const inside = onsets.filter(time => time * sampleRate < musicalEnd)
            const activeBars = timed.filter((_bar, index) => activeOf[index].includes(stem))
            return profileOf(label, mids[stem], stemPowers[stem], inside, activeBars, sampleRate, pitchFft, pitchWindow)
        })
        const bars: ReadonlyArray<Bar> = timed.map(({start, end}, index) => {
            const count = Math.max(1, Math.round((end - start) / beatFrames))
            const beats = Array.from({length: count}, (_entry, beat) =>
                windowRange(Math.round(start + beat * (end - start) / count), Math.round(start + (beat + 1) * (end - start) / count), windows))
            const slotCount = Math.max(1, Math.round((end - start) / stepFrames))
            const slots = stems.map(({onsets}) => new Set(onsets.filter(time => time * sampleRate >= start && time * sampleRate < end)
                .map(time => Math.min(slotCount - 1, Math.round((time * sampleRate - start) / stepFrames)))))
            const active = activeOf[index]
            const percussion = active.filter(stem => profiles[stem].kind === "perc")
            const voiced = clusters(active.filter(stem => profiles[stem].kind !== "perc"), slots, (first, second) => Math.abs((profiles[first].pitch ?? 0) - (profiles[second].pitch ?? 0)) <= FuseSemitones)
            const elementOf = new Map<int, string>()
            voiced.forEach(group => group.forEach(stem => elementOf.set(stem, group.map(member => labels[member]).join("+"))))
            percussion.forEach(stem => elementOf.set(stem, PercussionElement))
            const percussionElements = percussion.length === 0 ? [] : clusters(percussion, slots, () => true).length > KitClusters
                ? [PercussionElement, `${PercussionElement} 2`] : [PercussionElement]
            return {start, end, beats, active, slots, elementOf, elements: [...voiced.map(group => group.map(member => labels[member]).join("+")), ...percussionElements]}
        })
        const totalBeats = bars.reduce((sum, {beats}) => sum + beats.length, 0)
        const focusPerBeat = stems.map(() => new Float64Array(totalBeats))
        const foregroundHits = new Float64Array(stems.length)
        const spans: Array<DensitySpan> = []
        let beatIndex = 0
        for (let first = 0; first < bars.length; first += spanBars) {
            const group = bars.slice(first, first + spanBars)
            const bandCounts = Bands.map((): Array<int> => [])
            const bandHits = Bands.map(() => new Float64Array(stems.length))
            const foregroundCounts: Array<int> = []
            const elementHits = new Map<string, number>()
            group.forEach(({beats, active, elementOf}) => beats.forEach(range => {
                const floor = mean(mixPowers.full, range) * ratioOf(-BandFloorDb)
                const voiced = active.filter(stem => profiles[stem].kind !== "perc")
                Bands.forEach((_band, band) => {
                    const levels = voiced.map(stem => ({stem, power: mean(stemPowers[stem].bands, range, Bands.length, band)}))
                    const loudest = levels.reduce((max, {power}) => Math.max(max, power), 0.0)
                    const significant = levels.filter(({power}) => power > SilentPower && power >= floor && power >= loudest * ratioOf(-BandWithinDb))
                    significant.forEach(({stem}) => bandHits[band][stem]++)
                    bandCounts[band].push(significant.length)
                })
                active.forEach(stem => focusPerBeat[stem][beatIndex] = mean(stemPowers[stem].focus, range))
                const candidates = active.filter(stem => profiles[stem].kind === "melodic" && (profiles[stem].pitch ?? 0) >= ForegroundMinPitch)
                const loudest = candidates.reduce((max, stem) => Math.max(max, focusPerBeat[stem][beatIndex]), 0.0)
                const leading = candidates.filter(stem => focusPerBeat[stem][beatIndex] > SilentPower && focusPerBeat[stem][beatIndex] >= floor
                    && focusPerBeat[stem][beatIndex] >= loudest * ratioOf(-ForegroundWithinDb))
                leading.forEach(stem => foregroundHits[stem]++)
                const leadingElements = unique(leading.map(stem => elementOf.get(stem) ?? labels[stem]))
                leadingElements.forEach(element => elementHits.set(element, (elementHits.get(element) ?? 0) + 1))
                foregroundCounts.push(leadingElements.length)
                beatIndex++
            }))
            const ranked = (hits: Float64Array, count: int): ReadonlyArray<string> => labels.map((_label, stem) => stem)
                .filter(stem => hits[stem] > 0).sort((left, right) => hits[right] - hits[left]).slice(0, count).map(stem => labels[stem])
            const foregroundCount = median(foregroundCounts) ?? 0
            const foreground = Array.from(elementHits.entries()).sort(([, left], [, right]) => right - left).slice(0, foregroundCount).map(([element]) => element)
            const busiest = group.reduce((best, bar) => bar.elements.length > best.elements.length ? bar : best, group[0])
            const startSeconds = group[0].start / sampleRate, endSeconds = group[group.length - 1].end / sampleRate
            const active = labels.flatMap((label, stem) => group.some(bar => bar.active.includes(stem)) ? [label] : [])
            let onsetCount = 0
            const byGrid = new Map<string, Array<string>>()
            labels.forEach((label, stem) => {
                if (!active.includes(label)) {return}
                const inside = stems[stem].onsets.filter(time => time >= startSeconds && time < endSeconds)
                onsetCount += inside.length
                if (inside.length < MinGridOnsets) {return}
                const offsets = inside.map(time => time - (group.map(({start}) => start / sampleRate).filter(start => start <= time).at(-1) ?? startSeconds))
                const grid = gridOf(offsets, stepSeconds)
                byGrid.set(grid, [...(byGrid.get(grid) ?? []), label])
            })
            spans.push({
                from: firstBar + first, to: firstBar + first + group.length - 1, beats: group.reduce((sum, {beats}) => sum + beats.length, 0),
                active, elements: busiest.elements, foreground,
                bands: Bands.map((_band, band) => ranked(bandHits[band], median(bandCounts[band]) ?? 0)),
                onsets: onsetCount,
                grids: Array.from(byGrid.entries()).map(([grid, members]) => ({grid, stems: members})).sort((left, right) => right.stems.length - left.stems.length)
            })
        }
        const pairs = pairsOf(bars, profiles, focusPerBeat, firstBar)
        return {
            stems: profiles, firstBar, barActive: bars.map(({active}) => active.map(stem => labels[stem])), spans, ...pairs,
            turnTaking: turnTakingOf(profiles, focusPerBeat, foregroundHits, pairs.doublings)
        }
    }

    const beatSlices = (bars: ReadonlyArray<Bar>): ReadonlyArray<Range> => {
        let index = 0
        return bars.map(({beats}) => {
            const range: Range = [index, index + beats.length]
            index += beats.length
            return range
        })
    }

    const pairsOf = (bars: ReadonlyArray<Bar>, profiles: ReadonlyArray<StemProfile>, focusPerBeat: ReadonlyArray<Float64Array>,
                     firstBar: int): { collisions: ReadonlyArray<DensityPair>, doublings: ReadonlyArray<DensityPair> } => {
        const slices = beatSlices(bars)
        const busy = profiles.map((profile, stem) => ({profile, stem}))
            .filter(({profile}) => (profile.kind === "melodic" || profile.kind === "pitched") && isDefined(profile.pitch)
                && profile.onsetsPerBar >= BusyOnsetsPerBar)
        const collisions: Array<DensityPair> = [], doublings: Array<DensityPair> = []
        busy.forEach((first, index) => busy.slice(index + 1).forEach(second => {
            if (Math.abs((first.profile.pitch ?? 0) - (second.profile.pitch ?? 0)) > 12) {return}
            const together = bars.map((bar, barIndex) => ({bar, barIndex}))
                .filter(({bar}) => bar.active.includes(first.stem) && bar.active.includes(second.stem))
            if (together.length === 0) {return}
            let shared = 0, union = 0, firstPower = 0.0, secondPower = 0.0
            together.forEach(({bar, barIndex}) => {
                const firstSlots = bar.slots[first.stem], secondSlots = bar.slots[second.stem]
                const both = [...firstSlots].filter(slot => secondSlots.has(slot)).length
                shared += both
                union += firstSlots.size + secondSlots.size - both
                const [from, to] = slices[barIndex]
                for (let beat = from; beat < to; beat++) {
                    firstPower += focusPerBeat[first.stem][beat]
                    secondPower += focusPerBeat[second.stem][beat]
                }
            })
            if (union === 0) {return}
            const sync = shared / union
            const [louder, quieter] = firstPower >= secondPower ? [first, second] : [second, first]
            const pair: DensityPair = {
                first: louder.profile.label, second: quieter.profile.label, levelDb: round(dbOf(Math.min(firstPower, secondPower)) - dbOf(Math.max(firstPower, secondPower))),
                from: firstBar + together[0].barIndex, to: firstBar + together[together.length - 1].barIndex
            }
            if (sync < CollisionSync) {collisions.push(pair)}
            if (sync >= SameRhythm && pair.levelDb >= -DoublingWithinDb) {doublings.push(pair)}
        }))
        return {collisions, doublings}
    }

    const turnTakingOf = (profiles: ReadonlyArray<StemProfile>, focusPerBeat: ReadonlyArray<Float64Array>, hits: Float64Array,
                          doublings: ReadonlyArray<DensityPair>): Optional<TurnTaking> => {
        const doubled = (first: string, second: string): boolean =>
            doublings.some(pair => (pair.first === first && pair.second === second) || (pair.first === second && pair.second === first))
        const order = profiles.map((_profile, stem) => stem).filter(stem => hits[stem] > 0).sort((left, right) => hits[right] - hits[left])
        const lead = order[0]
        const other = order.slice(1).find(stem => !doubled(profiles[lead].label, profiles[stem].label))
        if (!isDefined(lead) || !isDefined(other)) {return undefined}
        const envelope = (values: Float64Array): ReadonlyArray<number> => {
            const peak = values.reduce((max, value) => Math.max(max, dbOf(value)), -200)
            return Array.from(values, value => Math.max(dbOf(value), peak - 30))
        }
        const first = envelope(focusPerBeat[lead]), second = envelope(focusPerBeat[other])
        const firstMean = first.reduce((sum, value) => sum + value, 0) / first.length
        const secondMean = second.reduce((sum, value) => sum + value, 0) / second.length
        let covariance = 0.0, firstVariance = 0.0, secondVariance = 0.0
        first.forEach((value, beat) => {
            covariance += (value - firstMean) * (second[beat] - secondMean)
            firstVariance += (value - firstMean) ** 2
            secondVariance += (second[beat] - secondMean) ** 2
        })
        const leadPeak = Math.max(...first), otherPeak = Math.max(...second)
        const sounding = first.map((value, beat) => [value >= leadPeak - RestBelowPeakDb, second[beat] >= otherPeak - RestBelowPeakDb] as const)
        const either = sounding.filter(([leads, answers]) => leads || answers).length
        return {
            parts: [profiles[lead].label, profiles[other].label],
            correlation: firstVariance > 0 && secondVariance > 0 ? round(covariance / Math.sqrt(firstVariance * secondVariance), 2) : 0,
            overlap: either > 0 ? round(sounding.filter(([leads, answers]) => leads && answers).length / either, 2) : 0,
            leadRests: round(sounding.filter(([leads]) => !leads).length / first.length, 2)
        }
    }

    const barText = (from: int, to: int): string => from === to ? `bar ${from}` : `bars ${from}-${to}`

    const changesOf = ({barActive, firstBar}: DensityReading): { changes: int, longest: int, longestFrom: int } => {
        let changes = 0, run = 1, longest = barActive.length > 0 ? 1 : 0, longestFrom = firstBar, runFrom = firstBar
        barActive.forEach((active, index) => {
            if (index === 0) {return}
            const previous = barActive[index - 1]
            const moved = active.filter(label => !previous.includes(label)).length + previous.filter(label => !active.includes(label)).length
            changes += moved
            run = moved === 0 ? run + 1 : 1
            runFrom = moved === 0 ? runFrom : firstBar + index
            if (run > longest) {
                longest = run
                longestFrom = runFrom
            }
        })
        return {changes, longest, longestFrom}
    }

    const talksOver = ({turnTaking}: DensityReading): boolean => !isDefined(turnTaking) || turnTaking.overlap > TalkOverOverlap

    const bandIndex = (key: string): int => Bands.findIndex(band => band.key === key)

    const runs = (spans: ReadonlyArray<DensitySpan>, hit: (span: DensitySpan) => boolean): ReadonlyArray<ReadonlyArray<DensitySpan>> => {
        const result: Array<Array<DensitySpan>> = []
        let open = false
        spans.forEach(span => {
            if (!hit(span)) {
                open = false
                return
            }
            if (open) {result[result.length - 1].push(span)} else {result.push([span])}
            open = true
        })
        return result
    }

    const runBars = (run: ReadonlyArray<DensitySpan>): string => barText(run[0].from, run[run.length - 1].to)

    const pairText = ({first, second}: DensityPair): string => `${second} x ${first}`

    export const flags = (reading: DensityReading): ReadonlyArray<string> => {
        const {spans, collisions, doublings, barActive} = reading
        const elements = runs(spans, span => span.elements.length >= ManyElements).map(run =>
            `${Math.max(...run.map(span => span.elements.length))} elements in ${runBars(run)}`)
        const foreground = runs(spans, span => span.foreground.length >= 3 || (span.foreground.length === 2 && talksOver(reading))).map(run =>
            `${Math.max(...run.map(span => span.foreground.length))} foreground parts at once in ${runBars(run)} (${unique(run.flatMap(span => span.foreground)).join(", ")})`)
        const crowded = FlagBands.flatMap(key => {
            const band = bandIndex(key)
            return runs(spans, span => span.bands[band].length >= CrowdedStems).map(run =>
                `${Bands[band].text}: ${Math.max(...run.map(span => span.bands[band].length))} stems at once in ${runBars(run)} (${unique(run.flatMap(span => span.bands[band])).join(", ")})`)
        })
        const {longest, longestFrom} = changesOf(reading)
        const unchanged = longest >= UnchangedBars && barActive.length >= UnchangedBars
            ? [`no entries or exits for ${longest} bars (${barText(longestFrom, longestFrom + longest - 1)})`] : []
        return [
            ...elements, ...foreground, ...crowded,
            ...collisions.map(pair => `${pairText(pair)} collide: same register, different rhythm (${barText(pair.from, pair.to)})`),
            ...doublings.map(pair => `${pair.second} doubles ${pair.first} at ${pair.levelDb} dB (${barText(pair.from, pair.to)})`),
            ...unchanged
        ]
    }

    export const overall = (reading: DensityReading): JsonObject => {
        const {barActive, spans, collisions} = reading
        const beats = spans.reduce((sum, {beats}) => sum + beats, 0)
        const onsets = spans.reduce((sum, {onsets}) => sum + onsets, 0)
        const spanMean = (value: (span: DensitySpan) => number): number =>
            spans.length > 0 ? round(spans.reduce((sum, span) => sum + value(span) * (span.to - span.from + 1), 0) / barActive.length) : 0
        const {changes, longest} = changesOf(reading)
        return {
            activeMean: barActive.length > 0 ? round(barActive.reduce((sum, active) => sum + active.length, 0) / barActive.length) : 0,
            elementsMean: spanMean(span => span.elements.length),
            foregroundMean: spanMean(span => span.foreground.length),
            onsetsPerBeat: beats > 0 ? round(onsets / beats) : 0,
            crowdedBars: Object.fromEntries(Bands.flatMap(({key}, band) => {
                const bars = spans.filter(span => span.bands[band].length >= CrowdedStems).reduce((sum, {from, to}) => sum + to - from + 1, 0)
                return bars > 0 ? [[key, bars]] : []
            })),
            collisions: collisions.length,
            changesPer8Bars: barActive.length > 1 ? round(changes / (barActive.length - 1) * 8) : 0,
            longestUnchangedBars: longest
        }
    }

    const crowdedOf = (span: DensitySpan, minimum: int): ReadonlyArray<readonly [string, ReadonlyArray<string>]> =>
        Bands.flatMap(({key}, band) => span.bands[band].length >= minimum ? [[key, span.bands[band]] as const] : [])

    const sharedOf = ({grids}: DensitySpan): Optional<DensityGrid> => grids.find(({grid, stems}) => grid !== OffGrid && stems.length >= 3)

    const foregroundText = (foreground: ReadonlyArray<string>): string =>
        `${foreground.length} foreground${foreground.length > 0 ? `: ${foreground.join(", ")}` : ""}`

    const rowLine = (group: ReadonlyArray<DensitySpan>, entered: ReadonlyArray<string>, left: ReadonlyArray<string>): string => {
        const [head] = group
        const beats = group.reduce((sum, {beats}) => sum + beats, 0)
        const onsets = group.reduce((sum, {onsets}) => sum + onsets, 0)
        const shared = sharedOf(head)
        return [
            `${barText(head.from, group[group.length - 1].to)}: ${head.active.length} stems, ${plural(head.elements.length, "element")} (${foregroundText(head.foreground)})`,
            ...crowdedOf(head, CrowdedStems).map(([key, members]) => `${Bands[bandIndex(key)].text}: ${members.join(", ")}`),
            `${beats > 0 ? round(onsets / beats) : 0} onsets/beat`,
            ...(isDefined(shared) ? [`same ${shared.grid} grid: ${shared.stems.join(", ")}`] : []),
            ...(entered.length > 0 ? [`in: ${entered.join(", ")}`] : []),
            ...(left.length > 0 ? [`out: ${left.join(", ")}`] : [])
        ].join("; ")
    }

    const rangeLine = (reading: DensityReading): string => {
        const {spans, collisions, barActive, firstBar} = reading
        const most = spans.reduce((best, span) => span.elements.length > best.elements.length ? span : best, spans[0])
        const leading = spans.reduce((best, span) => span.foreground.length > best.foreground.length ? span : best, spans[0])
        const crowded = FlagBands.flatMap(key => {
            const band = bandIndex(key)
            const members = unique(spans.filter(span => span.bands[band].length >= CrowdedStems).flatMap(span => span.bands[band]))
            return members.length > 0 ? [`${Bands[band].text}: ${members.join(", ")}`] : []
        })
        const {longest, changes} = changesOf(reading)
        return [
            `${barText(firstBar, firstBar + barActive.length - 1)}: ${unique(spans.map(span => span.elements.length)).length > 1 ? "up to " : ""}${plural(most.elements.length, "element")} (${foregroundText(leading.foreground)})`,
            ...crowded,
            ...(collisions.length > 0 ? [`collisions: ${collisions.map(pairText).join(", ")}`] : []),
            longest === barActive.length && longest > 1 ? `no entries/exits for ${longest} bars` : `${changes} entries/exits, longest unchanged ${longest} bars`
        ].join("; ")
    }

    const partText = ({kind, pitch}: StemProfile): string => isDefined(pitch) && kind !== "perc" ? `${kind} ${noteName(pitch)}` : kind

    /** Compact (one line for the range, one per run of equal spans) or full (structured, every span and band). */
    export const summarize = (reading: DensityReading, full: boolean): JsonObject => {
        const {stems, spans, turnTaking} = reading
        if (spans.length === 0) {return {note: "no bars to measure"}}
        const groups: Array<Array<DensitySpan>> = []
        const signature = (span: DensitySpan): string =>
            JSON.stringify([[...span.active].sort(), span.elements.length, span.foreground, crowdedOf(span, CrowdedStems), sharedOf(span) ?? null])
        spans.forEach(span => {
            const last = groups.at(-1)
            if (!full && isDefined(last) && signature(last[0]) === signature(span)) {last.push(span)} else {groups.push([span])}
        })
        let previous: Optional<ReadonlyArray<string>> = undefined
        const rows = groups.map((group): JsonValue => {
            const [head] = group
            const entered = isDefined(previous) ? head.active.filter(label => !previous?.includes(label)) : []
            const left = isDefined(previous) ? previous.filter(label => !head.active.includes(label)) : []
            previous = head.active
            return full ? {
                bars: barText(head.from, group[group.length - 1].to), active: [...head.active], elements: [...head.elements],
                foreground: [...head.foreground], ...(entered.length > 0 ? {in: entered} : {}), ...(left.length > 0 ? {out: left} : {}),
                bands: Object.fromEntries(crowdedOf(head, 1).map(([key, members]) => [key, [...members]])),
                onsetsPerBeat: head.beats > 0 ? round(head.onsets / head.beats) : 0,
                grids: Object.fromEntries(head.grids.map(({grid, stems: members}) => [grid, [...members]]))
            } : rowLine(group, entered, left)
        })
        const flagged = flags(reading)
        return {
            line: rangeLine(reading),
            ...(rows.length > 1 || full ? {rows} : {}),
            parts: Object.fromEntries(stems.map(profile => [profile.label, partText(profile)])),
            ...(isDefined(turnTaking) ? {turnTaking: {...turnTaking, parts: [...turnTaking.parts]}} : {}),
            overall: overall(reading),
            ...(flagged.length > 0 ? {flags: flagged} : {})
        }
    }

    const numberOf = (value: Optional<JsonValue>): Optional<number> =>
        typeof value === "number" && Number.isFinite(value) ? value : undefined

    const objectOf = (value: Optional<JsonValue>): Optional<JsonObject> => CodexJson.isJsonObject(value) ? value : undefined

    /** Change of the summarised density from `current` to `variation` (negative = less dense). */
    export const delta = (current: Optional<JsonValue>, variation: Optional<JsonValue>): Optional<JsonObject> => {
        const before = objectOf(objectOf(current)?.overall), after = objectOf(objectOf(variation)?.overall)
        if (!isDefined(before) || !isDefined(after)) {return undefined}
        const change = (key: string): JsonValue => {
            const from = numberOf(before[key]), to = numberOf(after[key])
            return isDefined(from) && isDefined(to) ? round(to - from) : null
        }
        const beforeBars = objectOf(before.crowdedBars) ?? {}, afterBars = objectOf(after.crowdedBars) ?? {}
        return {
            activeMean: change("activeMean"), elementsMean: change("elementsMean"), foregroundMean: change("foregroundMean"),
            onsetsPerBeat: change("onsetsPerBeat"), collisions: change("collisions"),
            crowdedBars: Object.fromEntries(Bands.flatMap(({key}) => {
                const difference = (numberOf(afterBars[key]) ?? 0) - (numberOf(beforeBars[key]) ?? 0)
                return difference !== 0 ? [[key, difference]] : []
            }))
        }
    }
}
