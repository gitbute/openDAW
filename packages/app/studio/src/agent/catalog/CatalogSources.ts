import {isDefined} from "@opendaw/lib-std"
import {ScriptCompiler} from "@opendaw/studio-adapters"
import {CommunityAPI} from "@/opendaw-api/CommunityAPI"
import {CommunityScript} from "@/opendaw-api/CommunityIndex"
import type {IndexReader} from "@/opendaw-api/IndexReader"
import {WclapCatalog} from "@/opendaw-api/WclapCatalog"
import {WclapIndex} from "@/opendaw-api/WclapIndex"
import {WclapDescriber} from "@/service/WclapDescriber"
import {DeviceCatalog as BrowserCatalog} from "@/ui/browse/DeviceCatalog"
import {DeviceTags} from "@/ui/browse/DeviceTags"
import {ScriptCompilers} from "@/ui/devices/ScriptCompilers"
import {SpotlightCreate} from "@/ui/spotlight/SpotlightCreate"
import type {DeviceRole, WclapSource} from "./AssetCatalog"
import type {ResolverSources} from "./CatalogResolver"

// upstream's device browser sources (presets aside), shared by browse, openDAW.add and reference
export namespace CatalogSources {
    // scripting keys whose device browser key differs
    const BrowserKeys: Readonly<Record<string, string>> = {Composite: "AudioEffectComposite", StereoSplit: "StereoComposite"}

    export const tagsOf = (key: string): ReadonlyArray<string> => DeviceTags.of(BrowserKeys[key] ?? key)

    const roleOf = (kind: WclapDescriber.Kind): DeviceRole => kind === "note-effect" ? "midi-effect" : kind

    const plugin = (wclap: WclapIndex.Device): WclapSource => ({wclap, role: roleOf(WclapDescriber.kindOf(wclap.info))})

    export const publishedWclaps = async (reader: IndexReader): Promise<ReadonlyArray<WclapSource>> =>
        (await WclapCatalog.get().all(reader)).flatMap(WclapIndex.devices).map(plugin)

    export const wclaps = async (reader?: IndexReader): Promise<ReadonlyArray<WclapSource>> =>
        (await SpotlightCreate.wclaps(reader)).map(plugin)

    export const scripts = async (): Promise<ReadonlyArray<CommunityScript>> => (await CommunityAPI.get().scripts()).scripts

    export const soundfonts = (reader?: IndexReader): Promise<ReadonlyArray<BrowserCatalog.SoundfontSource>> =>
        BrowserCatalog.loadSoundfonts(reader)

    export const loadScript = async (script: CommunityScript): Promise<string> => {
        const source = await CommunityAPI.get().loadSource(script)
        if (script.target === "project") {return source}
        return ScriptCompiler.create(ScriptCompilers[SpotlightCreate.scriptConfigs[script.target]]).stripHeader(source)
    }

    const downloads = new Map<string, Promise<string>>()
    export const storeWclap: ResolverSources["storeWclap"] = wclap => {
        const {id} = wclap
        const pending = downloads.get(id)
        if (isDefined(pending)) {return pending}
        const download = SpotlightCreate.storeWclap(wclap, AbortSignal.timeout(60_000)).finally(() => downloads.delete(id))
        downloads.set(id, download)
        return download
    }

    export const resolver = (fetchPreset: ResolverSources["fetchPreset"]): ResolverSources => ({
        fetchPreset, soundfonts, wclaps, scripts, loadScript, storeWclap
    })
}
