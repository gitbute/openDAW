import {isDefined, Provider, UUID} from "@opendaw/lib-std"
import {LoopableRegion, ppqn} from "@opendaw/lib-dsp"
import {AgentTool, AgentToolResult, JsonObject, JsonValue} from "@/agent/AgentTool"
import {
    AnyRegionBoxAdapter,
    AudioUnitBoxAdapter,
    DeviceBoxAdapter,
    ScriptDeclaration,
    TrackBoxAdapter,
    TrackType,
    ValueRegionBoxAdapter
} from "@opendaw/studio-adapters"
import {AudioSendRouting, AudioUnitType} from "@opendaw/studio-enums"
import {Project} from "@opendaw/studio-core"
import {PluginBox, WclapPlugins} from "@/agent/catalog/WclapPlugins"
import {WclapPresetMemory} from "@/agent/catalog/WclapPresetMemory"
import {BarClock} from "./BarClock"
import {InspectNotes, NoteRange, notesRequest, PianoRollRenderer} from "./InspectNotes"
import {InspectUnits, ScriptDeviceAdapter, UnitEntry} from "./InspectUnits"

const MaxRegionsPerTrack = 16
const MaxLabels = 8
const MaxOutput = 8_000

type Context = {
    readonly project: Project
    readonly clock: BarClock
    readonly entries: ReadonlyArray<UnitEntry>
    readonly detailed: boolean
    readonly summarizeRegions: boolean
    readonly range?: NoteRange
}

const when = (condition: boolean, value: JsonObject): JsonObject => condition ? value : {}

const round = (value: number, digits: number): number => {
    const scale = 10 ** digits
    return Math.round(value * scale) / scale
}

const barsOf = (clock: BarClock, position: ppqn): number => {
    const bar = clock.barOf(position)
    return round(bar + (position - clock.barStart(bar)) / clock.barDuration(bar), 2)
}

const scriptJson = (adapter: ScriptDeviceAdapter): JsonObject => {
    const code = adapter.box.code.getValue()
    const parameters = adapter.parameters.parameters()
    const params: Record<string, JsonValue> = {}
    ScriptDeclaration.parseParams(code).forEach(({label, defaultValue}) => {
        const parameter = parameters.find(candidate => candidate.name.toLowerCase() === label.toLowerCase())
        params[label] = isDefined(parameter) ? InspectUnits.printValue(parameter) : defaultValue
    })
    return {codeLength: code.length, params}
}

const parametersJson = (context: Context, adapter: DeviceBoxAdapter): JsonObject => {
    const params: Record<string, JsonValue> = {}
    const parameters = InspectUnits.isScriptDevice(adapter)
        ? adapter.parameters.parameters()
        : InspectUnits.parametersOf(context.project, adapter.box)
    parameters.forEach(parameter => {
        const name = isDefined(params[parameter.name]) ? `${parameter.name} (${parameter.address.fieldKeys.join(".")})` : parameter.name
        params[name] = InspectUnits.printValue(parameter)
    })
    return params
}

const MaxChangedParameters = 12
const MaxControls = 16

const inspectControls = ({id, label, adapter}: UnitEntry, paths: ReadonlyArray<string>): AgentToolResult => {
    const input = adapter.input.adapter().unwrapOrNull()
    const devices = [
        ...(isDefined(input) && input.type === "instrument" ? [input] : []),
        ...adapter.midiEffects.mapOr(collection => collection.adapters(), []),
        ...adapter.audioEffects.mapOr(collection => collection.adapters(), [])
    ]
    const missing = new Set(paths)
    const plugins = devices.flatMap(({box}) => {
        if (!WclapPlugins.isPluginBox(box)) {return []}
        const parameters = WclapPlugins.parameters(box)
        const values = WclapPlugins.values(box)
        const controls = parameters.flatMap(({path, id}, index) => {
            if (typeof path !== "string" || (!paths.includes(path) && !paths.includes(String(id)))) {return []}
            missing.delete(path)
            missing.delete(String(id))
            return [{path, id, value: values[index].value}]
        })
        return [{
            device: `wclap:${box.clapId.getValue()}`, uuid: UUID.toString(box.address.uuid), controls,
            ...when(parameters.length === 0, {note: "No exposed controls loaded."})
        }]
    })
    return plugins.length === 0 ? AgentToolResult.failure(`No WebCLAP device on '${label}'`)
        : AgentToolResult.json({id, label, plugins, ...when(missing.size > 0, {missing: [...missing]})})
}

