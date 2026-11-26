import {int, isDefined, Optional, panic} from "@opendaw/lib-std"
import {Band, ChannelRelation} from "@/agent/analysis/ChannelRelation"
import {AgentRender, FrameWindow} from "./AgentRender"
import type {ListenView, ViewRequest} from "./ListenViews"
import {LegendEntry, ViewContext, ViewKit, ViewRect} from "./ViewKit"

const Margin = {left: 44, right: 16, bottom: 22} as const
const FillAlpha = "55"

export type OverlayChannel = { readonly label: string, readonly signal: Float32Array }

export namespace Overlay {
    export const MaxChannels = 6

    export const firstBarOnly = ({barStartFrames, offsetSeconds}: AgentRender): boolean => !isDefined(offsetSeconds) && barStartFrames.length > 1

    /** A focused (cropped) render or one of at most a bar as it is, else its first bar. */
    export const windowOf = (render: AgentRender, totalFrames: int): FrameWindow =>
        firstBarOnly(render) ? {startFrame: render.barStartFrames[0], endFrame: render.barStartFrames[1]}
            : {startFrame: 0, endFrame: totalFrames}

    export const channelsOf = (render: AgentRender, labels: ReadonlyArray<string>, band: Optional<Band>): ReadonlyArray<OverlayChannel> =>
        labels.slice(0, MaxChannels).flatMap(label => {
            const lower = label.trim().toLowerCase()
            const channels = lower === "mix" ? render.mix : render.stems.find(stem => stem.label.toLowerCase() === lower)?.channels
            if (!isDefined(channels)) {return []}
            return [{label, signal: ChannelRelation.bandLimit(channels, render.sampleRate, band ?? ChannelRelation.FullBand)}]
        })

    /** Beat lines inside the window as frames, labelled bar.beat. */
    export const beats = ({barStartFrames, bars, stepSeconds, sampleRate}: AgentRender, {startFrame, endFrame}: FrameWindow): ReadonlyArray<{ frame: number, label: string, bar: boolean }> => {
        const beatFrames = 4 * stepSeconds * sampleRate
        return barStartFrames.flatMap((start, index) => {
            const end = barStartFrames[index + 1] ?? endFrame
            const count = Math.max(1, Math.round((end - start) / beatFrames))
            return Array.from({length: count}, (_value, beat) => ({frame: start + beat * beatFrames, label: `${bars.from + index}.${beat + 1}`, bar: beat === 0}))
        }).filter(({frame}) => frame >= startFrame && frame < endFrame)
    }

