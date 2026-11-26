import {Option} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {AgentToolbox} from "@opendaw/studio-codex"
import {TubularCartridges} from "@/ui/devices/instruments/TubularDeviceEditor/TubularCartridges"
import {SpotlightCreate} from "@/ui/spotlight/SpotlightCreate"
import type {StudioService} from "@/service/StudioService"
import {ApiReference} from "./ApiReference"
import {DeviceCatalog} from "./DeviceCatalog"
import {AssetSources, WclapSource} from "./AssetCatalog"
import {CatalogTools} from "./CatalogTools"
import {CatalogCards, PluginDescription} from "./CatalogCards"
import {WclapInspection} from "./WclapInspection"
import {CatalogKnowledge} from "./CatalogKnowledge"
import {CatalogSources} from "./CatalogSources"
import {ScriptAssetHost} from "./ScriptAssetHost"
import {WclapPlugins} from "./WclapPlugins"

export namespace CatalogToolbox {
    export const namespace = "catalog"

    const NotAutomatable = (1 << 2) | (1 << 3)

    export const sources = (service: StudioService): AssetSources => ({
        devices: () => devices().entries
            .filter(entry => entry.key !== "Wclap" && entry.key !== "WclapMidi")
            .map(entry => ({key: entry.key, role: entry.category, brief: devices().describe(entry), tags: CatalogSources.tagsOf(entry.key)})),
        presets: () => ScriptAssetHost.presetEntries(service),
        samples: () => service.sampleService.list(),
        soundfonts: CatalogSources.soundfonts,
        scripts: CatalogSources.scripts,
        wclaps: CatalogSources.wclaps,
        cartridges: () => TubularCartridges.get().load()
    })

    // an instance of its own (the bundle stored as openDAW.add stores it), else what the open project's engine reported
    const describePlugin = async (service: StudioService, {wclap}: WclapSource): Promise<Option<PluginDescription>> => {
        const {clapId} = wclap.info
        const inspected = await Promises.tryCatch(SpotlightCreate.storeWclap(wclap).then(async url => {
            const params = (await WclapInspection.describe(url, clapId)).filter(({flags}) => (flags & NotAutomatable) === 0)
            const parameters = WclapPlugins.describe(params, new Map(params.map(param => [param.id, param])))
            return {parameters, presets: await WclapInspection.presets(url, clapId)}
        }))
        if (inspected.status === "resolved") {return Option.wrap(inspected.value)}
        const loaded = service.optProject.mapOr(project => WclapPlugins.parametersOf(project.boxGraph, clapId), [])
        return loaded.length > 0 ? Option.wrap({parameters: loaded, presets: []}) : Option.None
    }

    export const cards = (service: StudioService): CatalogCards => new CatalogCards({
        wclaps: CatalogSources.wclaps, scripts: CatalogSources.scripts, loadScript: CatalogSources.loadScript,
        describePlugin: source => describePlugin(service, source)
    }, CatalogKnowledge.Topics)

    export const reference = (): ApiReference => CatalogKnowledge.reference()
    export const devices = (): DeviceCatalog => CatalogKnowledge.devices()

    export const create = (service: StudioService): AgentToolbox => ({
        namespace,
        description: "Read-only knowledge: scripting API reference, device and plugin cards, manual topics, and the " +
            "catalogue (stock devices, presets, WebCLAPs, community scripts, soundfonts, samples, DX7 cartridges) for scripts.",
        tools: [
            CatalogTools.browse(sources(service)),
            CatalogTools.deviceReference(devices(), cards(service)),
            CatalogTools.apiReference(reference())
        ]
    })
}