// which plugin, the factory preset it still holds (when the agent loaded it) and what differs from its defaults
const pluginJson = (box: PluginBox): JsonObject => {
    const preset = WclapPresetMemory.nameOf(box.pluginState.getValue())
    const changed = WclapPlugins.changed(box)
    return {
        name: box.label.getValue(), clapId: box.clapId.getValue(),
        ...(isDefined(preset) ? {preset} : {}),
        parameters: WclapPlugins.parameters(box).length,
        ...when(changed.length > 0, {changed: changed.slice(0, MaxChangedParameters)}),
        ...when(changed.length > MaxChangedParameters, {moreChanged: changed.length - MaxChangedParameters})
    }
}

const deviceJson = (context: Context, adapter: DeviceBoxAdapter, ownerLabel?: string): JsonObject => {
    const type = InspectUnits.deviceType(adapter.box)
    const label = adapter.labelField.getValue()
    const sideChains = [
        ...InspectUnits.sideChainTargets(adapter.box).map(address => InspectUnits.labelAudioOutput(context.entries, address)),
        ...InspectUnits.scriptSideChains(adapter.box).map(input => `${input.label.getValue()} <- ` +
            input.source.targetAddress.mapOr(address => InspectUnits.labelAudioOutput(context.entries, address), "none"))
    ]
    const plugin = WclapPlugins.isPluginBox(adapter.box)
    return {
        type,
        ...when(!plugin && label.length > 0 && label !== type && label !== ownerLabel, {label}),
        ...when(!adapter.enabledField.getValue(), {enabled: false}),
        ...when(sideChains.length > 0, {sidechain: sideChains}),
        ...(InspectUnits.isScriptDevice(adapter) ? {script: scriptJson(adapter)} : {}),
        ...(WclapPlugins.isPluginBox(adapter.box) ? {plugin: pluginJson(adapter.box)} : {}),
        ...(context.detailed ? {params: parametersJson(context, adapter)} : {})
    }
}

const automationPoints = (clock: BarClock, region: ValueRegionBoxAdapter, range: NoteRange): JsonObject => {
    const points: Array<JsonObject> = []
    return region.events.mapOr<JsonObject>((events): JsonObject => {
        for (const {rawStart, resultStart, resultEnd} of LoopableRegion.locateLoops(region, range.from, range.to)) {
            for (const event of events.iterateRange(resultStart - rawStart, resultEnd - rawStart)) {
                if (points.length >= 128) {return {points, truncated: true}}
                points.push({at: clock.format(rawStart + event.position), normalized: event.value, interpolation: event.interpolation})
            }
        }
        return {points}
    }, {points})
}

const regionJson = ({clock, range}: Context, region: AnyRegionBoxAdapter): JsonObject => {
    const {position, duration, loopDuration, label, mute} = region
    const content: JsonObject = region.isNoteRegion()
        ? {notes: region.optCollection.mapOr(collection => collection.events.length(), 0)}
        : region.isValueRegion()
            ? {events: region.optCollection.mapOr(collection => collection.events.length(), 0),
                ...(isDefined(range) ? automationPoints(clock, region, range) : {})}
            : {}
    return {
        at: clock.format(position),
        len: clock.formatLength(position, duration),
        ...when(label.length > 0, {label}),
        ...content,
        ...when(loopDuration > 0 && loopDuration < duration, {loop: clock.formatLength(position, loopDuration)}),
        ...when(mute, {mute: true})
    }
}

const trackTypeName = (type: TrackType): string => {
    switch (type) {
        case TrackType.Notes:
            return "notes"
        case TrackType.Audio:
            return "audio"
        case TrackType.Value:
            return "automation"
        default:
            return "undefined"
    }
}