    export const draw = (context: ViewContext, render: AgentRender, channels: ReadonlyArray<OverlayChannel>, band: Optional<Band>,
                         width: int, height: int, title: Optional<string>): void => {
        const {sampleRate} = render
        const total = AgentRender.frameCount(render)
        const window = windowOf(render, total)
        const {startFrame, endFrame} = window
        const frames = Math.max(1, endFrame - startFrame)
        ViewKit.fillBackground(context, width, height)
        const ms = Math.round(frames / sampleRate * 1000)
        const what = isDefined(band) ? `${ChannelRelation.bandLabel(band)} band-limited, with envelopes` : "waveforms"
        const cut = firstBarOnly(render) ? ", first bar (focus picks another)" : ""
        ViewKit.text(context, `${title ?? "Overlay"} - ${what} - ${ms} ms from ${((render.offsetSeconds ?? 0) + startFrame / sampleRate).toFixed(3)} s${cut}`,
            Margin.left, 14, "left", "middle")
        let peak = 1e-9
        channels.forEach(({signal}) => {for (let index = startFrame; index < endFrame; index++) {peak = Math.max(peak, Math.abs(signal[index]))}})
        const legend: ReadonlyArray<LegendEntry> = channels.map(({label, signal}, index) => {
            let own = 0
            for (let frame = startFrame; frame < endFrame; frame++) {own = Math.max(own, Math.abs(signal[frame]))}
            return {label: `${label} ${own > 0 ? (20 * Math.log10(own)).toFixed(1) : "-inf"} dBFS`, color: ViewKit.seriesColor(index)}
        })
        const legendBottom = ViewKit.drawLegend(context, legend, Margin.left, 30, width - Margin.left - Margin.right)
        const rect: ViewRect = {x: Margin.left, y: legendBottom + 4, width: width - Margin.left - Margin.right, height: height - legendBottom - 4 - Margin.bottom}
        ViewKit.plot(context, rect)
        const middle = rect.y + rect.height / 2
        const toY = (value: number): number => middle - value / peak * rect.height / 2
        ViewKit.horizontalLine(context, middle, rect.x, rect.x + rect.width, ViewKit.Colors.grid)
        ViewKit.text(context, `${(20 * Math.log10(peak)).toFixed(1)}`, rect.x - 4, rect.y + 4, "right", "middle", ViewKit.Colors.textDim, ViewKit.SmallFont)
        const frameX = (frame: number): number => rect.x + (frame - startFrame) / frames * rect.width
        beats(render, window).forEach(({frame, label, bar}) => {
            const x = frameX(frame)
            ViewKit.verticalLine(context, x, rect.y, rect.y + rect.height, bar ? ViewKit.Colors.gridStrong : ViewKit.Colors.grid)
            ViewKit.text(context, label, x + 2, rect.y + 2, "left", "top", ViewKit.Colors.textDim, ViewKit.SmallFont)
        })
        const columns = Math.max(1, Math.floor(rect.width))
        channels.forEach(({signal}, index) => {
            const color = ViewKit.seriesColor(index)
            context.fillStyle = `${color}${FillAlpha}`
            for (let column = 0; column < columns; column++) {
                const from = startFrame + Math.floor(column * frames / columns), to = Math.max(from + 1, startFrame + Math.floor((column + 1) * frames / columns))
                let min = 0, max = 0
                for (let frame = from; frame < Math.min(to, signal.length); frame++) {
                    min = Math.min(min, signal[frame])
                    max = Math.max(max, signal[frame])
                }
                context.fillRect(rect.x + column, toY(max), 1, Math.max(1, toY(min) - toY(max)))
            }
            if (!isDefined(band)) {return}
            const hopFrames = ChannelRelation.hopFramesOf(sampleRate)
            const envelope = ChannelRelation.envelope(signal, sampleRate, hopFrames)
            const from = Math.floor(startFrame / hopFrames), to = Math.min(envelope.length, Math.ceil(endFrame / hopFrames))
            const part = envelope.subarray(from, to)
            ViewKit.strokeCurve(context, part, hop => frameX((from + hop) * hopFrames), toY, color, 1.5)
            ViewKit.strokeCurve(context, part, hop => frameX((from + hop) * hopFrames), value => toY(-value), color, 1.5)
        })
        const step = ms > 1200 ? 250 : ms > 400 ? 100 : 50
        for (let tick = 0; tick <= ms; tick += step) {
            ViewKit.text(context, `${tick}`, rect.x + tick / ms * rect.width, rect.y + rect.height + 3, "center", "top", ViewKit.Colors.textDim, ViewKit.SmallFont)
        }
    }
}

export const OverlayView: ListenView = {
    key: "overlay",
    multiChannel: true,
    summary: "overlay: the viewOf channels (else the relate channels, else the mix) on top of each other in one image over the focus (default: the first bar), shared time axis with beat grid; with 'band' band-limited plus envelopes (e.g. a kick tail against the bass, sidechain ducking, layered hits)",
    render: async ({render, compact, title, channels, band}: ViewRequest): Promise<string> => {
        const overlaid = Overlay.channelsOf(render, channels ?? ["mix"], band)
        if (overlaid.length === 0) {return panic(`none of ${(channels ?? []).join(", ")} is a rendered channel`)}
        const [width, height] = compact ? ViewKit.clampSize(ViewKit.CompactSize.width, ViewKit.CompactSize.height + 60) : ViewKit.clampSize(ViewKit.MaxWidth, 384)
        const [canvas, context] = ViewKit.createContext(width, height)
        Overlay.draw(context, render, overlaid, band, width, height, title)
        return ViewKit.toPngDataUrl(canvas)
    }
}
