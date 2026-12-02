import {asInstanceOf, int, isDefined, Optional, Procedure, Subscription, TimeSpan, UUID} from "@opendaw/lib-std"
import {Promises, Wait} from "@opendaw/lib-runtime"
import {Box, BoxGraph} from "@opendaw/lib-box"
import {WclapDeviceBox, WclapInstrumentBox, WclapMidiEffectBox, WclapParameterBox} from "@opendaw/studio-boxes"
import type {JsonObject} from "@opendaw/studio-codex"

export type PluginBox = WclapDeviceBox | WclapInstrumentBox | WclapMidiEffectBox

export type PluginStatus = { readonly state: "loading" | "ready" | "failed", readonly message: string }

export type PluginStatusSource = (uuid: string, listener: Procedure<PluginStatus>) => Subscription

// The WebCLAP plugins of the live project as the agent sees them: parameters exist only once the engine loaded one
export namespace WclapPlugins {
    export const BoxNames: ReadonlyArray<string> = ["WclapDeviceBox", "WclapInstrumentBox", "WclapMidiEffectBox"]

    // CLAP_PARAM_IS_HIDDEN | CLAP_PARAM_IS_READONLY
    const NotAutomatable = (1 << 2) | (1 << 3)

    // unnamed slots plugins report for unused sections, e.g. Surge XT's "FX A1 -" (paths add "#id" when they repeat)
    const PlaceholderName = /^\s*$|\s-$|^-+$|^(unused|n\/a|none|reserved|param(eter)?\s*\d+)$/i

