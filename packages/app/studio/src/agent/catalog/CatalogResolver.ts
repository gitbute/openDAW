import {isAbsent, isDefined, Option, panic} from "@opendaw/lib-std"
import type {ScriptAddition, ScriptPreset} from "@opendaw/studio-scripting"
import type {CommunityScript} from "@/opendaw-api/CommunityIndex"
import type {DeviceCatalog as BrowserCatalog} from "@/ui/browse/DeviceCatalog"
import type {SpotlightCreate} from "@/ui/spotlight/SpotlightCreate"
import type {WclapSource} from "./AssetCatalog"

export interface ResolverSources {
    fetchPreset(uuid: string): Promise<ScriptPreset>
    soundfonts(): Promise<ReadonlyArray<BrowserCatalog.SoundfontSource>>
    wclaps(): Promise<ReadonlyArray<WclapSource>>
    storeWclap(wclap: SpotlightCreate.Wclap): Promise<string>
    scripts(): Promise<ReadonlyArray<CommunityScript>>
    // the script's user code, the studio's header stripped
    loadScript(script: CommunityScript): Promise<string>
}

const ScriptDevices = {apparat: "Apparat", werkstatt: "Werkstatt", spielwerk: "Spielwerk"} as const

// resolves the catalogue ids browse hands out into what openDAW.add needs inside the script worker
export namespace CatalogResolver {
    // Published order is authoritative. Local directory order can change between scans.
    export const wclapsById = (entries: ReadonlyArray<WclapSource>): ReadonlyMap<string, WclapSource> => {
        const byId = new Map<string, WclapSource>()
        for (const entry of entries) {
            const {id, local, info: {clapId}} = entry.wclap
            const previous = byId.get(clapId)
            if (isAbsent(previous) || (previous.wclap.local && (!local || id < previous.wclap.id))) {
                byId.set(clapId, entry)
            }
        }
        return byId
    }

    export const findWclap = async (sources: Pick<ResolverSources, "wclaps">, clapId: string): Promise<Option<WclapSource>> =>
        Option.wrap(wclapsById(await sources.wclaps()).get(clapId))

    export const findScript = async (sources: Pick<ResolverSources, "scripts">, slug: string): Promise<Option<CommunityScript>> =>
        Option.wrap((await sources.scripts()).find(script => script.slug === slug || script.uuid === slug))

    export const resolve = async (sources: ResolverSources, id: string): Promise<ScriptAddition> => {
        const separator = id.indexOf(":")
        const prefix = separator < 0 ? "" : id.slice(0, separator)
        const key = id.slice(separator + 1).trim()
        switch (prefix) {
            case "preset":
                return {type: "preset", preset: await sources.fetchPreset(key)}
            case "soundfont": {
                const found = (await sources.soundfonts()).find(({soundfont}) => soundfont.uuid === key)
                if (!isDefined(found)) {return panic(`Unknown soundfont '${id}'`)}
                return {type: "soundfont", uuid: found.soundfont.uuid, name: found.soundfont.name}
            }
            case "wclap": {
                const {wclap, role} = (await findWclap(sources, key)).unwrapOrElse(() => panic(`Unknown WebCLAP '${id}'`))
                const url = await sources.storeWclap(wclap)
                return {type: "wclap", role, url, clapId: wclap.info.clapId, name: wclap.name}
            }
            case "community": {
                const script = (await findScript(sources, key)).unwrapOrElse(() => panic(`Unknown community script '${id}'`))
                if (script.target === "project") {
                    return panic(`'${id}' is a project script (it edits a whole project), not a device, so it cannot be added. ` +
                        "Read it with get_studio_docs and write the equivalent in edit_project")
                }
                return {type: "script", device: ScriptDevices[script.target], code: await sources.loadScript(script), name: script.name}
            }
            default:
                return panic(`Cannot add '${id}': expected a preset:, soundfont:, wclap: or community: id`)
        }
    }
}
