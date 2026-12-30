import {Arrays, int, isAbsent, isDefined, Option, Provider, TimeSpan} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentJson, JsonObject} from "@/agent/AgentTool"
import {SoundPreviewSpec, SoundSpec} from "@/agent/sounds/SoundPreviewSpec"
import type {PresetEntry, PresetMeta} from "@opendaw/studio-core"
import type {OdplugCatalog} from "./OdplugCatalog"
import type {Sample} from "@opendaw/studio-adapters"
import type {CommunityScript, CommunityScriptTarget} from "@/opendaw-api/CommunityIndex"
import type {IndexReader} from "@/opendaw-api/IndexReader"
import type {SampleIndex, SampleIndexEntry, SampleIndexFolder} from "@/opendaw-api/SampleIndex"
import type {DeviceCatalog as BrowserCatalog} from "@/ui/browse/DeviceCatalog"
import type {SpotlightCreate} from "@/ui/spotlight/SpotlightCreate"
import {WclapIndex} from "@/opendaw-api/WclapIndex"
import type {TubularCartridge} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"
import {CatalogPage, CatalogPath} from "./CatalogPage"
import {CatalogResolver} from "./CatalogResolver"

export const AssetKinds = [
    "device", "instrument", "audio-effect", "midi-effect", "preset", "sample", "soundfont", "script", "wclap", "cartridge"
] as const
export type AssetKind = typeof AssetKinds[number]
export const AssetOrigins = ["stock", "webclap", "odplug", "community", "user"] as const
export type AssetOrigin = typeof AssetOrigins[number]
export type DeviceRole = "instrument" | "audio-effect" | "midi-effect"

export type StockDevice = {
    readonly key: string, readonly role: DeviceRole, readonly description: string, readonly tags: ReadonlyArray<string>
}

export type WclapSource = {readonly wclap: SpotlightCreate.Wclap, readonly role: DeviceRole}

type SampleOrigin = Exclude<AssetOrigin, "webclap" | "odplug">
const SampleOrigins: ReadonlyArray<SampleOrigin> = ["stock", "community", "user"]

export interface AssetSources {
    readonly odplugs?: Pick<typeof OdplugCatalog, "installed" | "community" | "bank">
    devices(): ReadonlyArray<StockDevice>
    presets(reader?: IndexReader): Promise<ReadonlyArray<PresetEntry>>
    readonly samples: {
        stock(): Promise<SampleIndex>
        community(): Promise<SampleIndex>
        user(): Promise<ReadonlyArray<Sample>>
    }
    pluginPresets(source: WclapSource): Promise<ReadonlyArray<string>>
    pluginCount?(source: WclapSource): Option<int>
    stockCount?(device: string): Option<int>
    soundfonts(reader?: IndexReader): Promise<ReadonlyArray<BrowserCatalog.SoundfontSource>>
    scripts(): Promise<ReadonlyArray<CommunityScript>>
    wclaps(reader?: IndexReader): Promise<ReadonlyArray<WclapSource>>
    cartridges(): Promise<ReadonlyArray<TubularCartridge>>
    readonly cartridgeCount?: int
}

export type BrowseRequest = {
    readonly kind?: AssetKind
    readonly source?: AssetOrigin
    readonly device?: string
    readonly folder?: string
    readonly cursor?: string
}

export namespace AssetCatalog {
    const NeedsContent = ["Apparat", "InstrumentComposite", "Playfield", "Nano", "Sampler", "Soundfont", "Wclap"]

    export const playable = (key: string): boolean =>
        !SoundPreviewSpec.UnsupportedInstruments.includes(key) && !NeedsContent.includes(key)

    export const sound = (device: string, preset?: string): JsonObject => ({
        sound: {device, params: Arrays.empty(), ...(isDefined(preset) ? {preset} : {})} satisfies Partial<SoundSpec>
    })

