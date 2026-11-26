import {asInstanceOf, int, isDefined, Optional, Procedure, Subscription, TimeSpan, UUID} from "@opendaw/lib-std"
import {Wait} from "@opendaw/lib-runtime"
import {Box, BoxGraph} from "@opendaw/lib-box"
import {WclapDeviceBox, WclapInstrumentBox, WclapMidiEffectBox, WclapParameterBox} from "@opendaw/studio-boxes"
import type {JsonObject} from "@opendaw/studio-codex"

type PluginBox = WclapDeviceBox | WclapInstrumentBox | WclapMidiEffectBox

export type PluginStatus = { readonly state: "loading" | "ready" | "failed", readonly message: string }

export type PluginStatusSource = (uuid: string, listener: Procedure<PluginStatus>) => Subscription

// The WebCLAP plugins of the live project as the agent sees them: parameters exist only once the engine loaded one
export namespace WclapPlugins {
    export const BoxNames: ReadonlyArray<string> = ["WclapDeviceBox", "WclapInstrumentBox", "WclapMidiEffectBox"]
    export const MaxParameters = 80

    // CLAP_PARAM_IS_HIDDEN | CLAP_PARAM_IS_READONLY
    const NotAutomatable = (1 << 2) | (1 << 3)

    const isPluginBox = (box: Box): box is PluginBox =>
        box instanceof WclapDeviceBox || box instanceof WclapInstrumentBox || box instanceof WclapMidiEffectBox

    const round = (value: number): number => Number.parseFloat(value.toPrecision(4))

    export const parameters = (box: PluginBox): ReadonlyArray<JsonObject> => box.parameters.pointerHub.incoming()
        .map(({box: paramBox}) => asInstanceOf(paramBox, WclapParameterBox))
        .filter(paramBox => (paramBox.flags.getValue() & NotAutomatable) === 0)
        .map(paramBox => ({
            label: paramBox.label.getValue(), value: round(paramBox.value.getValue()), min: round(paramBox.min.getValue()),
            max: round(paramBox.max.getValue()), default: round(paramBox.defaultValue.getValue())
        }))

    export const card = (box: PluginBox, status: Optional<PluginStatus>): JsonObject => {
        const listed = parameters(box)
        return {
            device: box.label.getValue(), clapId: box.clapId.getValue(), uuid: UUID.toString(box.address.uuid),
            ...(isDefined(status) ? {state: status.state, ...(status.message.length > 0 ? {message: status.message} : {})} : {}),
            parameters: listed.slice(0, MaxParameters),
            ...(listed.length > MaxParameters ? {more: `${listed.length - MaxParameters} more parameters`} : {}),
            ...(listed.length > 0 ? {usage: "device.parameter(\"<label>\").value = x; unit.addValueTrack(device.parameter(\"<label>\"), \"value\")"} : {})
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
        state: "loading", message: "still loading: read device.parameters in a later run_script or device_reference({device: \"wclap:<clapId>\"})"
    }

    // waits (bounded) until the new plugins are loaded and their parameters arrived, then describes them
    export const settle = async (boxGraph: BoxGraph, statusOf: PluginStatusSource, uuids: ReadonlyArray<UUID.Bytes>,
                                 timeout: TimeSpan = TimeSpan.seconds(20)): Promise<ReadonlyArray<JsonObject>> => {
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
            return isDefined(box) ? [card(box, status ?? Pending)] : []
        }))
        return cards.flat()
    }
}
