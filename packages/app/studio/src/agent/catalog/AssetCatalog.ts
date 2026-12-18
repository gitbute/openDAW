import {int, isDefined, Optional, Provider, TimeSpan} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {JsonObject} from "@/agent/AgentTool"
import type {PresetEntry} from "@opendaw/studio-core"
import type {Sample} from "@opendaw/studio-adapters"
import type {CommunityScript, CommunityScriptTarget} from "@/opendaw-api/CommunityIndex"
import type {DeviceCatalog as BrowserCatalog} from "@/ui/browse/DeviceCatalog"
import type {SpotlightCreate} from "@/ui/spotlight/SpotlightCreate"
import {WclapIndex} from "@/opendaw-api/WclapIndex"
import type {TubularCartridge} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"

export type AssetKind =
    "device" | "instrument" | "audio-effect" | "midi-effect" | "preset" | "sample" | "soundfont" | "script" | "wclap" | "cartridge"

export const AssetKinds: ReadonlyArray<AssetKind> =
    ["device", "instrument", "audio-effect", "midi-effect", "preset", "sample", "soundfont", "script", "wclap", "cartridge"]

export type AssetOrigin = "stock" | "webclap" | "community" | "user"

export const AssetOrigins: ReadonlyArray<AssetOrigin> = ["stock", "webclap", "community", "user"]

export type DeviceRole = "instrument" | "audio-effect" | "midi-effect"

export type StockDevice = {
    readonly key: string, readonly role: DeviceRole, readonly brief: string, readonly tags: ReadonlyArray<string>
}

export type WclapSource = { readonly wclap: SpotlightCreate.Wclap, readonly role: DeviceRole }

type SampleProvider = Provider<Promise<ReadonlyArray<Sample>>>
type SampleOrigin = Exclude<AssetOrigin, "webclap">
const SampleOrigins: ReadonlyArray<SampleOrigin> = ["stock", "community", "user"]

export interface AssetSources {
    devices(): ReadonlyArray<StockDevice>
    presets(): Promise<ReadonlyArray<PresetEntry>>
    readonly samples: Readonly<Record<SampleOrigin, SampleProvider>>
    pluginPresets(source: WclapSource): Promise<ReadonlyArray<string>>
    soundfonts(): Promise<ReadonlyArray<BrowserCatalog.SoundfontSource>>
    scripts(): Promise<ReadonlyArray<CommunityScript>>
    wclaps(): Promise<ReadonlyArray<WclapSource>>
    cartridges(): Promise<ReadonlyArray<TubularCartridge>>
}

export type BrowseRequest = {
    readonly kind?: AssetKind
    readonly source?: AssetOrigin
    readonly query?: string
    readonly tags?: ReadonlyArray<string>
    readonly device?: string
    readonly limit?: int
    readonly offset?: int
}

type Group = "stock" | "preset" | "wclap" | "script" | "soundfont" | "sample" | "cartridge"

const Groups: ReadonlyArray<Group> = ["stock", "preset", "wclap", "script", "soundfont", "sample", "cartridge"]

type Item = {
    readonly kind: AssetKind
    readonly group: Group
    readonly role: Optional<DeviceRole>
    readonly origin: AssetOrigin
    readonly device: string
    readonly name: string
    readonly haystack: ReadonlyArray<string>
    readonly tags: ReadonlyArray<string>
    readonly json: JsonObject
}

export namespace AssetCatalog {
    export const DefaultLimit = 20
    export const MaxLimit = 100

