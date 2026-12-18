import {isDefined, isNull, Optional, panic, tryCatch} from "@opendaw/lib-std"
import {AnyDevice, AnyWclapDevice, SoundParameter, StockAudioEffectKey} from "../Api"
import {Fields} from "./Fields"
import {Additions} from "./Additions"
import {Props} from "./Common"

export namespace SoundParameters {
    export const isStockAudioEffect = (key: string): key is StockAudioEffectKey =>
        key !== "Wclap" && Additions.stockRole(key) === "audio-effect"

    const describeError = (error: unknown): string => error instanceof Error ? error.message : String(error)

    const unknown = (warnings: Optional<Array<string>>, message: string): void => {
        if (!isDefined(warnings)) {return panic(message)}
        warnings.push(`${message} (skipped, the render ran without it)`)
    }

    const assignPath = (device: AnyDevice, path: string, value: SoundParameter["value"], subject: string,
                        warnings: Optional<Array<string>>): void => {
        const paths = Fields.paths(device)
        if (!paths.includes(path)) {
            return unknown(warnings, `${subject}.${path}: unknown property. Paths of ${device.key}: ${paths.join(", ")}`)
        }
        const segments = path.split(".")
        const last = segments.pop() ?? path
        const owner = segments.reduce<object>((target, segment) => Reflect.get(target, segment), device)
        const name = segments.length === 0 ? subject : `${subject} ${segments.join(".")}`
        const applied = tryCatch(() => Props.apply(owner, {[last]: value}, name))
        if (applied.status === "failure") {
            return panic(`${describeError(applied.error)}. Paths of ${device.key}: ${paths.join(", ")}`)
        }
    }

    export const applyParams = (device: AnyDevice, settings: ReadonlyArray<SoundParameter>, subject: string,
                                warnings?: Array<string>): void => {
        settings.forEach(({path, value: raw}) => {
            const value = isNull(raw) ? -Infinity : raw
            if (device.key !== "Apparat" && device.key !== "Werkstatt") {
                return assignPath(device, path, value, subject, warnings)
            }
            if (typeof value === "string") {return panic(`${subject} @param '${path}' needs a number, got '${value}'`)}
            const parameter = tryCatch(() => device.parameter(path))
            if (parameter.status === "failure") {return unknown(warnings, `${subject}: ${describeError(parameter.error)}`)}
            parameter.value.value = Number(value)
        })
    }

    export const applyWclapParams = async (device: AnyWclapDevice, settings: ReadonlyArray<SoundParameter>, subject: string,
                                           warnings?: Array<string>): Promise<void> => {
        await device.ready()
        const targets = new Map<number, string>()
        for (const {path, value} of settings) {
            const parameter = tryCatch(() => device.parameter(path))
            if (parameter.status === "failure") {
                unknown(warnings, `${subject}: ${describeError(parameter.error)}`)
                continue
            }
            const {id, path: resolved} = parameter.value
            const twin = targets.get(id)
            if (isDefined(twin)) {warnings?.push(`${subject}: '${twin}' and '${path}' both set '${resolved}', the last one wins`)}
            targets.set(id, path)
            if (typeof value === "string") {
                await parameter.value.setText(value)
            } else {
                parameter.value.value = isNull(value) ? -Infinity : Number(value)
            }
        }
    }
}
