import {Optional} from "@opendaw/lib-std"

// The factory presets the agent loaded this session, by the plugin state they produced
export namespace WclapPresetMemory {
    const names = new Map<string, string>()

    const fingerprint = (state: ArrayLike<number>): string => {
        let hash = 0x811c9dc5
        for (let index = 0; index < state.length; index++) {hash = Math.imul(hash ^ (state[index] & 0xff), 0x01000193)}
        return `${state.length}:${(hash >>> 0).toString(16)}`
    }

    export const remember = (state: ArrayLike<number>, name: string): void => {
        if (state.length > 0) {names.set(fingerprint(state), name)}
    }

    // the preset whose state the plugin still holds, undefined once it changed (or for presets loaded elsewhere)
    export const nameOf = (state: ArrayLike<number>): Optional<string> =>
        state.length === 0 ? undefined : names.get(fingerprint(state))
}