    const ScriptHosts: Readonly<Record<CommunityScriptTarget, string>> = {
        apparat: "Apparat", werkstatt: "Werkstatt", spielwerk: "Spielwerk", project: "project"
    }

    const tagsOf = (tags: ReadonlyArray<string> = []): JsonObject => tags.length > 0 ? {tags: tags.join(", ")} : {}

    // ScriptAssetHost resolves a preset UUID to the first library entry.
    export const distinctPresets = <T extends PresetMeta>(entries: ReadonlyArray<T>): ReadonlyArray<T> => {
        const seen = new Set<string>()
        return entries.filter(({uuid}) => !seen.has(uuid) && seen.add(uuid))
    }

    export const deviceOf = (entry: PresetMeta): string => {
        switch (entry.category) {
            case "audio-unit": return entry.instrument
            case "audio-effect-chain":
            case "midi-effect-chain": return "chains"
            default: return entry.device
        }
    }

    const presets = (entries: ReadonlyArray<PresetEntry>, {device, source, folder}: BrowseRequest): CatalogPage["items"] => {
        const library = entries.filter(entry => isAbsent(source) || entry.source === source)
        if (isAbsent(device)) {
            const counts = new Map<string, int>()
            for (const entry of library) {
                const key = deviceOf(entry)
                counts.set(key, (counts.get(key) ?? 0) + 1)
            }
            return Array.from(counts, ([device, count]) => ({type: "group", device, count}))
        }
        const selected = library.filter(entry => deviceOf(entry).toLowerCase() === device.toLowerCase())
        return CatalogPage.children(selected.map(entry => ({
            folder: entry.folder ?? "",
            entry: {
                type: "entry", id: `preset:${entry.uuid}`, name: entry.name, category: entry.category,
                source: entry.source, device: deviceOf(entry), description: entry.description, ...tagsOf(entry.tags),
                ...((entry.category === "instrument" || entry.category === "audio-unit")
                    && !SoundPreviewSpec.UnsupportedInstruments.includes(deviceOf(entry)) ? sound(`preset:${entry.uuid}`) : {})
            }
        })), folder)
    }

    const round = (value: number): number => Math.round(value * 100) / 100

    const samples = async (providers: AssetSources["samples"], source: SampleOrigin): Promise<ReadonlyArray<CatalogPath>> => {
        const paths = new Map<string, CatalogPath>()
        const add = ({uuid, name, bpm, duration}: SampleIndexEntry, folder: string): void => {
            if (duration <= 0 || paths.has(uuid)) {return}
            paths.set(uuid, {folder, entry: {
                type: "entry", id: `sample:${uuid}`, name, seconds: round(duration), ...sound(`sample:${uuid}`),
                ...(bpm > 0 ? {bpm: round(bpm)} : {})
            }})
        }
        if (source === "user") {
            for (const sample of await providers.user()) {
                if (sample.origin === "import" || sample.origin === "recording") {add(sample, "")}
            }
        } else {
            const collect = (folder: SampleIndexFolder, path: string): void => {
                folder.samples?.forEach(sample => add(sample, path))
                folder.folders?.forEach(child => collect(child, path + "/" + child.name))
            }
            const tree = await providers[source]()
            tree.folders.forEach(folder => collect(folder, folder.name))
        }
        return Array.from(paths.values())
    }

    const scans = new WeakMap<AssetSources["samples"][SampleOrigin], Promise<ReadonlyArray<CatalogPath>>>()
    const scan = (providers: AssetSources["samples"], source: SampleOrigin): Promise<ReadonlyArray<CatalogPath>> => {
        const provider = providers[source]
        const pending = scans.get(provider)
        if (isDefined(pending)) {return pending}
        const result = Promises.timeout(samples(providers, source), TimeSpan.seconds(3)).finally(() => scans.delete(provider))
        scans.set(provider, result)
        return result
    }

