import {isAbsent, isDefined, Optional} from "@opendaw/lib-std"
import type {WclapParamDescription} from "@opendaw/studio-core-wasm"
import type {JsonObject} from "@/agent/AgentTool"
import type {AssetSources, WclapSource} from "./AssetCatalog"
import type {OdplugCatalog} from "./OdplugCatalog"
import type {DeviceCatalog} from "./DeviceCatalog"
import {CatalogPage} from "./CatalogPage"
import {CatalogResolver} from "./CatalogResolver"
import {WclapPlugins} from "./WclapPlugins"

export namespace CatalogControls {
    export const BatchSize = 4

    export interface Sources extends Pick<AssetSources, "wclaps"> {
        readonly odplugs?: Pick<typeof OdplugCatalog, "controls">
        readonly devices: DeviceCatalog
        parameters(source: WclapSource): Promise<ReadonlyArray<WclapParamDescription>>
    }

    const plugin = async (sources: Sources, device: string, module: Optional<string>, cursor: Optional<string>): Promise<JsonObject> => {
        const paginate = CatalogPage.paginate({device: `controls:${device}`, folder: module, cursor}, [])
        const source = await CatalogResolver.findWclap(sources, device.slice("wclap:".length))
        if (source.isEmpty()) {throw new Error(`Unknown plugin ${device}. Browse instruments or effects for IDs.`)}
        const parameters = await sources.parameters(source.unwrap("plugin"))
        const paths = WclapPlugins.paths(parameters)
        const modules = new Map<string, number>()
        const selected = parameters.flatMap((parameter, index) => {
            const path = paths[index]
            if (WclapPlugins.isPlaceholder(path)) {return []}
            const group = parameter.module.trim()
            modules.set(group, (modules.get(group) ?? 0) + 1)
            return isDefined(module) && module !== group ? [] : [{parameter, path}]
        })
        if (isAbsent(module) && modules.size > 1) {
            if (isDefined(cursor)) {throw new Error(CatalogPage.CursorError)}
            return {device, modules: Array.from(modules, ([module, count]) => ({module, count}))}
        }
        if (isDefined(module) && !modules.has(module)) {
            throw new Error(`Unknown module '${module}'. Repeat controls without module or cursor to list modules.`)
        }
        const page = paginate(selected.map(({path, parameter}) => ({
            type: "entry", id: String(parameter.id), name: parameter.name, path, writable: true,
            min: parameter.min, max: parameter.max, default: parameter.defaultValue,
            defaultText: parameter.defaultText, kind: WclapPlugins.kindOf(parameter.flags),
            ...(parameter.steps.length > 0 ? {steps: parameter.steps} : {})
        })))
        return {
            device, ...page,
            usage: "Writable plugin paths. Keep sound.preset and set params:[{path,value}] with a native number or plugin text. " +
                "Values here are defaults. Use inspect_project with focus for current values."
        }
    }

    export const list = async (sources: Sources, args: JsonObject): Promise<JsonObject> => {
        const {controls, module, cursor} = args
        if (Object.keys(args).some(key => !["controls", "module", "cursor"].includes(key))) {
            throw new Error("Use controls with only module or cursor. Browse presets and samples separately.")
        }
        if (!Array.isArray(controls) || controls.length < 1 || controls.length > BatchSize ||
            !controls.every((id: unknown): id is string => typeof id === "string" && id.trim().length > 0)) {
            throw new Error("controls takes one WebCLAP ID or up to four stock device IDs")
        }
        if (Object.hasOwn(args, "module") && typeof module !== "string") {throw new Error("module must be a WebCLAP module name")}
        if (Object.hasOwn(args, "cursor") && (typeof cursor !== "string" || cursor.length === 0)) {throw new Error(CatalogPage.CursorError)}
        if (controls.some(id => id.startsWith("odplug:"))) {
            if (controls.length !== 1 || isDefined(module)) {throw new Error("Request one odPlug without module")}
            if (isAbsent(sources.odplugs)) {throw new Error("No odPlug provider available")}
            const device = controls[0]
            const paginate = CatalogPage.paginate({device: "controls:" + device, cursor: typeof cursor === "string" ? cursor : undefined}, [])
            return {device, ...paginate(sources.odplugs.controls(device))}
        }
        if (controls.some(id => id.startsWith("wclap:"))) {
            if (controls.length > 1) {throw new Error("Request one WebCLAP plugin at a time")}
            return plugin(sources, controls[0], typeof module === "string" ? module : undefined,
                typeof cursor === "string" ? cursor : undefined)
        }
        if (isDefined(module) || isDefined(cursor)) {throw new Error("Only WebCLAP controls accept module or cursor")}
        const items = controls.map(id => {
            const entry = sources.devices.find(id.replace(/^stock:/, ""))
            if (entry.isEmpty()) {throw new Error(`Unknown stock device '${id}'. Browse instruments or effects for IDs.`)}
            return sources.devices.controls(entry.unwrap("stock device"))
        })
        return {items}
    }
}
