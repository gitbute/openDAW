import {Errors, int, isDefined, Optional, Procedure} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {RenderResource} from "@opendaw/studio-core"

export namespace RenderDeadline {
    export type Render<T> = (signal: AbortSignal, observe: Procedure<RenderResource>) => Promise<T>
    export const seconds = (audioSeconds: number): int => Math.min(45, Math.ceil(10 + Math.max(0, audioSeconds)))

    export const run = async <T>(limitSeconds: int, outer: Optional<AbortSignal>, render: Render<T>): Promise<T> => {
        if (outer?.aborted) {return Promise.reject(Errors.AbortError)}
        const controller = new AbortController()
        const {signal} = controller
        const {promise: stopped, reject} = Promise.withResolvers<never>()
        const fail = (reason: unknown): void => {
            reject(reason)
            controller.abort()
        }
        const onAbort = (): void => fail(Errors.AbortError)
        outer?.addEventListener("abort", onAbort, {once: true})
        const pending = new Set<RenderResource>()
        const names = (): string => Array.from(new Set(Array.from(pending, entry => entry.name))).slice(0, 6).join(", ")
        const timeout = setTimeout(() => fail(new Error("render did not finish within " + limitSeconds + " s"
            + (pending.size > 0 ? ". Still loading " + names() : ". Try fewer bars or stems."))), limitSeconds * 1000)
        const idle: {timer?: ReturnType<typeof setTimeout>} = {}
        const progress = (): void => {
            if (isDefined(idle.timer)) {clearTimeout(idle.timer)}
            if (pending.size > 0 && !signal.aborted) {
                idle.timer = setTimeout(() => fail(new Error("Render stalled for 8 s waiting for " + names())), 8_000)
            }
        }
        const observe = (entry: RenderResource): void => {
            if (signal.aborted) {return}
            pending.add(entry)
            if (pending.size === 1) {progress()}
            entry.loading.then(() => {
                if (pending.delete(entry)) {progress()}
            }, error => {
                if (pending.delete(entry)) {fail(new Error("Could not load " + entry.name + ". " + String(error)))}
            })
        }
        const result = await Promises.tryCatch(Promise.race([Promise.resolve().then(() => render(signal, observe)), stopped]))
        pending.clear()
        progress()
        clearTimeout(timeout)
        outer?.removeEventListener("abort", onAbort)
        return result.status === "rejected" ? Promise.reject(result.error) : result.value
    }
}
