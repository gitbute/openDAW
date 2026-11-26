import {Nullable, Option, tryCatch} from "@opendaw/lib-std"
import type {JsonValue} from "@opendaw/studio-codex"

export type AgentBackend = "codex" | "claude"

export type AgentThreads = {readonly codex?: string, readonly claude?: string}

export type AgentBackendStore = {
    load(): Option<AgentBackend>
    save(backend: AgentBackend): void
}

export namespace AgentBackend {
    export const Key = "agent-backend"
    export const all: ReadonlyArray<AgentBackend> = ["codex", "claude"]

    export const label = (backend: AgentBackend): string => backend === "codex" ? "Codex" : "Claude"

    export const is = (value: Nullable<JsonValue>): value is AgentBackend => value === "codex" || value === "claude"

    export const local: AgentBackendStore = {
        load: () => {
            const stored = tryCatch(() => localStorage.getItem(Key))
            return stored.status === "success" && is(stored.value) ? Option.wrap(stored.value) : Option.None
        },
        save: backend => {tryCatch(() => localStorage.setItem(Key, backend))}
    }

    export const memory = (initial: Option<AgentBackend> = Option.None): AgentBackendStore => {
        let current = initial
        return {load: () => current, save: backend => {current = Option.wrap(backend)}}
    }
}
