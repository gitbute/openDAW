import {Address, Box, PrimitiveField} from "@opendaw/lib-box"
import {Fields} from "@opendaw/studio-scripting"
import {Arrays, isDefined, panic} from "@opendaw/lib-std"
import {PluginCatalogue, PluginManifest, PluginPreset, PluginPresetFile} from "@opendaw/studio-adapters"
import {PluginLoader, PluginPresetFiles} from "@opendaw/studio-core"
import type {ScriptAddition} from "@opendaw/studio-scripting"
import {CommunityAPI} from "@/opendaw-api/CommunityAPI"
import type {CatalogEntry} from "./CatalogPage"
import {DeviceProbe} from "./DeviceProbe"

export namespace OdplugCatalog {
    export const installed = (): ReadonlyArray<PluginManifest> => PluginCatalogue.added

    export const community = async () => (await CommunityAPI.get().odplugs()).plugins

    export const find = (device: string): PluginManifest =>
        installed().find(plugin => "odplug:" + plugin.id === device)
            ?? panic(`Install '${device}' in the Studio device browser first, then browse again.`)

    const pathOf = ({group, name}: PluginPreset): string => isDefined(group) && group.length > 0 ? group + "/" + name : name

    const presets = async (plugin: PluginManifest): Promise<PluginPresetFile> => {
        if (!isDefined(plugin.presets)) {return {presets: Arrays.empty()}}
        await PluginLoader.load(plugin.id)
        return PluginPresetFiles.of(plugin.boxType).unwrap(`Unavailable odPlug bank for ${plugin.name}`)
    }

    export const bank = async (device: string) => {
        const plugin = find(device)
        const file = await presets(plugin)
        return {role: plugin.kind, names: file.presets.map(pathOf)}
    }

    export const resolve = async (device: string, path?: string): Promise<ScriptAddition> => {
        const plugin = find(device)
        const addition = {type: "odplug" as const, id: plugin.id, role: plugin.kind}
        if (!isDefined(path)) {return addition}
        const file = await presets(plugin)
        const matches = file.presets.filter(entry => pathOf(entry) === path)
        if (matches.length !== 1) {return panic(`Expected one preset '${path}' in ${plugin.name}, found ${matches.length}`)}
        return {...addition, file: {keep: file.keep, presets: matches}}
    }

    export const values = ({kind, key}: PluginManifest, box: Box, paths: ReadonlyArray<string>) => {
        const target = new DeviceProbe().create(kind, key).unwrap(`Cannot read ${key} through its schema`)
        return paths.flatMap(path => Fields.resolve(target, path)
            .flatMap(field => box.graph.findVertex(new Address(box.address.uuid, field.address.fieldKeys)))
            .mapOr(field => field instanceof PrimitiveField ? [{path, value: field.getValue()}] : [], []))
    }

    export const controls = (device: string): ReadonlyArray<CatalogEntry> => {
        const {kind, key} = find(device)
        const probe = new DeviceProbe()
        const target = probe.create(kind, key).unwrap(`Cannot inspect ${device} through its schema`)
        return probe.fields(target).map(({path, kind, range, unit, value}) => ({
            type: "entry", id: path, name: path, path, kind, range, unit, default: value, writable: true
        }))
    }
}
