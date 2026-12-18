import {SampleStorage, WclapStorage} from "@opendaw/studio-core"
import {WclapParameterAdapters} from "@opendaw/studio-adapters"
import {CommunitySampleAPI} from "@/community/CommunitySampleAPI"
import {CommunityIndex} from "@/opendaw-api/CommunityIndex"
import {OpenSampleAPI} from "@/opendaw-api/OpenSampleAPI"
import {OpenPresetAPI} from "@/opendaw-api/OpenPresetAPI"
import {Option} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {AgentTool} from "@/agent/AgentTool"
import {TubularCartridges} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"
import type {StudioService} from "@/service/StudioService"
import {ApiReference} from "./ApiReference"
import {DeviceCatalog} from "./DeviceCatalog"
import {AssetSources, StockDevice, WclapSource} from "./AssetCatalog"
import {CatalogDiscovery} from "./CatalogDiscovery"
import {CatalogTools} from "./CatalogTools"
import {CatalogCards, PluginDescription} from "./CatalogCards"
import {WclapInspection} from "./WclapInspection"
import {CatalogKnowledge} from "./CatalogKnowledge"
import {CatalogSources} from "./CatalogSources"
import {ScriptAssetHost} from "./ScriptAssetHost"
import {WclapPlugins} from "./WclapPlugins"

export namespace CatalogToolbox {

    const stock = (): ReadonlyArray<StockDevice> => devices().entries
        .filter(entry => entry.key !== "Wclap" && entry.key !== "WclapMidi")
        .map(entry => ({
            key: entry.key, role: entry.category, tags: CatalogSources.tagsOf(entry.key),
            description: entry.summary.length > 0 ? entry.summary : devices().describe(entry)
        }))

    const pluginCount = ({wclap}: WclapSource) => WclapInspection.presetCount(WclapStorage.urlOf(wclap.id), wclap.info.clapId)
    const discovery = CatalogDiscovery.create(stock, CatalogSources.publishedWclaps, reader => OpenPresetAPI.get().list(reader), pluginCount)
    export const {warmup, overview} = discovery

    export const sources = (service: StudioService): AssetSources => ({
        devices: stock, stockCount: discovery.stockCount, pluginCount,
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

    // an instance of its own (the bundle stored as openDAW.add stores it), else what the open project's engine reported
    const describePlugin = async (service: StudioService, {wclap}: WclapSource): Promise<Option<PluginDescription>> => {
        const {clapId} = wclap.info
        const inspected = await Promises.tryCatch(CatalogSources.storeWclap(wclap).then(async url => {
            const params = (await WclapInspection.describe(url, clapId))
                .filter(({flags}) => WclapParameterAdapters.isAutomatable(flags))
            const parameters = WclapPlugins.describe(params, new Map(params.map(param => [param.id, param])))
            return {parameters, presets: await WclapInspection.presets(url, clapId)}
        }))
        if (inspected.status === "resolved") {return Option.wrap(inspected.value)}
        const loaded = service.optProject.mapOr(project => WclapPlugins.parametersOf(project.boxGraph, clapId), [])
        console.warn("WebCLAP inspection unavailable", inspected.error)
        return loaded.length > 0 ? Option.wrap({parameters: loaded}) : Option.None
    }

    export const cards = (service: StudioService): CatalogCards => new CatalogCards({
        wclaps: CatalogSources.wclaps, scripts: CatalogSources.scripts, loadScript: CatalogSources.loadScript,
        describePlugin: source => describePlugin(service, source)
    }, CatalogKnowledge.Topics)

    export const reference = (): ApiReference => CatalogKnowledge.reference()
    export const devices = (): DeviceCatalog => CatalogKnowledge.devices()

    export const create = (service: StudioService): ReadonlyArray<AgentTool> => [
        CatalogTools.browse(sources(service)),
        CatalogTools.reference(devices(), cards(service), reference(), overview)
    ]
}