    const Usage: Readonly<Record<Group, string>> = {
        stock: "instrument: await openDAW.add(\"<id>\", project) (or project.addInstrumentUnit(\"<Key>\")); " +
            "effect: await openDAW.add(\"<id>\", unit, index?) (or unit.addAudioEffect/addMIDIEffect(\"<Key>\"))",
        preset: "new device: await openDAW.add(\"<id>\", project) for instruments and racks, " +
            "await openDAW.add(\"<id>\", unit, index?) for effects and chains; into an existing unit or device: " +
            "await openDAW.applyPreset(unitOrDevice, \"<id>\")",
        wclap: "const plugin = await openDAW.add(\"<id>\", project) (instrument) or await openDAW.add(\"<id>\", unit, index?) " +
            "(effect). Its parameters exist once the studio loaded it: edit lists them after apply, then " +
            "plugin.parameter(\"<label>\").value = x, unit.addValueTrack(plugin.parameter(\"<label>\"), \"value\")",
        script: "await openDAW.add(\"<id>\", project) (Apparat) or await openDAW.add(\"<id>\", unit, index?) (Werkstatt, " +
            "Spielwerk) installs the script; reference({device: \"<id>\"}) shows its parameters. " +
            "device \"project\" scripts are not devices",
        soundfont: "await openDAW.add(\"<id>\", project) creates a Soundfont unit, or soundfont.file = " +
            "{uuid: \"<uuid>\", name: \"<name>\"}; soundfont.presetIndex = 0 (<uuid> = id without \"soundfont:\")",
        sample: "audition without a unit: audition({sound: {device: \"<id>\"}, pattern: \"sustain\"}) (several as variations); " +
            "const sample = (await openDAW.listSamples()).find(entry => entry.uuid === \"<uuid>\"); nano.sample = sample " +
            "// <uuid> = id without \"sample:\"; or playfield.addSample(sample, {note: 36}), audioTrack.addRegion(sample)",
        cartridge: "await openDAW.loadTubularVoice(tubular, \"<cartridge>\", <voice index or \"voice name\">)"
    }

    const ScriptHosts: Readonly<Record<CommunityScriptTarget, { device: string, role: Optional<DeviceRole> }>> = {
        apparat: {device: "Apparat", role: "instrument"},
        werkstatt: {device: "Werkstatt", role: "audio-effect"},
        spielwerk: {device: "Spielwerk", role: "midi-effect"},
        project: {device: "project", role: undefined}
    }

    const tokens = (query: Optional<string>): ReadonlyArray<string> =>
        isDefined(query) ? query.toLowerCase().split(/\s+/).filter(token => token.length > 0) : []

    // how many of the query words appear
    const score = (haystack: ReadonlyArray<string>, needles: ReadonlyArray<string>): int => {
        const text = haystack.join(" ").toLowerCase()
        return needles.filter(needle => text.includes(needle)).length
    }

    const matches = (haystack: ReadonlyArray<string>, needles: ReadonlyArray<string>): boolean =>
        needles.length === 0 || score(haystack, needles) > 0

    const deviceOf = (entry: PresetEntry): string => {
        switch (entry.category) {
            case "instrument":
            case "audio-effect":
            case "midi-effect":
                return entry.device
            case "audio-unit":
                return entry.instrument
            default:
                return ""
        }
    }

    const roleOf = (entry: PresetEntry): DeviceRole => {
        switch (entry.category) {
            case "instrument":
            case "audio-unit":
                return "instrument"
            case "midi-effect":
            case "midi-effect-chain":
                return "midi-effect"
            default:
                return "audio-effect"
        }
    }

    const clampLimit = (limit: Optional<int>): int =>
        Math.max(1, Math.min(MaxLimit, Math.round(isDefined(limit) ? limit : DefaultLimit)))

    const round = (value: number): number => Math.round(value * 100) / 100

    const brief = (text: string, limit: int = 100): JsonObject => {
        const sentence = (text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text).replace(/\s+/g, " ").trim()
        return sentence.length === 0 ? {} : {brief: sentence.length > limit ? `${sentence.slice(0, limit - 3)}...` : sentence}
    }

    const tagsJson = (tags: ReadonlyArray<string>): JsonObject => tags.length > 0 ? {tags: tags.join(", ")} : {}

    const stockItem = ({key, role, brief: text, tags}: StockDevice): Item => ({
        kind: role, group: "stock", role, origin: "stock", device: key, name: key, haystack: [key, text, role, ...tags], tags,
        json: {id: `stock:${key}`, kind: role, name: key, ...brief(text), ...tagsJson(tags)}
    })