    export const isPlaceholder = (path: string): boolean => PlaceholderName.test(path.replace(/#\d+$/, "").split("/").at(-1) ?? "")

    export const isPluginBox = (box: Box): box is PluginBox =>
        box instanceof WclapDeviceBox || box instanceof WclapInstrumentBox || box instanceof WclapMidiEffectBox

    const round = (value: number): number => Number.parseFloat(value.toPrecision(4))

    export const Usage = "device.parameter(\"<path or id>\").value = x (plugin units, min..max) | " +
        "await device.parameter(\"<path>\").setText(\"<text>\") | unit.addValueTrack(device.parameter(\"<path>\"), \"value\")"

    export type ParameterView = { readonly text: string, readonly steps: ReadonlyArray<{ readonly value: number, readonly text: string }> }

    export const kindOf = (flags: number): string =>
        (flags & (1 << 4)) !== 0 ? "bypass" : (flags & (1 << 16)) !== 0 ? "enum" : (flags & 1) !== 0 ? "stepped" : "continuous"

    const automatable = (box: PluginBox): ReadonlyArray<WclapParameterBox> => box.parameters.pointerHub.incoming()
        .map(({box: paramBox}) => asInstanceOf(paramBox, WclapParameterBox))
        .filter(paramBox => (paramBox.flags.getValue() & NotAutomatable) === 0)

    // "module/label" as the scripting API names them, "#id" appended where that still repeats
    export const paths = (boxes: ReadonlyArray<{ readonly id: number, readonly name: string, readonly module: string }>): ReadonlyArray<string> => {
        const bases = boxes.map(({name, module}) => module.trim().length > 0 ? `${module.trim()}/${name}` : name)
        return bases.map((base, index) => bases.filter(other => other === base).length > 1 ? `${base}#${boxes[index].id}` : base)
    }

    export const describe = (entries: ReadonlyArray<{
        readonly id: number, readonly name: string, readonly module: string, readonly flags: number,
        readonly value: number, readonly min: number, readonly max: number, readonly defaultValue: number
    }>, views: ReadonlyMap<number, ParameterView> = new Map()): ReadonlyArray<JsonObject> => {
        const named = paths(entries)
        return entries.map(({id, flags, value, min, max, defaultValue}, index) => {
            const view = views.get(id)
            const kind = kindOf(flags)
            return {
                path: named[index], id, value: round(value), ...(isDefined(view) && view.text.length > 0 ? {text: view.text} : {}),
                min: round(min), max: round(max), default: round(defaultValue), ...(kind !== "continuous" ? {kind} : {}),
                ...(isDefined(view) && view.steps.length > 0 ? {steps: view.steps.map(step => `${round(step.value)}=${step.text}`).join("|")} : {})
            }
        })
    }

    const entriesOf = (box: PluginBox) => automatable(box).map(paramBox => ({
        id: paramBox.clapId.getValue() >>> 0, name: paramBox.label.getValue(), module: paramBox.module.getValue(),
        flags: paramBox.flags.getValue(), value: paramBox.value.getValue(), min: paramBox.min.getValue(),
        max: paramBox.max.getValue(), defaultValue: paramBox.defaultValue.getValue()
    }))

    export const parameters = (box: PluginBox, views: ReadonlyMap<number, ParameterView> = new Map()): ReadonlyArray<JsonObject> =>
        describe(entriesOf(box), views)

    // the current values, to ask the plugin for their texts
    export const values = (box: PluginBox): ReadonlyArray<{ id: number, value: number }> =>
        entriesOf(box).map(({id, value}) => ({id, value}))

    export const MaxChanged = 10

    // the parameters off the plugin's default, as "path=text" (plugin units without a text)
    export const changed = (box: PluginBox, views: ReadonlyMap<number, ParameterView> = new Map()): ReadonlyArray<string> => {
        const entries = entriesOf(box)
        return parameters(box, views).filter(({path, value, default: defaultValue}, index) => value !== defaultValue
            && !sameStep(views.get(entries[index].id), entries[index].value, entries[index].defaultValue)
            && (typeof path !== "string" || !isPlaceholder(path)))
            .map(({path, value, text}) => `${String(path)}=${typeof text === "string" ? text : String(value)}`)
    }

    const nearest = (steps: ParameterView["steps"], value: number): string => steps.reduce((best, step) =>
        Math.abs(step.value - value) < Math.abs(best.value - value) ? step : best).text

    // a stepped value a little off its step's value is its default still (Surge XT reports 0.005 for "All FX")
    const sameStep = (view: Optional<ParameterView>, value: number, defaultValue: number): boolean =>
        isDefined(view) && view.steps.length > 0 && nearest(view.steps, value) === nearest(view.steps, defaultValue)

    // what run_script reports for a plugin it created: counts and how to look parameters up, never the full list
    export const summary = (box: PluginBox, status: Optional<PluginStatus>, views: ReadonlyMap<number, ParameterView> = new Map()): JsonObject => {
        const all = parameters(box, views)
        const named = all.filter(({path}) => typeof path !== "string" || !isPlaceholder(path)).length
        const offDefault = changed(box, views)
        const clapId = box.clapId.getValue()
        return {
            device: box.label.getValue(), clapId, uuid: UUID.toString(box.address.uuid),
            ...(isDefined(status) ? {state: status.state, ...(status.message.length > 0 ? {message: status.message} : {})} : {}),
            parameters: named,
            ...(all.length > named ? {placeholdersHidden: all.length - named} : {}),
            ...(offDefault.length > 0 ? {changed: offDefault.slice(0, MaxChanged)} : {}),
            ...(offDefault.length > MaxChanged ? {moreChanged: offDefault.length - MaxChanged} : {}),
            ...(named > 0 ? {
                find: `device_reference({device: "wclap:${clapId}", search: "<name|module>"}) lists matching parameters with steps`,
                usage: Usage
            } : {})
        }
    }

    // the parameters a plugin with this id reported in the open project, empty while none is loaded
    export const parametersOf = (boxGraph: BoxGraph, clapId: string): ReadonlyArray<JsonObject> => {
        for (const box of boxGraph.boxes()) {
            if (isPluginBox(box) && box.clapId.getValue() === clapId) {
                const listed = parameters(box)
                if (listed.length > 0) {return listed}
            }
        }
        return []
    }

    export const findBox = (boxGraph: BoxGraph, uuid: UUID.Bytes): Optional<PluginBox> =>
        boxGraph.findBox(uuid).mapOr(box => isPluginBox(box) ? box : undefined, undefined)

    const awaitStatus = (statusOf: PluginStatusSource, uuid: string, timeout: TimeSpan): Promise<Optional<PluginStatus>> =>
        new Promise(resolve => {
            const state: { done: boolean, subscription: Optional<Subscription> } = {done: false, subscription: undefined}
            const finish = (status: Optional<PluginStatus>): void => {
                if (state.done) {return}
                state.done = true
                clearTimeout(timer)
                state.subscription?.terminate()
                resolve(status)
            }
            const timer = setTimeout(() => finish(undefined), timeout.millis())
            state.subscription = statusOf(uuid, status => {if (status.state !== "loading") {finish(status)}})
            if (state.done) {state.subscription.terminate()}
        })

    const Pending: PluginStatus = {
        state: "loading", message: "still loading: await device.ready() in a script reads the parameters without waiting"
    }

    // the texts and steps the plugin shows for a box's parameters
    export type Inspect = (box: PluginBox) => Promise<ReadonlyMap<number, ParameterView>>

    const viewsOf = async (box: PluginBox, inspect: Optional<Inspect>): Promise<ReadonlyMap<number, ParameterView>> => {
        if (!isDefined(inspect) || automatable(box).length === 0) {return new Map()}
        const result = await Promises.tryCatch(inspect(box))
        return result.status === "resolved" ? result.value : new Map()
    }

    // waits (bounded) until the new plugins are loaded and their parameters arrived, then describes them
    export const settle = async (boxGraph: BoxGraph, statusOf: PluginStatusSource, uuids: ReadonlyArray<UUID.Bytes>,
                                 timeout: TimeSpan = TimeSpan.seconds(20), inspect?: Inspect): Promise<ReadonlyArray<JsonObject>> => {
        const started = Date.now()
        const pending = (uuid: UUID.Bytes): boolean => {
            const box = findBox(boxGraph, uuid)
            return isDefined(box) && parameters(box).length === 0
        }
        const cards = await Promise.all(uuids.map(async uuid => {
            const status = await awaitStatus(statusOf, UUID.toString(uuid), timeout)
            for (let attempt: int = 0; status?.state === "ready" && pending(uuid) && attempt < 20
            && Date.now() - started < timeout.millis(); attempt++) {
                await Wait.timeSpan(TimeSpan.millis(100))
            }
            const box = findBox(boxGraph, uuid)
            return isDefined(box) ? [summary(box, status ?? Pending, await viewsOf(box, inspect))] : []
        }))
        return cards.flat()
    }
}
