import {Optional} from "@opendaw/lib-std"
import {WclapBridges, WclapBundleLoader, WclapParamDescription, WclapParamValue, WclapPreset, WclapPresetState} from "./wclap-bridge"

export type {WclapParamDescription, WclapParamStep, WclapParamValue, WclapPreset, WclapPresetState} from "./wclap-bridge"

// What a plugin shows of its parameters, from an instance of its own outside any engine (main thread)
export interface WclapInspector {
    // `state` the device's plugin state (empty: the plugin's defaults), steps listed for stepped ranges below `maxSteps`
    describe(url: string, clapId: string, state?: Uint8Array, maxSteps?: number): Promise<ReadonlyArray<WclapParamDescription>>
    texts(url: string, clapId: string, values: ReadonlyArray<WclapParamValue>): Promise<ReadonlyArray<Optional<string>>>
    // clap.params text_to_value, undefined when the plugin cannot read the text
    parse(url: string, clapId: string, id: number, text: string): Promise<Optional<number>>
    // the plugin's own presets (clap.preset-discovery-factory, those inside the plugin)
    presets(url: string, clapId: string): Promise<ReadonlyArray<WclapPreset>>
    // loads a preset into the instance (clap.preset-load): its state and parameters, undefined when it cannot
    loadPreset(url: string, clapId: string, name: string): Promise<Optional<WclapPresetState>>
    // drops the instances (they hold the plugins' memories)
    release(): void
}

export const createWclapInspector = (loadBundle: WclapBundleLoader): WclapInspector => {
    const bridges = new WclapBridges(new WebAssembly.Memory({initial: 1}), 48000, {
        loadBundle,
        sendGui: () => {}, sendState: () => {}, sendParams: () => {}, sendParam: () => {}, sendHovered: () => {},
        requestGuiResize: () => {}, requestGuiShow: () => {}, requestGuiHide: () => {},
        sendStatus: () => {}, requestSave: () => {}, track: () => {}
    })
    return {
        describe: (url, clapId, state = new Uint8Array(0), maxSteps = 33) => bridges.inspectParams(url, clapId, state, maxSteps),
        texts: (url, clapId, values) => bridges.inspectTexts(url, clapId, values),
        parse: (url, clapId, id, text) => bridges.inspectValue(url, clapId, id, text),
        presets: (url, clapId) => bridges.inspectPresets(url, clapId),
        loadPreset: (url, clapId, name) => bridges.inspectLoadPreset(url, clapId, name),
        release: () => bridges.releaseInspections()
    }
}