    const presetItem = (entry: PresetEntry): Item => {
        const device = deviceOf(entry)
        const tags = entry.tags ?? []
        const description = entry.description ?? ""
        return {
            kind: "preset", group: "preset", role: roleOf(entry), origin: entry.source, device, name: entry.name,
            haystack: [entry.name, description, device, entry.category, ...tags], tags,
            json: {
                id: `preset:${entry.uuid}`, kind: "preset", name: entry.name, category: entry.category, device,
                source: entry.source, ...brief(description), ...tagsJson(tags)
            }
        }
    }

    const wclapItem = ({wclap: {name, description, info, local}, role}: WclapSource): Item => {
        const tags = WclapIndex.tagsOf(info)
        const origin: AssetOrigin = local ? "user" : "webclap"
        return {
            kind: "wclap", group: "wclap", role, origin, device: role === "midi-effect" ? "WclapMidi" : "Wclap", name,
            haystack: [name, description, info.vendor, role, ...tags], tags,
            json: {
                id: `wclap:${info.clapId}`, kind: "wclap", role, name, vendor: info.vendor, source: origin,
                ...brief(description), ...tagsJson(tags)
            }
        }
    }

    const scriptItem = (script: CommunityScript): Item => {
        const {device, role} = ScriptHosts[script.target]
        return {
            kind: "script", group: "script", role, origin: "community", device, name: script.name,
            haystack: [script.name, script.description, script.author.name, device, ...script.tags], tags: script.tags,
            json: {
                id: `community:${script.slug}`, kind: "script", name: script.name, device, author: script.author.name,
                ...brief(script.description, 140), ...tagsJson(script.tags)
            }
        }
    }

    const soundfontItem = ({soundfont, local}: BrowserCatalog.SoundfontSource): Item => {
        const origin: AssetOrigin = local ? "user" : "stock"
        return {
            kind: "soundfont", group: "soundfont", role: "instrument", origin, device: "Soundfont", name: soundfont.name,
            haystack: [soundfont.name, "soundfont"], tags: [],
            json: {
                id: `soundfont:${soundfont.uuid}`, kind: "soundfont", name: soundfont.name,
                sizeKb: Math.round(soundfont.size / 1024), source: origin
            }
        }
    }

    const sampleItem = (sample: Sample): Item => {
        const origin: AssetOrigin = sample.origin === "openDAW" ? "stock" : sample.origin === "community" ? "community" : "user"
        return {
            kind: "sample", group: "sample", role: undefined, origin, device: "", name: sample.name,
            haystack: [sample.name, sample.origin], tags: [],
            json: {
                id: `sample:${sample.uuid}`, kind: "sample", name: sample.name, ...(sample.bpm > 0 ? {bpm: round(sample.bpm)} : {}),
                seconds: round(sample.duration), source: origin
            }
        }
    }

    const cartridgeItems = (cartridges: ReadonlyArray<TubularCartridge>, needles: ReadonlyArray<string>): ReadonlyArray<Item> =>
        cartridges.flatMap(cartridge => {
            const cartridgeHit = matches([cartridge.name, cartridge.author], needles)
            const voices = cartridge.voices
                .map((voice, index) => ({index, name: voice.name}))
                .filter(voice => cartridgeHit || matches([voice.name], needles))
            if (voices.length === 0) {return []}
            const listed = voices.map(voice => `${voice.index}:${voice.name}`).join(", ")
            const item: Item = {
                kind: "cartridge", group: "cartridge", role: undefined, origin: "stock", device: "Tubular", name: cartridge.name,
                haystack: [], tags: [],
                json: {id: `cartridge:${cartridge.name}`, kind: "cartridge", cartridge: cartridge.name, author: cartridge.author, voices: listed}
            }
            return [item]
        })

    const groupsFor = (kind: Optional<AssetKind>): ReadonlyArray<Group> => {
        if (!isDefined(kind)) {return Groups}
        switch (kind) {
            case "device":
                return ["stock", "wclap", "script"]
            case "instrument":
                return ["stock", "preset", "wclap", "script", "soundfont"]
            case "audio-effect":
            case "midi-effect":
                return ["stock", "preset", "wclap", "script"]
            default:
                return [kind]
        }
    }