    const bank = (names: ReadonlyArray<string>, device: string, role: DeviceRole, folder?: string): CatalogPage["items"] =>
        CatalogPage.children(Array.from(new Set(names), preset => ({
            folder: CatalogPage.folderOf(preset),
            entry: {type: "entry", device, preset, ...(role === "instrument" ? sound(device, preset) : {})}
        })), folder)

    const wclapOrigin = ({wclap}: WclapSource): AssetOrigin => wclap.local ? "user" : "webclap"
    const fontOrigin = ({local}: BrowserCatalog.SoundfontSource): AssetOrigin => local ? "user" : "stock"

    export const browse = async (sources: AssetSources, request: BrowseRequest): Promise<CatalogPage> => {
        const {kind, source, device, folder} = request
        const unavailable: Array<string> = []
        const page = CatalogPage.paginate(request, unavailable)
        const report = async <T>(label: string, task: Promise<T>): Promise<Option<T>> => {
            const result = await Promises.tryCatch(task)
            if (result.status === "resolved") {return Option.wrap(result.value)}
            unavailable.push(`${label} (${AgentJson.errorMessage(result.error)})`)
            return Option.None
        }
        const invoke = async <T>(load: Provider<Promise<T>>): Promise<T> => load()
        const read = <T>(label: string, load: Provider<Promise<T>>, seconds: int = 3): Promise<Option<T>> =>
            report(label, Promises.timeout(invoke(load), TimeSpan.seconds(seconds)))
        const missing = new Set<IndexReader.Source>()
        const reader: IndexReader = {
            read: async (source, task, fallback) => {
                const result = await Promises.tryCatch(Promises.timeout(task, TimeSpan.seconds(2)))
                if (result.status === "resolved") {return result.value}
                if (!missing.has(source)) {
                    missing.add(source)
                    unavailable.push(`${source} (${AgentJson.errorMessage(result.error)})`)
                }
                return fallback
            }
        }
        const publishedMissing = (): boolean => missing.has("openDAW WebCLAP") || missing.has("Commons WebCLAP")
            || missing.has("community WebCLAP")
        const pluginsMissing = (): boolean => publishedMissing() || missing.has("local WebCLAP")
        const readPlugins = () => read("wclap", async () => CatalogResolver.wclapsById(await sources.wclaps(reader)))
        const presetsMissing = (): boolean => missing.has("stock presets") || missing.has("dev presets")
            || missing.has("community presets") || missing.has("user presets")
        const readLibrary = () => read("preset", async () => distinctPresets(await sources.presets(reader)))
        const readFonts = () => read("soundfont", () => sources.soundfonts(reader))
        const invalidSource = (): never => {throw new Error(`Invalid source '${source}' for ${kind}`)}
        if (isDefined(device) && kind !== "preset") {throw new Error("Specify kind=preset with device")}
        if (isDefined(folder) && !(kind === "preset" && isDefined(device) || kind === "sample" && isDefined(source))) {
            throw new Error("Specify a preset device or sample source with folder")
        }
        const added = sources.odplugs?.installed() ?? Arrays.empty()
        if (source === "odplug" && (kind === "soundfont" || kind === "wclap")) {return invalidSource()}
        if (isAbsent(kind)) {
            if (isDefined(source)) {throw new Error("Specify kind with source")}
            const stock = sources.devices()
            const [plugins, library, scripts, fonts] = await Promise.all([
                readPlugins(), readLibrary(), read("script", sources.scripts), readFonts()
            ])
            const counts: Partial<Record<AssetKind, int>> = {cartridge: sources.cartridgeCount}
            plugins.ifSome(index => {
                if (pluginsMissing()) {return}
                const entries = Array.from(index.values())
                counts.wclap = entries.length
                counts.device = stock.length + entries.length + added.length
                for (const role of ["instrument", "audio-effect", "midi-effect"] as const) {
                    counts[role] = added.filter(plugin => plugin.kind === role).length
                        + stock.filter(entry => entry.role === role).length + entries.filter(entry => entry.role === role).length
                }
            })
            if (!presetsMissing()) {library.ifSome(entries => {counts.preset = entries.length})}
            scripts.ifSome(entries => {counts.script = entries.length})
            if (!missing.has("local soundfonts") && !missing.has("stock soundfonts")) {
                fonts.ifSome(entries => {counts.soundfont = entries.length})
            }
            return page(AssetKinds.map(kind => ({type: "group", kind, count: counts[kind]})))
        }
        switch (kind) {
            case "sample": {
                if (source === "webclap" || source === "odplug") {return invalidSource()}
                const load = (origin: SampleOrigin) => report(origin + " samples", scan(sources.samples, origin))
                if (isDefined(source)) {
                    const paths = await load(source)
                    return page(paths.mapOr(entries => CatalogPage.children(entries, folder), Arrays.empty()))
                }
                const groups = await Promise.all(SampleOrigins.map(async source => {
                    const paths = await load(source)
                    return {type: "group" as const, source, count: paths.map(entries => entries.length).unwrapOrUndefined()}
                }))
                return page(groups)
            }
            case "preset": {
                if (isDefined(device) && device.startsWith("odplug:")) {
                    if (isDefined(source) && source !== "odplug") {return invalidSource()}
                    if (isAbsent(sources.odplugs)) {throw new Error("No odPlug provider available")}
                    const {names, role} = await sources.odplugs.bank(device)
                    return page(bank(names, device, role, folder))
                }
                if (source === "odplug") {throw new Error("Specify the odPlug device for its preset bank")}
                if (isDefined(device) && device.startsWith("wclap:")) {
                    const plugins = await readPlugins()
                    if (plugins.isEmpty()) {return page([])}
                    const plugin = plugins.unwrap("wclaps").get(device.slice("wclap:".length))
                    if (isAbsent(plugin)) {
                        if (pluginsMissing()) {return page([])}
                        throw new Error("Unknown WebCLAP device " + device)
                    }
                    if (isDefined(source) && source !== wclapOrigin(plugin)) {
                        if (source === "webclap" && publishedMissing()) {return page([])}
                        return invalidSource()
                    }
                    const names = await read(device, () => sources.pluginPresets(plugin), 40)
                    return page(names.mapOr(entries => bank(entries, device, plugin.role, folder), Arrays.empty()))
                }
                if (source === "webclap") {return invalidSource()}
                const library = await readLibrary()
                return page(library.mapOr(entries => presets(entries, request), Arrays.empty()))
            }
            case "script": {
                if (isDefined(source) && source !== "community") {return invalidSource()}
                const scripts = await read("script", sources.scripts)
                return page(scripts.unwrapOrElse(Arrays.empty()).map(({slug, name, description, author, tags, target}) => ({
                    type: "entry", id: `community:${slug}`, name, description, author: author.name,
                    device: ScriptHosts[target], ...tagsOf(tags), ...(target === "apparat" ? sound(`community:${slug}`) : {})
                })))
            }
            case "cartridge": {
                if (isDefined(source) && source !== "stock") {return invalidSource()}
                const cartridges = await read("cartridge", sources.cartridges)
                return page(cartridges.unwrapOrElse(Arrays.empty()).map(({name, author, voices}) => ({
                    type: "entry", id: `cartridge:${name}`, name, cartridge: name, author,
                    voices: voices.map((voice, index) => `${index}:${voice.name}`).join(", ")
                })))
            }
            case "soundfont": {
                if (source === "community" || source === "webclap") {return invalidSource()}
                const fonts = await readFonts()
                if (fonts.isEmpty()) {return page([])}
                const entries = fonts.unwrap("soundfonts")
                if (isAbsent(source)) {
                    return page((["stock", "user"] as const).map(source => ({
                        type: "group", source,
                        count: missing.has(source === "stock" ? "stock soundfonts" : "local soundfonts")
                            ? undefined : entries.filter(font => fontOrigin(font) === source).length
                    })))
                }
                return page(entries.filter(font => fontOrigin(font) === source).map(({soundfont: {uuid, name, size}}) => ({
                    type: "entry", id: `soundfont:${uuid}`, name, sizeKb: Math.round(size / 1024), ...sound(`soundfont:${uuid}`)
                })))
            }
            default: {
                const installed = added.filter(plugin => kind === "device" || plugin.kind === kind)
                if (source === "odplug") {
                    const published = isDefined(sources.odplugs) ? await read("community odPlugs", sources.odplugs.community) : Option.None
                    return page([
                        ...installed.map(plugin => {
                            const {id, name, kind: role, description, brief, tags, version} = plugin
                            const device = "odplug:" + id
                            return {
                                type: "entry" as const, id: device, name, role, version: version ?? "", installed: true,
                                description: description || brief, ...tagsOf(tags), bank: isDefined(plugin.presets),
                                ...(role === "instrument" && plugin.schema?.tags?.content !== "audio" ? sound(device) : {})
                            }
                        }),
                        ...published.unwrapOrElse(Arrays.empty()).filter(entry => (kind === "device" || entry.kind === kind)
                            && !added.some(plugin => plugin.id === entry.id)).map(({id, name, kind, version, description, vendor}) => ({
                            type: "entry" as const, id: "odplug:" + id, name, role: kind, version, description, vendor,
                            installed: false, action: "Install in the Studio device browser first."
                        }))
                    ])
                }
                if (source === "community" || (source === "stock" && kind === "wclap")) {return invalidSource()}
                const stock = kind === "wclap" || source === "user" || source === "webclap"
                    ? Arrays.empty<StockDevice>()
                    : sources.devices().filter(entry => kind === "device" || entry.role === kind)
                if (source === "stock") {
                    return page(stock.map(({key, description, tags, role}) => ({
                        type: "entry", id: `stock:${key}`, name: key, description, ...tagsOf(tags),
                        presetCount: sources.stockCount?.(key).unwrapOrUndefined() ?? "unknown",
                        ...(role === "instrument" && playable(key) ? sound(`stock:${key}`) : {}),
                        ...(kind === "device" ? {role} : {})
                    })))
                }
                const plugins = (await readPlugins())
                    .map<ReadonlyArray<WclapSource>>(index => Array.from(index.values()).filter(entry =>
                        kind === "wclap" || kind === "device" || entry.role === kind))
                if (isAbsent(source)) {
                    return page([
                        ...(kind === "wclap" ? [] : [{type: "group" as const, source: "stock" as const, count: stock.length}]),
                        ...(kind === "wclap" || isAbsent(sources.odplugs) ? [] :
                            [{type: "group" as const, source: "odplug" as const, installed: installed.length}]),
                        ...(["webclap", "user"] as const).map(source => ({
                            type: "group" as const, source,
                            count: (source === "webclap" ? publishedMissing() : missing.has("local WebCLAP"))
                                ? undefined : plugins.map(entries => entries.filter(plugin =>
                                    wclapOrigin(plugin) === source).length).unwrapOrUndefined()
                        }))
                    ])
                }
                return page(plugins.unwrapOrElse(Arrays.empty()).filter(plugin => wclapOrigin(plugin) === source)
                    .map(plugin => {
                        const {wclap: {name, description, info}, role} = plugin
                        const id = `wclap:${info.clapId}`
                        return {
                            type: "entry" as const, id, name, description: description.length > 0 ? description : info.description, vendor: info.vendor,
                            presetCount: sources.pluginCount?.(plugin).unwrapOrUndefined() ?? "unknown",
                            ...(role === "instrument" ? sound(id) : {}),
                            ...tagsOf(WclapIndex.tagsOf(info)), ...(kind === "device" || kind === "wclap" ? {role} : {})
                        }
                    }))
            }
        }
    }
}
