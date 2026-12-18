import {int, isDefined, isNull, Nullable, Option, Optional, panic} from "@opendaw/lib-std"
import {WclapBundles} from "@opendaw/studio-core"
import type {WclapBundleFile} from "@opendaw/studio-adapters"
import {createWclapInspector, WclapInspector, WclapParamDescription, WclapParamValue} from "@opendaw/studio-core-wasm"
import type {ScriptWclapAnswer, ScriptWclapParameter, ScriptWclapQuery} from "@opendaw/studio-scripting"
import {WclapPresetMemory} from "./WclapPresetMemory"
import type {WclapPlugins} from "./WclapPlugins"

// The agent's view into WebCLAPs: plugin instances of their own on the main thread, apart from any engine. They hold
// the plugins' memories, so they go after a quiet minute.
export namespace WclapInspection {
    const IdleMillis = 60_000
    const Empty: ScriptWclapAnswer = {parameters: [], presets: [], texts: [], value: null, state: null}

    const holder: { inspector: Nullable<WclapInspector>, timer: Optional<ReturnType<typeof setTimeout>> } =
        {inspector: null, timer: undefined}

    const use = (): WclapInspector => {
        clearTimeout(holder.timer)
        holder.timer = setTimeout(() => {
            holder.inspector?.release()
            holder.inspector = null
        }, IdleMillis)
        if (isNull(holder.inspector)) {holder.inspector = createWclapInspector(WclapBundles.fetch)}
        return holder.inspector
    }

    // every choice of a stepped parameter (Surge XT offers dozens of filter and waveshaper types)
    export const MaxSteps = 128

    export const describe = (url: string, clapId: string, state?: Uint8Array): Promise<ReadonlyArray<WclapParamDescription>> =>
        use().describe(url, clapId, state, MaxSteps)

    export const texts = (url: string, clapId: string, values: ReadonlyArray<WclapParamValue>): Promise<ReadonlyArray<Optional<string>>> =>
        use().texts(url, clapId, values)

    const FxpHeader = 60
    const ascii = (bytes: Uint8Array, from: number): string => String.fromCharCode(...bytes.subarray(from, from + 4))

    // shipped as files: VST2 program chunks (.fxp, "CcnK" "FPCh"), the plugin's state after their header (Surge XT)
    const bundlePresets = async (url: string): Promise<ReadonlyArray<{ name: string, state: Uint8Array }>> =>
        fxpPresets((await WclapBundles.fetch(url)).files)

    export const fxpPresets = (files: ReadonlyArray<WclapBundleFile>): ReadonlyArray<{ name: string, state: Uint8Array }> => {
        const chunks = files.filter(({path, bytes}) => path.endsWith(".fxp")
            && bytes.length > FxpHeader && ascii(bytes, 0) === "CcnK" && ascii(bytes, 8) === "FPCh")
        const folders = chunks.map(({path}) => path.slice(0, path.lastIndexOf("/") + 1))
        const prefix = folders.reduce((common, folder) => {
            let length = 0
            while (length < common.length && common[length] === folder[length]) {length++}
            return common.slice(0, common.lastIndexOf("/", length - 1) + 1)
        }, folders[0] ?? "")
        return chunks.map(({path, bytes}) => ({name: path.slice(prefix.length, -".fxp".length), state: bytes.subarray(FxpHeader)}))
    }

    const counts = new Map<string, int>()

    export const presetCount = (url: string, clapId: string): Option<int> => Option.wrap(counts.get(JSON.stringify([url, clapId])))

    export const presets = async (url: string, clapId: string): Promise<ReadonlyArray<string>> => {
        const names = [
            ...(await use().presets(url, clapId)).map(({name}) => name), ...(await bundlePresets(url)).map(({name}) => name)
        ]
        counts.set(JSON.stringify([url, clapId]), new Set(names).size)
        return names
    }

    // the plugin's state after loading the preset, undefined when it has none of that name
    const presetState = async (url: string, clapId: string, name: string): Promise<Optional<Uint8Array>> => {
        const loaded = await use().loadPreset(url, clapId, name)
        if (isDefined(loaded)) {return loaded.state}
        return (await bundlePresets(url)).find(preset => preset.name === name)?.state
    }

    // the texts of current values and the steps, by clap id, for parameter cards
    export const views = async (url: string, clapId: string, values: ReadonlyArray<WclapParamValue>,
                                state?: Uint8Array): Promise<ReadonlyMap<number, WclapPlugins.ParameterView>> => {
        const described = new Map((await describe(url, clapId, state)).map(param => [param.id, param]))
        const shown = await texts(url, clapId, values)
        return new Map(values.map(({id}, index) => [id, {text: shown[index] ?? "", steps: described.get(id)?.steps ?? []}]))
    }

    const toScript = ({id, name, module, flags, min, max, defaultValue, value, text, steps}: WclapParamDescription): ScriptWclapParameter =>
        ({id, name, module, flags, min, max, defaultValue, value, text, steps})

    export const query = async (query: ScriptWclapQuery): Promise<ScriptWclapAnswer> => {
        const {url, clapId} = query
        switch (query.type) {
            case "describe": {
                const state = new Uint8Array(query.state.buffer, query.state.byteOffset, query.state.byteLength)
                const parameters = (await describe(url, clapId, state)).map(toScript)
                return {...Empty, parameters, presets: await presets(url, clapId)}
            }
            case "texts":
                return {...Empty, texts: (await texts(url, clapId, query.values)).map(text => text ?? null)}
            case "parse":
                return {...Empty, value: (await use().parse(url, clapId, query.id, query.text)) ?? null}
            case "preset": {
                const state = await presetState(url, clapId, query.name)
                if (!isDefined(state)) {
                    const known = await presets(url, clapId)
                    return panic(new RangeError(`'${clapId}' has no preset '${query.name}'` + (known.length > 0
                        ? `. Presets: ${known.slice(0, 40).join(", ")}${known.length > 40 ? ", …" : ""}`
                        : " (it offers no presets the studio can read)")))
                }
                const parameters = (await describe(url, clapId, state)).map(toScript)
                WclapPresetMemory.remember(state, query.name)
                return {...Empty, parameters, state: new Int8Array(state.slice().buffer)}
            }
        }
    }
}