    const origins: Readonly<Record<AssetOrigin, ReadonlyArray<Group>>> = {
        stock: ["stock", "preset", "soundfont", "sample", "cartridge"],
        user: ["preset", "soundfont", "sample", "wclap"],
        webclap: ["wclap"],
        community: ["script", "preset", "sample"]
    }

    const load = async (sources: AssetSources, group: Exclude<Group, "sample">, needles: ReadonlyArray<string>): Promise<ReadonlyArray<Item>> => {
        switch (group) {
            case "stock":
                return sources.devices().map(stockItem)
            case "preset":
                return (await sources.presets()).map(presetItem)
            case "wclap":
                return (await sources.wclaps()).map(wclapItem)
            case "script":
                return (await sources.scripts()).map(scriptItem)
            case "soundfont":
                return (await sources.soundfonts()).map(soundfontItem)
            case "cartridge":
                return cartridgeItems(await sources.cartridges(), needles)
        }
    }

    const scans = new WeakMap<SampleProvider, Promise<ReadonlyArray<Item>>>()
    const scanSamples = (provider: SampleProvider): Promise<ReadonlyArray<Item>> => {
        const pending = scans.get(provider)
        if (isDefined(pending)) {return pending}
        const scan = Promises.timeout(Promise.resolve().then(provider), TimeSpan.seconds(3))
            .then(entries => entries.filter(entry => entry.duration > 0).map(sampleItem))
            .finally(() => scans.delete(provider))
        scans.set(provider, scan)
        return scan
    }

    const pluginPresets = async (sources: AssetSources, device: string, request: BrowseRequest): Promise<JsonObject> => {
        const plugin = (await sources.wclaps()).find(entry => "wclap:" + entry.wclap.info.clapId === device)
        if (!isDefined(plugin)) {throw new Error("Unknown WebCLAP device " + device)}
        const origin = plugin.wclap.local ? "user" : "webclap"
        const names = !isDefined(request.source) || request.source === origin ? await sources.pluginPresets(plugin) : []
        const needles = tokens(request.query)
        const found = names.filter(name => matches([name], needles))
            .toSorted((left, right) => score([right], needles) - score([left], needles))
        const offset = Math.max(0, request.offset ?? 0)
        const items = found.slice(offset, offset + clampLimit(request.limit)).map(preset => ({device, preset}))
        const usage = plugin.role === "instrument"
            ? "Compare with audition({variations:items.slice(0,3).map(item=>({...item,label:item.preset})),hear:true}). " +
                "In edit use const synth=await openDAW.add(item.device,project), unit=synth.audioUnit; await synth.loadPreset(item.preset)"
            : 'Use await plugin.loadPreset(item.preset) in edit.'
        const next = offset + items.length
        return {total: found.length, shown: items.length, items, ...(next < found.length ? {nextOffset: next} : {}), usage}
    }

    const NeedsSetup = ["Apparat", "Nano", "Sampler", "Soundfont", "Playfield", "InstrumentComposite", "Tape", "MIDIOutput"]
    const compare = (needles: ReadonlyArray<string>) => (left: Item, right: Item): int => {
        const hits = score(right.haystack, needles) - score(left.haystack, needles)
        if (hits !== 0) {return hits}
        const named = score([right.name], needles) - score([left.name], needles)
        if (named !== 0) {return named}
        const needsSetup = Number(left.group === "stock" && NeedsSetup.includes(left.name))
            - Number(right.group === "stock" && NeedsSetup.includes(right.name))
        if (needsSetup !== 0) {return needsSetup}
        const group = Groups.indexOf(left.group) - Groups.indexOf(right.group)
        if (group !== 0) {return group}
        const user = Number(right.origin === "user") - Number(left.origin === "user")
        return user !== 0 ? user : left.name.localeCompare(right.name)
    }