const eventCount = (region: AnyRegionBoxAdapter): number => region.isNoteRegion() || region.isValueRegion()
    ? region.optCollection.mapOr(collection => collection.events.length(), 0) : 0

const regionSummaryJson = ({clock}: Context, track: TrackBoxAdapter, regions: ReadonlyArray<AnyRegionBoxAdapter>): JsonObject => {
    if (regions.length === 0) {return {count: 0}}
    const end = regions.reduce((max, region) => Math.max(max, region.complete), 0)
    const labels = Array.from(new Set(regions.map(({label}) => label).filter(label => label.length > 0)))
    const events = regions.reduce((sum, region) => sum + eventCount(region), 0)
    const muted = regions.filter(({mute}) => mute).length
    return {
        count: regions.length,
        span: `${clock.format(regions[0].position)}-${clock.format(end)}`,
        ...when(labels.length > 0, {labels: labels.slice(0, MaxLabels)}),
        ...when(labels.length > MaxLabels, {moreLabels: labels.length - MaxLabels}),
        ...when(events > 0, track.type === TrackType.Notes ? {notes: events} : {events}),
        ...when(muted > 0, {muted})
    }
}

const trackJson = (context: Context, track: TrackBoxAdapter): JsonObject => {
    const {range} = context
    const regions = isDefined(range) ? Array.from(track.regions.collection.iterateRange(range.from, range.to))
        : track.regions.collection.asArray()
    const limit = context.detailed ? regions.length : MaxRegionsPerTrack
    return {
        type: trackTypeName(track.type),
        ...(track.type === TrackType.Value ? track.targetName.mapOr<JsonObject>(target => ({target}), {}) : {}),
        ...when(!track.enabled.getValue(), {enabled: false}),
        ...(context.summarizeRegions ? {regions: regionSummaryJson(context, track, regions)} : {
            regions: regions.slice(0, limit).map(region => regionJson(context, region)),
            ...when(regions.length > limit, {moreRegions: regions.length - limit})
        })
    }
}

const mixerJson = (context: Context, adapter: AudioUnitBoxAdapter): JsonObject => {
    const {volume, panning, mute, solo} = adapter.namedParameter
    const sends = adapter.auxSends.adapters().map(send => ({
        to: send.optTargetBus.mapOr(bus => InspectUnits.labelOf(context.entries, bus.audioUnitBoxAdapter()), "none"),
        amount: round(send.sendGain.getValue(), 1),
        mode: send.routingField.getValue() === AudioSendRouting.Pre ? "pre" : "post"
    }))
    return {
        volume: round(volume.getValue(), 1),
        panning: round(panning.getValue(), 2),
        ...when(mute.getValue(), {mute: true}),
        ...when(solo.getValue(), {solo: true}),
        ...adapter.output.adapter.mapOr<JsonObject>(bus => when(!bus.audioUnitBoxAdapter().isOutput,
            {output: InspectUnits.labelOf(context.entries, bus.audioUnitBoxAdapter())}), {}),
        ...when(sends.length > 0, {sends})
    }
}

const instrumentJson = (context: Context, adapter: AudioUnitBoxAdapter): JsonObject => {
    const input = adapter.input.adapter().unwrapOrNull()
    return isDefined(input) && input.type === "instrument" ? {instrument: deviceJson(context, input, adapter.label)} : {}
}

const unitJson = (context: Context, {adapter, label, id}: UnitEntry): JsonObject => {
    const midiEffects = adapter.midiEffects.mapOr(collection => collection.adapters(), [])
    const audioEffects = adapter.audioEffects.mapOr(collection => collection.adapters(), [])
    const tracks = adapter.tracks.collection.adapters()
    return {
        id, label,
        kind: InspectUnits.kindOf(adapter),
        ...instrumentJson(context, adapter),
        ...when(midiEffects.length > 0, {midiFx: midiEffects.map(effect => deviceJson(context, effect))}),
        ...when(audioEffects.length > 0, {audioFx: audioEffects.map(effect => deviceJson(context, effect))}),
        mixer: mixerJson(context, adapter),
        ...when(tracks.length > 0, {tracks: tracks.map(track => trackJson(context, track))})
    }
}

