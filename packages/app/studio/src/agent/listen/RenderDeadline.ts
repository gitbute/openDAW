import {Errors, int, isDefined, Optional} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"

export namespace RenderDeadline {
    export const seconds = (audioSeconds: number): int => Math.ceil(60 + 6 * Math.max(0, audioSeconds))

    export const message = (limitSeconds: int): string =>
        `render did not finish within ${limitSeconds} s: a sample or plugin did not load; `
        + "check inspect_project for missing samples or failed WebCLAP devices, then render fewer bars or stems"

    // fails at the deadline or on the outer abort even when the render ignores its signal
    export const run = async <T>(limitSeconds: int, outer: Optional<AbortSignal>,
                                 render: (signal: AbortSignal) => Promise<T>): Promise<T> => {
        const controller = new AbortController()
        const signal = isDefined(outer) ? AbortSignal.any([outer, controller.signal]) : controller.signal
        const {promise: stopped, reject} = Promise.withResolvers<never>()
        const onAbort = (): void => reject(Errors.AbortError)
        signal.addEventListener("abort", onAbort, {once: true})
        const timer = setTimeout(() => {
            reject(new Error(message(limitSeconds)))
            controller.abort()
        }, limitSeconds * 1000)
        if (signal.aborted) {onAbort()}
        const result = await Promises.tryCatch(Promise.race([render(signal), stopped]))
        clearTimeout(timer)
        signal.removeEventListener("abort", onAbort)
        return result.status === "rejected" ? Promise.reject(result.error) : result.value
    }
}
