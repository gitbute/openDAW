import {isDefined, Nullable, Optional, panic} from "@opendaw/lib-std"
import {WclapBundles} from "@opendaw/studio-core"
import {createWclapInspector, WclapInspector, WclapParamDescription, WclapParamStep} from "@opendaw/studio-core-wasm"
import type {ScriptWclapAnswer, ScriptWclapParameter, ScriptWclapQuery} from "@opendaw/studio-scripting"

export type WclapParameterView = { readonly text: string, readonly steps: ReadonlyArray<WclapParamStep> }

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
        if (holder.inspector === null) {holder.inspector = createWclapInspector(WclapBundles.fetch)}
        return holder.inspector
    }

    export const describe = (url: string, clapId: string, state?: Uint8Array): Promise<ReadonlyArray<WclapParamDescription>> =>
        use().describe(url, clapId, state)

    export const texts = (url: string, clapId: string, values: ReadonlyArray<{ id: number, value: number }>): Promise<ReadonlyArray<Optional<string>>> =>
        use().texts(url, clapId, values)

    export const presets = async (url: string, clapId: string): Promise<ReadonlyArray<string>> =>
        (await use().presets(url, clapId)).map(({name}) => name)

    // the texts of current values and the steps, by clap id, for parameter cards
    export const views = async (url: string, clapId: string, values: ReadonlyArray<{ id: number, value: number }>,
                                state?: Uint8Array): Promise<ReadonlyMap<number, WclapParameterView>> => {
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
                const loaded = await use().loadPreset(url, clapId, query.name)
                if (!isDefined(loaded)) {
                    const known = await presets(url, clapId)
                    return panic(new RangeError(`'${clapId}' has no preset '${query.name}'` +
                        (known.length > 0 ? `. Presets: ${known.join(", ")}` : " (it offers no presets the studio can read)")))
                }
                const views = new Map((await describe(url, clapId, loaded.state)).map(param => [param.id, param]))
                const parameters = loaded.params.map(param => toScript({
                    ...param, text: views.get(param.id)?.text ?? "", defaultText: "", steps: views.get(param.id)?.steps ?? []
                }))
                return {...Empty, parameters, state: new Int8Array(loaded.state.slice().buffer)}
            }
        }
    }
}
