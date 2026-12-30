import {SampleStorage, WclapStorage} from "@opendaw/studio-core"
import {WclapParameterAdapters} from "@opendaw/studio-adapters"
import {CommunitySampleAPI} from "@/community/CommunitySampleAPI"
import {CommunityIndex} from "@/opendaw-api/CommunityIndex"
import {OpenSampleAPI} from "@/opendaw-api/OpenSampleAPI"
import {OpenPresetAPI} from "@/opendaw-api/OpenPresetAPI"
import {isDefined, Option} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {CatalogControls} from "./CatalogControls"
import {TubularCartridges} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"
import type {StudioService} from "@/service/StudioService"
import {AssetCatalog, AssetSources, StockDevice, WclapSource} from "./AssetCatalog"
import {OdplugCatalog} from "./OdplugCatalog"
import {CatalogDiscovery} from "./CatalogDiscovery"
import {GetStudioDocs} from "./GetStudioDocs"
import {CatalogCards, PluginDescription} from "./CatalogCards"
import {WclapInspection} from "./WclapInspection"
import {CatalogKnowledge} from "./CatalogKnowledge"
import {CatalogSources} from "./CatalogSources"
import {ScriptAssetHost} from "./ScriptAssetHost"
import {WclapPlugins} from "./WclapPlugins"

export namespace CatalogToolbox {

    const stock = (): ReadonlyArray<StockDevice> => CatalogKnowledge.devices().entries
        .filter(entry => entry.key !== "Wclap" && entry.key !== "WclapMidi")
        .map(entry => ({
            key: entry.key, role: entry.category, tags: CatalogSources.tagsOf(entry.key),
            description: entry.summary.length > 0 ? entry.summary : CatalogKnowledge.devices().describe(entry)
        }))

    const pluginCount = ({wclap}: WclapSource) => WclapInspection.presetCount(WclapStorage.urlOf(wclap.id), wclap.info.clapId)
    const discovery = CatalogDiscovery.create(stock, CatalogSources.publishedWclaps, reader => OpenPresetAPI.get().list(reader), pluginCount)
    export const {warmup} = discovery
    export const overview = () => ({
        ...discovery.overview(),
        odplug: OdplugCatalog.installed().filter(plugin =>
            plugin.kind === "instrument" && plugin.schema?.tags?.content !== "audio").slice(0, 6)
            .map(({id, name, brief, presets}) => ({
                id: "odplug:" + id, name, description: brief, bank: isDefined(presets), ...AssetCatalog.sound("odplug:" + id)
            }))
    })

    const sources = (service: StudioService): AssetSources => ({
        odplugs: OdplugCatalog, devices: stock, stockCount: discovery.stockCount, pluginCount,
        presets: reader => ScriptAssetHost.presetEntries(service, reader),
        samples: {
            stock: () => OpenSampleAPI.get().tree(),
            community: () => CommunitySampleAPI.get().tree(),
            user: () => SampleStorage.get().list()
        },
        pluginPresets: async ({wclap}) => WclapInspection.presets(await CatalogSources.storeWclap(wclap), wclap.info.clapId),
        soundfonts: CatalogSources.soundfonts,
        scripts: async () => {
            const scripts = await CatalogSources.scripts()
            if (scripts === CommunityIndex.EmptyScripts.scripts) {throw new Error("community index unavailable")}
            return scripts
        },
        wclaps: CatalogSources.wclaps,
        cartridges: TubularCartridges.load,
        get cartridgeCount() {return TubularCartridges.loaded().map(entries => entries.length).unwrapOrUndefined()}
    })

    const inspectParameters = async (url: string, clapId: string) =>
        (await WclapInspection.describe(url, clapId)).filter(({flags}) => WclapParameterAdapters.isAutomatable(flags))

    // an instance of its own (the bundle stored as openDAW.add stores it), else what the open project's engine reported
    const describePlugin = async (service: StudioService, {wclap}: WclapSource): Promise<Option<PluginDescription>> => {
        const {clapId} = wclap.info
        const inspected = await Promises.tryCatch(CatalogSources.storeWclap(wclap).then(async url => {
            const params = await inspectParameters(url, clapId)
            const parameters = WclapPlugins.describe(params, new Map(params.map(param => [param.id, param])))
            return {parameters, presets: await WclapInspection.presets(url, clapId)}
        }))
        if (inspected.status === "resolved") {return Option.wrap(inspected.value)}
        const loaded = service.optProject.mapOr(project => WclapPlugins.parametersOf(project.boxGraph, clapId), [])
        console.warn("WebCLAP inspection unavailable", inspected.error)
        return loaded.length > 0 ? Option.wrap({parameters: loaded}) : Option.None
    }

    const cards = (service: StudioService): CatalogCards => new CatalogCards({
        wclaps: CatalogSources.wclaps, scripts: CatalogSources.scripts, loadScript: CatalogSources.loadScript,
        describePlugin: source => describePlugin(service, source)
    }, CatalogKnowledge.Topics)

    export const create = (service: StudioService) => ({
        sources: sources(service), overview,
        controls: {
            odplugs: OdplugCatalog, devices: CatalogKnowledge.devices(),
            wclaps: CatalogSources.wclaps,
            parameters: async ({wclap}) => inspectParameters(await CatalogSources.storeWclap(wclap), wclap.info.clapId)
        } satisfies CatalogControls.Sources,
        legacyDocs: () => GetStudioDocs.create(CatalogKnowledge.devices(), cards(service), CatalogKnowledge.reference(), overview)
    })
}
