import type {AgentToolbox} from "@opendaw/studio-codex"
import {TubularCartridges} from "@/ui/devices/instruments/TubularDeviceEditor/TubularCartridges"
import type {StudioService} from "@/service/StudioService"
import {ApiReference} from "./ApiReference"
import {DeviceCatalog} from "./DeviceCatalog"
import {AssetSources} from "./AssetCatalog"
import {CatalogTools} from "./CatalogTools"
import {CatalogCards} from "./CatalogCards"
import {CatalogKnowledge} from "./CatalogKnowledge"
import {CatalogSources} from "./CatalogSources"
import {ScriptAssetHost} from "./ScriptAssetHost"
import {WclapPlugins} from "./WclapPlugins"

export namespace CatalogToolbox {
    export const namespace = "catalog"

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

    export const cards = (service: StudioService): CatalogCards => new CatalogCards({
        wclaps: CatalogSources.wclaps, scripts: CatalogSources.scripts, loadScript: CatalogSources.loadScript,
        loadedParameters: clapId => service.optProject.mapOr(project => WclapPlugins.parametersOf(project.boxGraph, clapId), [])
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
