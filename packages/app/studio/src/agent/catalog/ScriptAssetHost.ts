import {Arrays, int, isDefined, Option, panic} from "@opendaw/lib-std"
import {PresetEntry, PresetStorage} from "@opendaw/studio-core"
import {ScriptAddition, ScriptHostProtocol, ScriptPreset} from "@opendaw/studio-scripting"
import {CommunityConnection} from "@/community/CommunityConnection"
import {CommunityPresetAPI} from "@/community/CommunityPresetAPI"
import {IndexReader} from "@/opendaw-api/IndexReader"
import {OpenPresetAPI} from "@/opendaw-api/OpenPresetAPI"
import type {StudioService} from "@/service/StudioService"
import {PresetApplication} from "@/ui/browse/PresetApplication"
import {TubularCartridge, TubularCartridges} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"
import {OdplugCatalog} from "./OdplugCatalog"
import {CatalogResolver} from "./CatalogResolver"
import {CatalogSources} from "./CatalogSources"
import {WclapInspection} from "./WclapInspection"

export type ScriptAssetProtocol = Pick<ScriptHostProtocol, "fetchPreset" | "fetchTubularVoice" | "fetchAddition" | "queryWclap">

export namespace ScriptAssetHost {
    export const presetEntries = async (service: StudioService, reader: IndexReader = IndexReader.Optional): Promise<ReadonlyArray<PresetEntry>> => {
        const connection = CommunityConnection.current.unwrapOrNull()
        const [stock, community] = await Promise.all([
            OpenPresetAPI.get().list(reader),
            reader.read("community presets", CommunityPresetAPI.get().index(connection), Arrays.empty()),
            reader.read("user presets", PresetStorage.readIndex(), Arrays.empty())
        ])
        if (CommunityPresetAPI.keyOf(connection) !== CommunityPresetAPI.keyOf(CommunityConnection.current.unwrapOrNull())) {
            return panic("Community connection changed while listing presets. Retry the request.")
        }
        return service.presets.presets(stock, community)
    }

    export const findCartridge = (cartridges: ReadonlyArray<TubularCartridge>, name: string): Option<TubularCartridge> => {
        const lower = name.trim().toLowerCase()
        return Option.wrap(cartridges.find(cartridge => cartridge.name.toLowerCase() === lower
            || cartridge.file.toLowerCase() === lower || cartridge.file.toLowerCase() === `${lower}.syx`))
    }

    export const findVoice = (cartridge: TubularCartridge, voice: int | string): Option<Uint8Array> => {
        if (typeof voice === "number") {return Option.wrap(cartridge.voices[voice]?.data)}
        const lower = voice.trim().toLowerCase()
        return Option.wrap(cartridge.voices.find(entry => entry.name.toLowerCase() === lower)?.data)
    }

    export const create = (service: StudioService): ScriptAssetProtocol => {
        const fetchPreset = async (uuid: string): Promise<ScriptPreset> => {
            const entry = (await presetEntries(service)).find(candidate => candidate.uuid === uuid)
            if (!isDefined(entry)) {return panic(`Unknown preset '${uuid}'`)}
            const buffer = await PresetApplication.loadBytes(entry.uuid, entry.source)
            return {uuid, name: entry.name, category: entry.category, buffer}
        }
        return {
            fetchPreset,
            fetchAddition: (id: string, preset?: string): Promise<ScriptAddition> => id.startsWith("odplug:")
                ? OdplugCatalog.resolve(id, preset) : CatalogResolver.resolve(CatalogSources.resolver(fetchPreset), id),
            queryWclap: WclapInspection.query,
            fetchTubularVoice: async (cartridge: string, voice: int | string): Promise<Uint8Array> => {
                const cartridges = await TubularCartridges.load()
                const found = findCartridge(cartridges, cartridge)
                    .unwrapOrElse(() => panic(`Unknown cartridge '${cartridge}'. Known: ${cartridges.map(entry => entry.name).join(", ")}`))
                return findVoice(found, voice).unwrapOrElse(() => panic(`Cartridge '${found.name}' has no voice '${voice}'`))
            }
        }
    }
}
