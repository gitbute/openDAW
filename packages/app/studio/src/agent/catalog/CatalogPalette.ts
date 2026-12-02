import {int, TimeSpan} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {CommunityScript} from "@/opendaw-api/CommunityIndex"
import type {AssetSources, DeviceRole, WclapSource} from "./AssetCatalog"
import type {DeviceCatalog} from "./DeviceCatalog"

export type PaletteSources = Pick<AssetSources, "wclaps" | "scripts">

export type Palette = { readonly text: string, readonly complete: boolean }

// the instructions' device palette: stock devices plus every WebCLAP plugin and community device script
export namespace CatalogPalette {
    export const MaxDescription = 70
    export const Timeout = TimeSpan.seconds(12)

    const Hosts: Readonly<Record<string, string>> = {apparat: "Apparat", werkstatt: "Werkstatt", spielwerk: "Spielwerk"}
    const ScriptRoles: Readonly<Record<string, DeviceRole>> =
        {apparat: "instrument", werkstatt: "audio-effect", spielwerk: "midi-effect"}
    const Noise: ReadonlyArray<string> = ["stereo", "mono"]

    export const sentence = (text: string, limit: int = MaxDescription): string => {
        const first = (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text).replace(/\s+/g, " ").trim()
        return first.length > limit ? `${first.slice(0, limit - 3)}...` : first
    }

    const featuresOf = ({wclap: {info}}: WclapSource): string => info.features
        .filter(feature => !feature.startsWith("opendaw:") && !Noise.includes(feature.toLowerCase())).join(", ")

    // a bundle's description covers all its plugins, so plugins of a bundle are told apart by their features
    export const wclapLine = (source: WclapSource, bundleSize: int = 1): string => {
        const {wclap: {name, description, info: {clapId, vendor}}} = source
        const about = bundleSize === 1 && description.trim().length > 0 ? sentence(description) : featuresOf(source)
        return `  wclap:${clapId} ${name} (${vendor})${about.length > 0 ? `: ${about}` : ""}`
    }

    export const scriptLine = ({slug, name, description, tags, target}: CommunityScript): string => {
        const about = sentence(description)
        const tagged = about.length > 0 ? about : tags.join(", ")
        return `  community:${slug} ${name} (${Hosts[target]})${tagged.length > 0 ? `: ${tagged}` : ""}`
    }

    export const render = (stock: DeviceCatalog, wclaps: ReadonlyArray<WclapSource>,
                           scripts: ReadonlyArray<CommunityScript>, notes: ReadonlyArray<string>): string => {
        const bundles = new Map<string, int>()
        wclaps.forEach(({wclap: {id}}) => bundles.set(id, (bundles.get(id) ?? 0) + 1))
        const extra = (role: DeviceRole): ReadonlyArray<string> => {
            const plugins = wclaps.filter(source => source.role === role)
                .toSorted((left, right) => left.wclap.name.localeCompare(right.wclap.name))
                .map(source => wclapLine(source, bundles.get(source.wclap.id) ?? 1))
            const devices = scripts.filter(script => ScriptRoles[script.target] === role)
                .toSorted((left, right) => left.name.localeCompare(right.name)).map(scriptLine)
            return [
                ...(plugins.length > 0 ? [" WebCLAP plugins:", ...plugins] : []),
                ...(devices.length > 0 ? [" community device scripts:", ...devices] : [])
            ]
        }
        const text = stock.palette(extra)
        return notes.length > 0 ? `${text}\n${notes.join("\n")}` : text
    }

    const settle = async <T>(load: () => Promise<ReadonlyArray<T>>, what: string)
        : Promise<{ values: ReadonlyArray<T>, note: ReadonlyArray<string> }> => {
        const result = await Promises.tryCatch(Promises.timeout(load(), Timeout))
        return result.status === "resolved"
            ? {values: result.value, note: []}
            : {values: [], note: [`(${what} could not be loaded: ${String(result.error)}; list them with browse)`]}
    }

    export const load = async (stock: DeviceCatalog, sources: PaletteSources): Promise<Palette> => {
        const [wclaps, scripts] = await Promise.all([
            settle(sources.wclaps, "WebCLAP plugins"), settle(sources.scripts, "community device scripts")])
        const cloudMissing = wclaps.note.length === 0 && !wclaps.values.some(({wclap}) => !wclap.local)
        const scriptsMissing = scripts.note.length === 0 && scripts.values.length === 0
        const notes = [
            ...wclaps.note, ...(cloudMissing ? ["(the WebCLAP index did not load; list plugins with browse)"] : []),
            ...scripts.note, ...(scriptsMissing ? ["(the community script index did not load; list scripts with browse)"] : [])
        ]
        return {text: render(stock, wclaps.values, scripts.values, notes), complete: notes.length === 0}
    }
}