    const interleave = (items: ReadonlyArray<Item>, needles: ReadonlyArray<string>): ReadonlyArray<Item> => {
        const ranks = new Map<string, int>()
        return items.map(item => {
            const hits = score(item.haystack, needles)
            const key = hits + ":" + item.group
            const rank = ranks.get(key) ?? 0
            ranks.set(key, rank + 1)
            return {item, hits, rank}
        }).sort((left, right) => right.hits - left.hits || left.rank - right.rank).map(entry => entry.item)
    }

    export const browse = async (sources: AssetSources, request: BrowseRequest): Promise<JsonObject> => {
        const {kind, source} = request
        if (kind === "preset" && isDefined(request.device) && request.device.startsWith("wclap:")) {
            if (isDefined(request.tags) && request.tags.length > 0) {throw new Error("Use query to search plugin preset names")}
            return Promises.timeout(pluginPresets(sources, request.device, request), TimeSpan.seconds(40),
                `Preset lookup for ${request.device} exceeded 40s. A first download may still be running. Retry once or audition another instrument.`)
        }
        const needles = tokens(request.query)
        const limit = clampLimit(request.limit)
        const device = isDefined(request.device) ? request.device.trim().toLowerCase() : ""
        const wanted = (request.tags ?? []).map(tag => tag.trim().toLowerCase()).filter(tag => tag.length > 0)
        const groups = groupsFor(kind).filter(group => !isDefined(source) || origins[source].includes(group))
        const tasks = groups.flatMap(group => group === "sample"
            ? SampleOrigins.filter(origin => !isDefined(source) || origin === source)
                .map(origin => ({group: origin + " samples", task: scanSamples(sources.samples[origin])}))
            : [{group: String(group), task: Promises.timeout(load(sources, group, needles), TimeSpan.seconds(3))}])
        const loaded = await Promise.all(tasks.map(async ({group, task}) => ({group, result: await Promises.tryCatch(task)})))
        const unavailable = loaded.flatMap(({group, result}) => result.status === "rejected"
            ? [result.error instanceof Error && result.error.message === "timeout" ? group + " (timeout)" : group] : [])
        const seen = new Set<string>()
        const items = loaded
            .flatMap(({result}) => result.status === "resolved" ? result.value : [])
            .filter(item => kind === "device" ? isDefined(item.role) : !isDefined(kind) || item.kind === kind || item.role === kind)
            .filter(item => !isDefined(source) || item.origin === source)
            .filter(item => {
                if (item.kind !== "sample") {return true}
                const id = String(item.json.id)
                if (seen.has(id)) {return false}
                seen.add(id)
                return true
            })
            .filter(item => device.length === 0 || item.device.toLowerCase() === device)
            .filter(item => wanted.every(tag => item.tags.some(own => own.toLowerCase() === tag)))
            .filter(item => item.group === "cartridge" || matches(item.haystack, needles))
            .toSorted(compare(needles))
        const offset = Math.max(0, request.offset ?? 0)
        const ranked = groups.length > 1 ? interleave(items, needles) : items
        const shown = ranked.slice(offset, offset + limit)
        const counts: Record<string, int> = {}
        items.forEach(item => {counts[item.kind] = (counts[item.kind] ?? 0) + 1})
        const usage: Record<string, string> = {}
        shown.forEach(item => {usage[item.group] = Usage[item.group]})
        const compact = (json: JsonObject): JsonObject => Object.fromEntries(Object.entries(json)
            .filter(([key, value]) => !(key === "kind" && value === kind) && !(key === "source" && isDefined(source))))
        return {
            total: items.length, shown: shown.length, counts,
            ...(kind === "instrument" ? {audition: "Use id as device in labeled variations. For WebCLAP banks browse kind=preset with device=id."} : {}),
            items: shown.map(item => compact(item.json)), usage,
            ...(offset + shown.length < items.length ? {nextOffset: offset + shown.length, hint: "Narrow the query or pass nextOffset as offset"} : {}),
            ...(unavailable.length > 0 ? {unavailable: `could not load: ${unavailable.join(", ")}`} : {})
        }
    }
}