const timelineJson = ({project, clock}: Context): JsonObject => {
    const {timelineBox, timelineBoxAdapter} = project
    const {bpm, loopArea, durationInPulses, tempoTrack} = timelineBox
    const tempoEvents = timelineBoxAdapter.tempoTrackEvents.mapOr(collection => collection.events.length(), 0)
    const signatureChanges = clock.segments.slice(1)
        .map(({bar, nominator, denominator}) => ({bar: bar + 1, signature: `${nominator}/${denominator}`}))
    const markers = timelineBoxAdapter.markerTrack.events.asArray()
        .map(marker => ({at: clock.format(marker.position), label: marker.label}))
    return {
        bpm: round(bpm.getValue(), 2),
        ...when(tempoEvents > 0, {tempoAutomation: {enabled: tempoTrack.enabled.getValue(), events: tempoEvents}}),
        signature: clock.signatureAtBar(0),
        ...when(signatureChanges.length > 0, {signatureChanges}),
        loop: {
            enabled: loopArea.enabled.getValue(),
            from: clock.format(loopArea.from.getValue()),
            to: clock.format(loopArea.to.getValue())
        },
        lengthBars: barsOf(clock, durationInPulses.getValue()),
        ...when(markers.length > 0, {markers})
    }
}

const routingJson = (entries: ReadonlyArray<UnitEntry>): JsonObject => {
    const inputs = new Map<string, Array<string>>()
    const sends = new Map<string, Array<string>>()
    const add = (routes: Map<string, Array<string>>, target: AudioUnitBoxAdapter, label: string): void => {
        const id = UUID.toString(target.uuid)
        const sources = routes.get(id) ?? []
        sources.push(label)
        routes.set(id, sources)
    }
    entries.forEach(({adapter, label}) => {
        adapter.output.adapter.ifSome(bus => add(inputs, bus.audioUnitBoxAdapter(), label))
        adapter.auxSends.adapters().forEach(send => send.optTargetBus.ifSome(bus => add(sends, bus.audioUnitBoxAdapter(), label)))
    })
    const master = entries.find(({adapter}) => adapter.isOutput)
    return {
        ...(isDefined(master) ? {master: {
            label: master.label, inputs: inputs.get(master.id) ?? [],
            chain: master.adapter.audioEffects.mapOr(effects => effects.adapters().map(effect =>
                WclapPlugins.isPluginBox(effect.box) ? effect.box.label.getValue() : InspectUnits.deviceType(effect.box)), [])
        }} : {}),
        groups: entries.filter(({adapter}) => adapter.type === AudioUnitType.Bus)
            .map(({label, id}) => ({label, inputs: inputs.get(id) ?? []})),
        returns: entries.filter(({adapter}) => adapter.type === AudioUnitType.Aux)
            .map(({label, id}) => ({label, sendsFrom: sends.get(id) ?? []}))
    }
}

const inspectProject = (project: Project, focus?: string, library?: Provider<JsonObject>, bars?: JsonValue): AgentToolResult => {
    const entries = InspectUnits.list(project)
    const clock = new BarClock(project.timelineBoxAdapter.signatureTrack)
    if (isDefined(focus)) {
        const span = InspectNotes.parseBars(bars)
        if (span.isFailure()) {return AgentToolResult.failure(span.failureReason())}
        const context: Context = {
            project, clock, entries, detailed: true, summarizeRegions: false,
            ...span.result().mapOr<Pick<Context, "range">>(({from, to}) =>
                ({range: {from: clock.barStart(from), to: clock.barStart(to + 1)}}), {})
        }
        return InspectUnits.find(entries, focus).match({
            none: () => AgentToolResult.failure(
                `Unknown unit '${focus}'. Units: ${entries.map(entry => entry.label).join(", ")}`),
            some: entry => AgentToolResult.json({...timelineJson(context), units: [unitJson(context, entry)]})
        })
    }
    const listed: Context = {project, clock, entries, detailed: false, summarizeRegions: false}
    const timeline: JsonObject = {
        ...timelineJson(listed), routing: routingJson(entries),
        ...(isDefined(library) && entries.every(({adapter}) => adapter.isOutput) ? {library: library()} : {})
    }
    const full: JsonObject = {...timeline, units: entries.map(entry => unitJson(listed, entry))}
    if (JSON.stringify(full).length <= MaxOutput) {return AgentToolResult.json(full)}
    const context: Context = {...listed, summarizeRegions: true}
    const units: Array<JsonObject> = []
    let length = JSON.stringify(timeline).length
    for (const entry of entries) {
        const unit = unitJson(context, entry)
        length += JSON.stringify(unit).length + 1
        if (length > MaxOutput && units.length > 0) {break}
        units.push(unit)
    }
    const omitted = entries.slice(units.length).map(({label}) => label)
    return AgentToolResult.json({
        ...timeline,
        note: `Large project: regions are summarized per track${omitted.length > 0 ? " and some units are omitted" : ""}. `
            + "Pass focus=<unit id or label> for every region and parameter of a unit.",
        units,
        ...when(omitted.length > 0, {moreUnits: omitted})
    })
}

export namespace InspectProject {
    export const create = (project: Provider<Project>, pianoRoll?: PianoRollRenderer, library?: Provider<JsonObject>): AgentTool => ({
        name: "inspect_project",
        description: "Read the arrangement, loop, routing, groups, sends and master chain before editing. "
            + "Use units[].id as trackId for sound comparisons. Pass a stable unit id or label "
            + "to focus for device values and automation, or unit/units for notes and Euclid hits (up to six units). "
            + "With focus, pass controls:[path] for stored WebCLAP values by exact path or decimal ID string. "
            + "Bars are 1-based and inclusive. Positions use bar.beat.16th.",
        inputSchema: {
            type: "object",
            properties: {
                focus: {type: "string", description: "Unit id or label for mixer, devices and regions. Add bars for automation points."},
                controls: {
                    type: "array", minItems: 1, maxItems: MaxControls, items: {type: "string", minLength: 1},
                    description: "With focus only. Exact WebCLAP paths or decimal ID strings from browse_library."
                },
                unit: {type: "string", description: "Unit id or label for a note grid, event list or piano roll."},
                units: {type: "array", items: {type: "string"}, description: "Several unit ids or labels to view together."},
                bars: {
                    type: "object",
                    description: "Inclusive 1-based bar range.",
                    properties: {from: {type: "integer", minimum: 1}, to: {type: "integer", minimum: 1}},
                    required: ["from", "to"],
                    additionalProperties: false
                },
                format: {type: "string", enum: ["grid", "list"]},
                image: {type: "boolean"}
            },
            additionalProperties: false
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const {unit, units, focus, bars, format, image, controls} = args
            if (Object.hasOwn(args, "controls")) {
                if (typeof focus !== "string" || focus.trim().length === 0 || [unit, units, bars, format, image].some(isDefined)) {
                    return AgentToolResult.failure("Use controls with focus alone to read WebCLAP values")
                }
                if (!Array.isArray(controls) || controls.length < 1 || controls.length > MaxControls ||
                    !controls.every(path => typeof path === "string" && path.trim().length > 0)) {
                    return AgentToolResult.failure(`controls expects 1–${MaxControls} WebCLAP paths or decimal ID strings`)
                }
                return InspectUnits.find(InspectUnits.list(project()), focus).match({
                    none: () => AgentToolResult.failure(`Unknown unit '${focus}'`),
                    some: entry => inspectControls(entry, controls)
                })
            }
            if ([unit, units, format, image].some(isDefined)) {
                if (isDefined(focus)) {return AgentToolResult.failure("Choose focus for device values or unit/units for notes")}
                return notesRequest(project, args, pianoRoll)
            }
            if (isDefined(focus) && typeof focus !== "string") {return AgentToolResult.failure("focus must be a string")}
            const key = isDefined(focus) && focus.trim().length > 0 ? focus : undefined
            if (isDefined(bars) && !isDefined(key)) {return AgentToolResult.failure("bars requires focus, unit or units")}
            return inspectProject(project(), key, library, bars)
        }
    })
}
