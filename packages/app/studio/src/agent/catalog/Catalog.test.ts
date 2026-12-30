import {describe, expect, it, vi} from "vitest"
import {Arrays, isAbsent, Option, UUID} from "@opendaw/lib-std"
import {AgentJson, JsonObject} from "@/agent/AgentTool"
import type {PresetEntry} from "@opendaw/studio-core"
import type {SampleIndex, SampleIndexEntry} from "@/opendaw-api/SampleIndex"
import {SoundPreviewSpec} from "@/agent/sounds/SoundPreviewSpec"
import type {CommunityScript} from "@/opendaw-api/CommunityIndex"
import {WclapIndex} from "@/opendaw-api/WclapIndex"
import {ScriptDsp} from "@opendaw/studio-adapters"
import declarations from "@opendaw/studio-scripting/api.declaration?raw"
import guide01 from "@opendaw/studio-scripting/guide/01-getting-started.md?raw"
import guide02 from "@opendaw/studio-scripting/guide/02-time-and-units.md?raw"
import guide03 from "@opendaw/studio-scripting/guide/03-project-tree.md?raw"
import guide04 from "@opendaw/studio-scripting/guide/04-parameters.md?raw"
import guide05 from "@opendaw/studio-scripting/guide/05-automation-and-modulation.md?raw"
import guide06 from "@opendaw/studio-scripting/guide/06-samples-and-audio.md?raw"
import guide07 from "@opendaw/studio-scripting/guide/07-validation.md?raw"
import guide08 from "@opendaw/studio-scripting/guide/08-globals.md?raw"
import guide09 from "@opendaw/studio-scripting/guide/09-cookbook.md?raw"
import apparatGuide from "@/ui/devices/instruments/apparat-starter-prompt.txt?raw"
import simpleSine from "./examples/apparat/simple-sine.js?raw"
import type {TubularCartridge} from "../../../../../../crates/stock-devices/device-tubular/editor/TubularCartridges"
import {DeclarationIndex, Declarations} from "./Declarations"
import {ApiReference, GuideChapter} from "./ApiReference"
import {AssetCatalog, AssetSources, BrowseRequest, DeviceRole, WclapSource} from "./AssetCatalog"
import {DeviceCatalog, ManualSummary} from "./DeviceCatalog"
import {BrowseLibrary} from "./BrowseLibrary"
import {GetStudioDocs} from "./GetStudioDocs"
import {CatalogDiscovery} from "./CatalogDiscovery"
import {CatalogCards, PluginDescription, WclapCardParameters} from "./CatalogCards"
import {CatalogResolver, ResolverSources} from "./CatalogResolver"

const Snippet = `type int = number;

/**
 * A region on a note track
 * @group Timeline
 */
interface NoteRegion extends LoopableRegion, NoteEventOwner {
    /** Position in PPQN */
    position: ppqn;
    /** The track holding this region */
    readonly track: NoteTrack;
    /**
     * Add a layer
     * @example
     * \`\`\`ts
     * stack.addLayer("Nano")
     * \`\`\`
     */
    addLayer<K extends keyof LayerInstruments>(key: K, props?: DeepPartial<LayerInstruments[K]>): InstrumentCompositeLayer & {
        /** The instrument */
        readonly instrument: LayerInstruments[K];
    };
    "quoted": boolean;
}

interface LoopableRegion {
    /** Loop length in PPQN */
    loopDuration: ppqn;
}

declare enum VoicingMode {
    Monophonic = 0,
    Polyphonic = 1
}

declare const openDAW: Api`

const chapters = [
    ["01-getting-started.md", guide01], ["02-time-and-units.md", guide02], ["03-project-tree.md", guide03],
    ["04-parameters.md", guide04], ["05-automation-and-modulation.md", guide05], ["06-samples-and-audio.md", guide06],
    ["07-validation.md", guide07], ["08-globals.md", guide08], ["09-cookbook.md", guide09]
].map(([name, markdown]) => GuideChapter.parse(name, markdown))

const reference = new ApiReference(declarations, chapters)

const devices = new DeviceCatalog(reference.declarations,
    {Apparat: {guide: apparatGuide, views: "## Custom views\nDraw with // @view.", examples: [{name: "Simple Sine Synth", code: simpleSine}]}},
    key => key === "Compressor" || key === "Apparat" ? Option.wrap(`# ${key}\n\n![shot](c.webp)\n\nSquashes peaks.`) : Option.None)

const cardOf = (device: string): string => devices.card(devices.find(device).unwrap(device))

const preset = (name: string) => ({
    uuid: UUID.toString(UUID.generate()), name, description: `${name} sound`, created: 0, modified: 0, source: "stock" as const
})

const sample = (name: string): SampleIndexEntry => ({
    uuid: UUID.toString(UUID.generate()), name, bpm: 0, duration: 0.4567, sample_rate: 44100
})

const kick = sample("Kick 909")
const hat = sample("Hat")
const chime = sample("Chime")

const wclapSource = (clapId: string, name: string, role: DeviceRole, features: ReadonlyArray<string>, local: boolean = false): WclapSource => ({
    wclap: {
        id: UUID.toString(UUID.generate()), name, info: {clapId, name, vendor: "Acme", description: "", features},
        local, license: "MIT", size: 1024,
        description: local ? "" : `${name} is a plugin. It has more to say.`
    },
    role
})

const communityScript = (slug: string, name: string, target: CommunityScript["target"], tags: ReadonlyArray<string>): CommunityScript => ({
    uuid: UUID.toString(UUID.generate()), slug, name, description: `${name} by the community.`, author: {name: "Ada"}, tags,
    license: "MIT", url: `${slug}.js`, size: 100, created: 0, modified: 0, source: "", minApi: 1, target, language: "js"
})

const soundfontId = UUID.toString(UUID.generate())

const wclaps: ReadonlyArray<WclapSource> = [
    wclapSource("com.acme.synth", "Acme Synth", "instrument", ["instrument", "synthesizer", "opendaw:device-panel"]),
    wclapSource("com.acme.verb", "Acme Verb", "audio-effect", ["audio-effect", "reverb"]),
    wclapSource("com.acme.arp", "Acme Arp", "midi-effect", ["note-effect", "arpeggiator"]),
    wclapSource("org.local.fx", "Local FX", "audio-effect", ["audio-effect", "delay"], true)
]

const scripts: ReadonlyArray<CommunityScript> = [
    communityScript("tape-wobble", "Tape Wobble", "werkstatt", ["lo-fi", "modulation"]),
    communityScript("drone-organ", "Drone Organ", "apparat", ["synth"]),
    communityScript("euclid", "Euclid", "spielwerk", ["rhythm"]),
    communityScript("cleanup", "Cleanup", "project", ["utility"])
]

const ScriptSources: Readonly<Record<string, string>> = {
    "tape-wobble": "// @label Tape Wobble\n// @param depth 0.5\n// @param rate 0.1 20 2 exp Hz\nclass Processor { process() {} }",
    "drone-organ": "// @param drawbar 0.5\nclass Processor {}",
    "euclid": "// @param steps 16 1 32 16 int\nclass Processor {}",
    "cleanup": "const project = await openDAW.getProject()\nproject.openInStudio()"
}

const sources: AssetSources = {
    devices: () => [
        {key: "Vaporisateur", role: "instrument", description: "Classic subtractive synthesizer. More.", tags: ["synth", "subtractive"]},
        {key: "Korpus", role: "instrument", description: "Struck, plucked, blown and bowed physical models", tags: []},
        {key: "Reverb", role: "audio-effect", description: "A reverb.", tags: ["reverb", "space"]},
        {key: "Arpeggio", role: "midi-effect", description: "Arpeggiator.", tags: ["arpeggiator", "pattern"]}
    ],
    presets: async (): Promise<ReadonlyArray<PresetEntry>> => [
        {...preset("Warm Pad"), category: "instrument", device: "Vaporisateur", folder: "Pads/Soft"},
        {...preset("Acid Lead"), category: "instrument", device: "Vaporisateur", source: "user"},
        {...preset("Glue"), category: "audio-effect", device: "Compressor"},
        {...preset("Bus Chain"), category: "audio-effect-chain"},
        {...preset("Note Chain"), category: "midi-effect-chain"}
    ],
    samples: {
        stock: async () => ({version: 1, folders: [
            {name: "Drums", samples: [hat], folders: [{name: "Kicks", samples: [kick, kick]}]}
        ]}),
        community: async () => ({version: 1, folders: [{name: "Hits", samples: [chime]}]}),
        user: async () => [
            {...sample("Break 120"), bpm: 120, duration: 8, origin: "import"},
            {...kick, origin: "openDAW"}, {...chime, origin: "community"}, {...sample("Empty"), origin: "recording", duration: 0}
        ]
    },
    pluginPresets: async () => [...Array.from({length: 70}, (_, index) => "Bass " + index), "Leads/Glass", "Pads/Glass"],
    soundfonts: async () => [
        {soundfont: {uuid: soundfontId, name: "Piano", size: 2048, url: "", license: "CC0", origin: "openDAW"}, local: false, stored: false}
    ],
    scripts: async () => scripts,
    wclaps: async () => wclaps,
    cartridges: async (): Promise<ReadonlyArray<TubularCartridge>> => [{
        name: "Tubular Classics", file: "Tubular_Classics.syx", author: "openDAW", license: "CC0", source: "",
        voices: ["Rhodes", "Soft Rhds", "Marimba"].map(name => ({name, data: new Uint8Array(155)}))
    }]
}

const stored: Array<string> = []

const resolverSources: ResolverSources = {
    fetchPreset: async uuid => ({uuid, name: "Glue", category: "audio-effect", buffer: new ArrayBuffer(8)}),
    soundfonts: sources.soundfonts,
    wclaps: sources.wclaps,
    storeWclap: async wclap => {
        stored.push(wclap.info.clapId)
        return `opfs:/wclaps/${wclap.id}`
    },
    scripts: sources.scripts,
    loadScript: async script => ScriptSources[script.slug]
}

const cards = new CatalogCards({
    wclaps: sources.wclaps, scripts: sources.scripts, loadScript: resolverSources.loadScript,
    describePlugin: async ({wclap: {info: {clapId}}}) => clapId === "com.acme.verb"
        ? Option.wrap<PluginDescription>({parameters: [
            {path: "Decay", id: 7, value: 2, text: "2.0 s", min: 0.1, max: 20, default: 2},
            {path: "Filter/Type", id: 9, value: 1, text: "LP", min: 0, max: 2, default: 0, kind: "enum", steps: "0=HP|1=LP|2=BP"},
            {path: "Shaper/Shape", id: 11, value: 0, text: "Off", min: 0, max: 1, default: 0, kind: "stepped",
                steps: Array.from({length: 40}, (_, index) => `${index}=Shape ${index}`).join("|")},
            {path: "FX A1 -#3032550496", id: 3032550496, value: 0, min: 0, max: 1, default: 0},
            {path: "FX A1 -#3032550497", id: 3032550497, value: 0, min: 0, max: 1, default: 0}], presets: ["Hall"]})
        : Option.None
}, [{slug: "grooves", title: "Grooves", markdown: "# Grooves\n\nShuffle and swing."}])

describe("Declarations", () => {
    it("parses interfaces, members, docs and parents", () => {
        const index = new DeclarationIndex(Snippet)
        const region = index.find("NoteRegion").unwrap()
        expect(region.kind).toBe("interface")
        expect(region.doc).toContain("A region on a note track")
        expect(region.parents).toEqual(["LoopableRegion", "NoteEventOwner"])
        expect(region.members.map(member => member.name)).toEqual(["position", "track", "addLayer", "quoted"])
        const addLayer = region.members[2]
        expect(addLayer.method).toBe(true)
        expect(Declarations.summaryOf(addLayer.doc)).toBe("Add a layer")
        expect(addLayer.text).toContain("readonly instrument")
        expect(region.members[1].readonly).toBe(true)
        expect(index.member("NoteRegion", "loopDuration").unwrap().doc).toBe("Loop length in PPQN")
        expect(index.find("VoicingMode").unwrap().kind).toBe("enum")
        expect(index.find("openDAW").unwrap().kind).toBe("const")
        expect(index.find("noteregion").nonEmpty()).toBe(true)
    })

    it("slices a symbol with its JSDoc", () => {
        const text = new ApiReference(Snippet, []).lookup("NoteRegion").unwrap()
        expect(text.startsWith("/**")).toBe(true)
        expect(text).toContain("interface NoteRegion")
        expect(text).not.toContain("interface LoopableRegion")
        expect(text).toContain("extends LoopableRegion, NoteEventOwner")
        const member = new ApiReference(Snippet, []).lookup("NoteRegion.position").unwrap()
        expect(member).toContain("Position in PPQN")
        expect(member).toContain("position: ppqn")
    })

    it("parses the generated declaration file", () => {
        const index = reference.declarations
        expect(index.find("Api").unwrap().members.map(member => member.name)).toContain("applyPreset")
        expect(index.membersOf("Instruments").map(member => member.name)).toContain("Vaporisateur")
        expect(index.member("InstrumentAudioUnit", "addAudioEffect").nonEmpty()).toBe(true)
    })
})

describe("ApiReference", () => {
    it("keeps the index compact", () => {
        const overview = reference.overview(devices)
        expect(overview.length).toBeLessThanOrEqual(2700)
        expect(overview).toContain("Getting Started")
        expect(overview).toContain("Project:")
        expect(overview).toContain("NoteTrack:")
    })

    it("finds chapters by number, slug and title", () => {
        expect(reference.lookup("guide").unwrap("guide")).toEqual(reference.overview())
        expect(reference.lookup("1").unwrap("first chapter")).toContain("unit.noteTracks[0].addRegion")
        expect(reference.lookup("4").unwrap()).toContain("Guide chapter 4: Parameters")
        expect(reference.lookup("samples-and-audio").unwrap()).toContain("applyPreset")
        expect(reference.lookup("cookbook").unwrap()).not.toContain("---\ntitle")
        expect(reference.lookup("Project.addInstrumentUnit").unwrap()).toContain("addInstrumentUnit<K extends keyof Instruments>")
        expect(reference.lookup("NoSuchThing").isEmpty()).toBe(true)
        expect(reference.suggestions("region")).toContain("NoteRegion")
    })

    it("resolves members declared on subtypes and union alternatives", () => {
        const addSend = reference.lookup("AudioUnit.addSend").unwrap()
        expect(addSend).toContain("// Sendable.addSend (not on AudioUnit itself; available on InstrumentAudioUnit")
        expect(addSend).toContain("addSend(target: AuxAudioUnit | GroupAudioUnit")
        expect(addSend).toContain("Add a send to an auxiliary or group unit")
        expect(addSend.match(/\/\/ Sendable\.addSend/g)).toHaveLength(1)
        expect(reference.lookup("AnyAudioUnit.addSend").unwrap()).toContain("available on InstrumentAudioUnit, AuxAudioUnit, GroupAudioUnit")
        expect(reference.lookup("InstrumentAudioUnit.addSend").unwrap()).toContain("// InstrumentAudioUnit.addSend (inherited from Sendable)")
        expect(reference.lookup("AnyInstrument.label").nonEmpty()).toBe(true)
        expect(reference.declarations.unionOf("AnyAudioUnit")).toEqual(["InstrumentAudioUnit", "AuxAudioUnit", "GroupAudioUnit", "OutputAudioUnit"])
    })

    it("finds bare member names and suggests fuzzy matches over types and members", () => {
        expect(reference.lookup("addSend").unwrap()).toContain("// Sendable.addSend\n")
        expect(reference.lookup("Loop").unwrap()).toContain(".loop")
        const loop = reference.suggestions("Loop")
        expect(loop).toContain("LoopArea")
        expect(loop.some(name => /\.loop[A-Z]/.test(name))).toBe(true)
        expect(reference.suggestions("AudioUnit.addSnd")).toContain("Sendable.addSend")
        expect(reference.suggestions("region")).toContain("NoteRegion")
    })

    it("caps long output", () => {
        const capped = ApiReference.cap("x".repeat(20_000))
        expect(capped.length).toBeLessThan(12_100)
        expect(capped).toContain("narrow your topic")
    })
})

describe("CatalogDiscovery", () => {
    it("shares one bounded index with the docs without fetching banks or waiting for metadata", async () => {
        const pending = Promise.withResolvers<ReadonlyArray<WclapSource>>()
        const plugins = vi.fn(() => pending.promise)
        const presets = vi.fn(async () => (await sources.presets()).filter(entry => entry.source === "stock"))
        const count = vi.fn((): Option<number> => Option.None)
        const discovery = CatalogDiscovery.create(sources.devices, plugins, presets, count)
        const tool = GetStudioDocs.create(devices, cards, reference, discovery.overview)
        expect(discovery.overview()).toMatchObject({status: {webclap: "pending"}, webclap: []})
        expect(plugins).not.toHaveBeenCalled()
        expect(presets).not.toHaveBeenCalled()
        discovery.warmup()
        await vi.waitFor(() => expect(discovery.overview()).toMatchObject({
            status: {webclap: "pending", stockPresets: "ready"},
            stock: [{id: "stock:Vaporisateur", presetCount: 1}, {id: "stock:Korpus", presetCount: 0}]
        }))
        pending.resolve([...wclaps, ...Array.from({length: 12}, (_, index) =>
            wclapSource("com.more." + index, "Name".repeat(1000), "instrument", ["instrument"]))])
        await vi.waitFor(() => expect(discovery.overview().status).toMatchObject({webclap: "ready"}))
        const projection = discovery.overview()
        expect(projection.webclap).toHaveLength(6)
        expect(JSON.stringify(projection).length).toBeLessThan(4000)
        expect(projection.webclap).toContainEqual(expect.objectContaining({
            name: "Acme Synth", id: "wclap:com.acme.synth", presetCount: "unknown",
            sound: {device: "wclap:com.acme.synth", params: []}
        }))
        const [result] = (await tool.execute({})).content
        if (result.type !== "inputText") {throw new Error("Expected a text index")}
        expect(result.text).toContain(JSON.stringify(projection))
        count.mockReturnValue(Option.wrap(0))
        expect(discovery.overview().webclap).toContainEqual(expect.objectContaining({presetCount: 0}))
        expect(plugins).toHaveBeenCalledOnce()
        expect(presets).toHaveBeenCalledOnce()
    })

    it("distinguishes unavailable indexes from empty ones and ignores stale connections", async () => {
        const previous = Promise.withResolvers<ReadonlyArray<WclapSource>>()
        const plugins = vi.fn(sources.wclaps).mockImplementationOnce(() => previous.promise)
            .mockRejectedValueOnce(new Error("offline"))
        const discovery = CatalogDiscovery.create(sources.devices, plugins, async () => Arrays.empty(), () => Option.None)
        discovery.warmup()
        discovery.warmup()
        await vi.waitFor(() => expect(discovery.overview().status).toEqual({webclap: "unavailable", stockPresets: "ready"}))
        previous.resolve(wclaps)
        await new Promise(resolve => setTimeout(resolve, 0))
        expect(discovery.overview().webclap).toEqual([])
        discovery.warmup()
        await vi.waitFor(() => expect(discovery.overview().status).toMatchObject({webclap: "ready"}))
        expect(discovery.overview().webclap).toHaveLength(1)
    })
})

describe("AssetCatalog", () => {
    const device = "wclap:com.acme.synth"
    const collect = async (library: AssetSources, request: BrowseRequest): Promise<ReadonlyArray<JsonObject>> => {
        const entries: Array<JsonObject> = []
        const cursors = new Set<string>()
        const visit = async (cursor?: string): Promise<void> => {
            const page = await AssetCatalog.browse(library, {...request, cursor})
            expect(page.unavailable).toBeUndefined()
            entries.push(...page.items)
            if (isAbsent(page.nextCursor)) {
                expect(Object.keys(page)).toEqual(["items"])
                return
            }
            expect(cursors.has(page.nextCursor)).toBe(false)
            cursors.add(page.nextCursor)
            await visit(page.nextCursor)
        }
        await visit()
        return entries
    }

    it("lists every kind and known index counts without fetching banks, cartridge files or samples", async () => {
        const pluginPresets = vi.fn(sources.pluginPresets)
        const cartridges = vi.fn(sources.cartridges)
        const stock = vi.fn(sources.samples.stock)
        const library = {...sources, pluginPresets, cartridges, samples: {...sources.samples, stock}}
        const result = await BrowseLibrary.create(library).execute({})
        expect(result.ok).toBe(true)
        expect(result.content).toHaveLength(1)
        const [block] = result.content
        if (block.type !== "inputText") {throw new Error("Expected JSON")}
        expect(JSON.parse(block.text)).toEqual({items: [
            {type: "group", kind: "audio-effect", count: 3}, {type: "group", kind: "cartridge"},
            {type: "group", kind: "device", count: 8}, {type: "group", kind: "instrument", count: 3},
            {type: "group", kind: "midi-effect", count: 2}, {type: "group", kind: "preset", count: 5},
            {type: "group", kind: "sample"}, {type: "group", kind: "script", count: 4},
            {type: "group", kind: "soundfont", count: 1}, {type: "group", kind: "wclap", count: 4}
        ]})
        expect((await AssetCatalog.browse({...library, cartridgeCount: 1}, {})).items)
            .toContainEqual({type: "group", kind: "cartridge", count: 1})
        expect(pluginPresets).not.toHaveBeenCalled()
        expect(cartridges).not.toHaveBeenCalled()
        expect(stock).not.toHaveBeenCalled()
    })

    it("keeps installed odPlugs playable during community outages and exposes only installed sound handles", async () => {
        const id = "org.example.synth"
        const device = "odplug:" + id
        const plugin = {
            id, name: "Synth", kind: "instrument" as const, version: "1.0.0", key: "Synth", brief: "Keys",
            description: "Synth", manual: "", icon: "Waveform", tags: [], boxType: id + ":SynthBox", presets: "bank.json"
        }
        const published = {...plugin, uuid: "id", vendor: "Example", url: "", license: "MIT", size: 1000, supersedes: []}
        const odplugs = {
            installed: () => [plugin],
            community: async () => [published, {...published, name: "Other", id: "org.example.other"}],
            bank: async () => ({role: plugin.kind, names: ["Leads/A", "Leads/B"]})
        }
        const library = {...sources, odplugs}
        const request = {kind: "instrument", source: "odplug"} as const
        const entries = await collect(library, request)
        expect(entries).toMatchObject([{installed: false}, {id: device, installed: true, sound: {device}}])
        expect(entries[0]).not.toHaveProperty("sound")
        expect(await collect(library, {kind: "preset", device})).toEqual([{type: "folder", folder: "Leads", count: 2}])
        expect(await collect(library, {kind: "preset", device, folder: "Leads"})).toMatchObject([
            {sound: {device, preset: "Leads/A"}}, {sound: {device, preset: "Leads/B"}}
        ])
        const offline = {...odplugs, community: async () => {throw new Error("offline")}}
        const page = await AssetCatalog.browse({...sources, odplugs: offline}, request)
        expect(page.unavailable).toContain("offline")
        expect(page.items).toMatchObject([{id: device, sound: {device}}])
        await expect(AssetCatalog.browse(library, {kind: "sample", source: "odplug"})).rejects.toThrow(/Invalid source/)
    })

    it("keeps devices separate from library presets, scripts and soundfonts", async () => {
        const wclaps = vi.fn(sources.wclaps)
        const library = {...sources, wclaps}
        const stock = await collect(library, {kind: "instrument", source: "stock"})
        expect(wclaps).not.toHaveBeenCalled()
        expect(stock.map(item => item.id)).toEqual(["stock:Korpus", "stock:Vaporisateur"])
        expect(stock[1]).toMatchObject({description: "Classic subtractive synthesizer. More.", tags: "synth, subtractive"})
        expect(await collect(library, {kind: "instrument"})).toEqual([
            {type: "group", source: "stock", count: 2}, {type: "group", source: "user", count: 0},
            {type: "group", source: "webclap", count: 1}
        ])
        expect(await collect(library, {kind: "instrument", source: "webclap"})).toEqual([{
            type: "entry", id: device, name: "Acme Synth", vendor: "Acme", tags: "instrument, synthesizer",
            description: "Acme Synth is a plugin. It has more to say.", presetCount: "unknown", sound: {device, params: []}
        }])
        expect(await collect(library, {kind: "device", source: "user"})).toMatchObject([{id: "wclap:org.local.fx", role: "audio-effect"}])
        expect(await collect(library, {kind: "midi-effect", source: "webclap"})).toMatchObject([{id: "wclap:com.acme.arp"}])
        expect(await collect(library, {kind: "soundfont", source: "stock"})).toEqual([
            {type: "entry", id: `soundfont:${soundfontId}`, name: "Piano", sizeKb: 2, sound: {device: `soundfont:${soundfontId}`, params: []}}
        ])
        const scripts = await collect(library, {kind: "script"})
        expect(scripts.map(item => [item.id, item.device])).toEqual([
            ["community:cleanup", "project"], ["community:drone-organ", "Apparat"], ["community:euclid", "Spielwerk"],
            ["community:tape-wobble", "Werkstatt"]
        ])
        expect(scripts[3]).toMatchObject({description: "Tape Wobble by the community.", tags: "lo-fi, modulation"})
        expect(await collect(library, {kind: "cartridge"})).toMatchObject([{
            type: "entry", id: "cartridge:Tubular Classics", cartridge: "Tubular Classics", voices: "0:Rhodes, 1:Soft Rhds, 2:Marimba"
        }])
    })

    it("finds the stock equalizer from the audio effects group", async () => {
        const library = {...sources, devices: () => devices.entries.map(({key, category, summary}) =>
            ({key, role: category, description: summary, tags: []}))}
        const groups = await collect(library, {kind: "audio-effect"})
        expect(groups).toContainEqual(expect.objectContaining({source: "stock"}))
        const effects = await collect(library, {kind: "audio-effect", source: "stock"})
        expect(effects.find(item => item.id === "stock:Revamp")?.description).toMatch(/equalizer/i)
    })

    it("groups presets by device and includes both chain categories and nested library folders", async () => {
        expect(await collect(sources, {kind: "preset"})).toEqual([
            {type: "group", device: "chains", count: 2}, {type: "group", device: "Compressor", count: 1},
            {type: "group", device: "Vaporisateur", count: 2}
        ])
        expect(await collect(sources, {kind: "preset", device: "chains"})).toMatchObject([
            {category: "audio-effect-chain", name: "Bus Chain"}, {category: "midi-effect-chain", name: "Note Chain"}
        ])
        const request = {kind: "preset", device: "Vaporisateur"} as const
        expect(await collect(sources, request)).toMatchObject([
            {type: "folder", folder: "Pads", count: 1}, {type: "entry", name: "Acid Lead", source: "user"}
        ])
        expect(await collect(sources, {...request, folder: "Pads"})).toEqual([{type: "folder", folder: "Pads/Soft", count: 1}])
        expect(await collect(sources, {...request, folder: "Pads/Soft"})).toMatchObject([{
            id: expect.stringMatching(/^preset:[0-9a-f-]{36}$/), description: "Warm Pad sound", name: "Warm Pad"
        }])
    })

    it("lists immediate sample folders, excludes cached copies and keeps flat user imports", async () => {
        const request = {kind: "sample", source: "stock"} as const
        expect(await collect(sources, {kind: "sample"})).toEqual([
            {type: "group", source: "community", count: 1}, {type: "group", source: "stock", count: 2},
            {type: "group", source: "user", count: 1}
        ])
        expect(await collect(sources, request)).toEqual([{type: "folder", folder: "Drums", count: 2}])
        expect(await collect(sources, {...request, folder: "Drums"})).toEqual([
            {type: "folder", folder: "Drums/Kicks", count: 1},
            {type: "entry", id: `sample:${hat.uuid}`, name: "Hat", seconds: 0.46, sound: {device: `sample:${hat.uuid}`, params: []}}
        ])
        expect(await collect(sources, {...request, folder: "Drums/Kicks"})).toMatchObject([{id: `sample:${kick.uuid}`}])
        expect(await collect(sources, {...request, source: "community", folder: "Hits"})).toMatchObject([{name: "Chime"}])
        expect(await collect(sources, {...request, source: "user"})).toMatchObject([{name: "Break 120", bpm: 120, seconds: 8}])
    })

    it("pages equal names by stable id, even when an earlier entry disappears", async () => {
        const entries = Array.from({length: 71}, () => ({
            ...kick, name: "同じ 🎹", origin: "import" as const, uuid: UUID.toString(UUID.generate())
        }))
        const library = {...sources, samples: {...sources.samples, user: async () => entries.toReversed()}}
        const request = {kind: "sample", source: "user"} as const
        const ids = entries.map(entry => "sample:" + entry.uuid).sort()
        expect((await collect(library, request)).map(item => item.id)).toEqual(ids)
        const first = await AssetCatalog.browse(library, request)
        expect(first.nextCursor).toBeDefined()
        const remaining = entries.filter(entry => "sample:" + entry.uuid !== ids[first.items.length - 1])
        const changed = {...library, samples: {...library.samples, user: async () => remaining}}
        const next = await AssetCatalog.browse(changed, {...request, cursor: first.nextCursor})
        expect(next.items[0]).toMatchObject({id: ids[first.items.length]})
    })

    it("walks nested and flat banks once and passes playable paths verbatim to preview_sounds", async () => {
        const request = {kind: "preset", device} as const
        const paths = [...Array.from({length: 53}, (_, index) => `Bank ${index}/Leaf`),
            ...Array.from({length: 45}, (_, index) => `Init ${index}`), "Bank 1/Été/Glass", "Bank 2/Glass", "/Foam// Waves "]
        const library = {...sources, pluginPresets: async () => [...paths, "Bank 2/Glass"]}
        const walk = async (folder?: string): Promise<Array<string>> => {
            const played: Array<string> = []
            for (const item of await collect(library, {...request, folder})) {
                if (typeof item.folder === "string") {
                    played.push(...await walk(item.folder))
                } else {
                    if (!AgentJson.isJsonObject(item.sound)) {throw new Error("Expected sound")}
                    const sound = SoundPreviewSpec.parseSound(item.sound, "sound").result()
                    expect(sound.device).toBe(device)
                    if (isAbsent(sound.preset)) {throw new Error("Expected preset path")}
                    played.push(sound.preset)
                }
            }
            return played
        }
        expect((await walk()).sort()).toEqual(paths.sort())
        expect(await collect(library, {...request, folder: "Bank 1"})).toEqual([
            {type: "folder", folder: "Bank 1/Été", count: 1}, {type: "entry", device, preset: "Bank 1/Leaf", sound: {device, params: [], preset: "Bank 1/Leaf"}}
        ])
        const effect = "wclap:com.acme.verb"
        const flat = {...sources, pluginPresets: async () => ["Room", "Hall"]}
        expect(await collect(flat, {...request, device: effect})).toEqual([
            {type: "entry", device: effect, preset: "Hall"}, {type: "entry", device: effect, preset: "Room"}
        ])
        await expect(AssetCatalog.browse(sources, {...request, device: "wclap:unknown"})).rejects.toThrow(/Unknown WebCLAP/)
    })

    it("rejects retired arguments, invalid paths and cursors belonging to a different listing", async () => {
        const tool = BrowseLibrary.create(sources)
        const {properties} = tool.inputSchema
        if (!AgentJson.isJsonObject(properties)) {throw new Error("Expected browse properties")}
        expect(Object.keys(properties)).toEqual(["kind", "source", "device", "folder", "controls", "module", "cursor"])
        for (const key of ["query", "tags", "offset", "limit"]) {
            const result = await tool.execute({[key]: null})
            expect(result.ok).toBe(false)
            expect(JSON.stringify(result.content)).toContain("Browse by source or folder and continue with cursor.")
        }
        const request = {kind: "preset", device} as const
        const {nextCursor} = await AssetCatalog.browse(sources, request)
        if (isAbsent(nextCursor)) {throw new Error("Expected bank cursor")}
        const invalid: ReadonlyArray<JsonObject> = [
            {cursor: ""}, {cursor: 1}, {cursor: "bad"}, {cursor: btoa("[]")}, {cursor: nextCursor + "!"},
            {cursor: nextCursor, folder: "Leads"}, {cursor: nextCursor, source: "webclap"},
            {cursor: nextCursor, device: "wclap:com.acme.verb"}, {cursor: nextCursor, kind: "sample"}
        ]
        for (const args of invalid) {
            const result = await tool.execute({...request, ...args})
            expect(result.ok).toBe(false)
            expect(JSON.stringify(result.content)).toContain("Call again without cursor.")
        }
        expect((await tool.execute({...request, folder: "Missing"})).ok).toBe(false)
        expect((await tool.execute({kind: "sample", folder: "Drums"})).ok).toBe(false)
    })

    it("uses one published identity across page boundaries, plugin banks, cards and add", async () => {
        const entries = Array.from({length: 45}, (_, index) =>
            wclapSource("org.test." + String(index).padStart(2, "0"), "Same", "instrument", ["instrument"]))
        const winner = entries[19]
        const {clapId} = winner.wclap.info
        const id = "wclap:" + clapId
        const local = wclapSource(clapId, "Local", "audio-effect", ["audio-effect"], true)
        const other = wclapSource(clapId, "Other", "audio-effect", ["audio-effect"])
        const wclaps = async () => [local, ...entries, other, winner]
        const pluginPresets = vi.fn(async (entry: WclapSource) => [entry.wclap.id])
        const library = {...sources, wclaps, pluginPresets}
        expect(await collect(library, {})).toContainEqual({type: "group", kind: "wclap", count: 45})
        expect(await collect(library, {kind: "wclap"})).toEqual([
            {type: "group", source: "user", count: 0}, {type: "group", source: "webclap", count: 45}
        ])
        const listed = await collect(library, {kind: "wclap", source: "webclap"})
        expect(listed.map(item => item.id)).toEqual(entries.map(({wclap}) => "wclap:" + wclap.info.clapId))
        expect(await collect(library, {kind: "audio-effect", source: "user"})).toEqual([])
        expect(await collect(library, {kind: "audio-effect", source: "webclap"})).toEqual([])
        expect(await collect(library, {kind: "preset", device: id})).toEqual([
            {type: "entry", device: id, preset: winner.wclap.id, sound: {device: id, preset: winner.wclap.id, params: []}}
        ])
        expect(pluginPresets).toHaveBeenCalledExactlyOnceWith(winner)
        const reference = new CatalogCards({...resolverSources, wclaps, describePlugin: async () => Option.None}, [])
        expect((await reference.card(id)).unwrap("card")).toContain("# Same (WebCLAP instrument")
        expect(await CatalogResolver.resolve({...resolverSources, wclaps}, id)).toMatchObject({
            role: "instrument", name: "Same", url: "opfs:/wclaps/" + winner.wclap.id
        })
    })

    it("keeps a stable playable local build when no published plugin is available", async () => {
        const first = wclapSource("test", "Local A", "instrument", [], true)
        const second = wclapSource("test", "Local B", "instrument", [], true)
        const [winner, other] = [first, second].sort((left, right) => left.wclap.id.localeCompare(right.wclap.id))
        const wclaps = async () => [other, winner]
        expect(await collect({...sources, wclaps}, {kind: "instrument", source: "user"}))
            .toMatchObject([{id: "wclap:test", name: winner.wclap.name}])
        expect((await CatalogResolver.findWclap({wclaps: async () => [winner, other]}, "test")).unwrap("local")).toBe(winner)
    })

    it("keeps working preset libraries, reports each failed source once and omits the partial total", async () => {
        const library: AssetSources = {...sources, presets: async reader => {
            await reader?.read("community presets", Promise.reject(new Error("offline")), [])
            await reader?.read("community presets", Promise.reject(new Error("offline")), [])
            return sources.presets()
        }}
        const root = await AssetCatalog.browse(library, {})
        expect(root.unavailable).toBe("could not load: community presets (offline)")
        expect(root.items).toContainEqual({type: "group", kind: "preset", count: undefined})
        const page = await AssetCatalog.browse(library, {kind: "preset", device: "Vaporisateur", source: "user"})
        expect(page.unavailable).toBe(root.unavailable)
        expect(page.items).toMatchObject([{name: "Acid Lead"}])
    })

    it("deduplicates preset UUIDs in script lookup order before filtering and counting", async () => {
        const entries = Array.from({length: 45}, () => ({
            ...preset("Same"), category: "instrument" as const, device: "Vaporisateur" as const, source: "user" as const
        })).sort((left, right) => left.uuid.localeCompare(right.uuid))
        const duplicate = entries[19]
        const presets = async (): Promise<ReadonlyArray<PresetEntry>> => [
            ...entries, {...duplicate, source: "stock"},
            {...duplicate, category: "audio-effect", device: "Compressor", name: "Other", source: "community"}
        ]
        const library = {...sources, presets}
        expect(await collect(library, {})).toContainEqual({type: "group", kind: "preset", count: entries.length})
        expect(await collect(library, {kind: "preset"})).toEqual([{type: "group", device: "Vaporisateur", count: entries.length}])
        expect(await collect(library, {kind: "preset", source: "stock"})).toEqual([])
        const listed = await collect(library, {kind: "preset", device: "Vaporisateur"})
        expect(listed.map(item => item.id)).toEqual(entries.map(entry => "preset:" + entry.uuid))
        expect(listed[19].source).toBe("user")
    })

    it("shares UI index requests and retries only the unavailable publications", async ({onTestFinished}) => {
        const {WclapCatalog} = await import("@/opendaw-api/WclapCatalog")
        const {CommunityAPI} = await import("@/opendaw-api/CommunityAPI")
        const {OpenWclapAPI} = await import("@/opendaw-api/OpenWclapAPI")
        const bundle = {
            uuid: UUID.toString(UUID.generate()), name: "Synth", size: 100, url: "", credits: "", license: "MIT",
            plugins: [wclaps[0].wclap.info]
        }
        const offline = new Set([CommunityAPI.SiteWclapsIndexFile, OpenWclapAPI.IndexFile])
        const fetch = vi.fn(async (input: string) => {
            const url = input.split("?")[0]
            if (offline.has(url)) {return new Response("missing", {status: 404})}
            const folders = url === CommunityAPI.WclapsIndexFile ? [{name: "Community", wclaps: [bundle]}] : []
            return Response.json({version: 1, folders})
        })
        vi.stubGlobal("fetch", fetch)
        onTestFinished(() => {vi.unstubAllGlobals()})
        const library: AssetSources = {...sources, wclaps: async reader => (await WclapCatalog.get().all(reader))
            .flatMap(WclapIndex.devices).map(wclap => ({wclap, role: "instrument"}))}
        const request = {kind: "wclap", source: "webclap"} as const
        const [published, result] = await Promise.all([WclapCatalog.get().all(), AssetCatalog.browse(library, request)])
        expect(fetch).toHaveBeenCalledTimes(3)
        expect(published.map(entry => entry.uuid)).toEqual([bundle.uuid])
        expect(result.items).toMatchObject([{id: device}])
        expect(result.unavailable).toMatch(/openDAW WebCLAP [^,]*HTTP 404/)
        expect(result.unavailable).toMatch(/community WebCLAP [^,]*HTTP 404/)
        offline.clear()
        expect(await collect(library, request)).toMatchObject([{id: device}])
        expect(fetch).toHaveBeenCalledTimes(5)
    })

    it("keeps published entries when local scans fail and reports unknown counts", async () => {
        const library: AssetSources = {...sources,
            wclaps: async reader => {
                await reader?.read("local WebCLAP", Promise.reject(new Error("offline")), [])
                return wclaps.filter(entry => !entry.wclap.local)
            },
            soundfonts: async reader => {
                await reader?.read("local soundfonts", Promise.reject(new Error("unreadable")), [])
                return sources.soundfonts()
            }
        }
        const root = await AssetCatalog.browse(library, {})
        expect(root.unavailable).toContain("local WebCLAP (offline)")
        expect(root.unavailable).toContain("local soundfonts (unreadable)")
        expect(root.items).toContainEqual({type: "group", kind: "instrument"})
        expect(root.items).toContainEqual({type: "group", kind: "soundfont"})
        expect((await AssetCatalog.browse(library, {kind: "wclap"})).items).toEqual([
            {type: "group", source: "user"}, {type: "group", source: "webclap", count: 3}
        ])
        expect((await AssetCatalog.browse(library, {kind: "soundfont"})).items).toEqual([
            {type: "group", source: "stock", count: 1}, {type: "group", source: "user"}
        ])
        expect((await AssetCatalog.browse(library, {kind: "instrument", source: "webclap"})).items)
            .toMatchObject([{id: device}])
    })

    it("keeps local results on a published timeout and reports missing banks as unavailable", async () => {
        const library: AssetSources = {...sources, wclaps: async reader => {
            await reader?.read("openDAW WebCLAP", Promise.withResolvers<never>().promise, [])
            return wclaps.filter(entry => entry.wclap.local)
        }}
        vi.useFakeTimers()
        const pending = Promise.all([
            AssetCatalog.browse(library, {kind: "wclap", source: "user"}),
            AssetCatalog.browse(library, {kind: "preset", device})
        ])
        await vi.advanceTimersByTimeAsync(3000)
        const [local, bank] = await pending.finally(() => vi.useRealTimers())
        expect(local.unavailable).toContain("openDAW WebCLAP (timeout)")
        expect(local.items).toMatchObject([{id: "wclap:org.local.fx"}])
        expect(bank.unavailable).toContain("openDAW WebCLAP (timeout)")
        expect(bank.items).toEqual([])
    })

    it("reports a missing index and keeps stock devices available without inventing counts", async () => {
        const library = {...sources, wclaps: async () => {throw new Error("offline")}}
        const result = await AssetCatalog.browse(library, {kind: "audio-effect"})
        expect(result.unavailable).toContain("wclap (offline)")
        expect(result.items).toContainEqual({type: "group", source: "stock", count: 1})
        expect(result.items).toContainEqual({type: "group", source: "webclap"})
        expect(await collect(library, {kind: "audio-effect", source: "stock"})).toMatchObject([{id: "stock:Reverb"}])
    })

    it("shares parallel scans, bounds missing sources and starts fresh on recovery", async () => {
        const stock = vi.fn(sources.samples.stock).mockImplementationOnce(() => Promise.withResolvers<SampleIndex>().promise)
        const community = vi.fn(sources.samples.community)
        const library = {...sources, samples: {...sources.samples, stock, community}}
        const request = {kind: "sample", source: "stock"} as const
        vi.useFakeTimers()
        const waiting = Promise.all([AssetCatalog.browse(library, request), AssetCatalog.browse(library, request)])
        await vi.advanceTimersByTimeAsync(3000)
        const results = await waiting.finally(() => vi.useRealTimers())
        expect(results.every(page => page.unavailable === "could not load: stock samples (timeout)")).toBe(true)
        expect(stock).toHaveBeenCalledTimes(1)
        expect(community).not.toHaveBeenCalled()
        expect(await collect(library, request)).toEqual([{type: "folder", folder: "Drums", count: 2}])
        expect(stock).toHaveBeenCalledTimes(2)
    })

    it("preserves healthy sample sources when local storage stalls", async () => {
        const user = vi.fn(sources.samples.user).mockImplementationOnce(() => Promise.withResolvers<never>().promise)
        const library = {...sources, samples: {...sources.samples, user}}
        vi.useFakeTimers()
        const pending = AssetCatalog.browse(library, {kind: "sample"})
        await vi.advanceTimersByTimeAsync(3000)
        const result = await pending.finally(() => vi.useRealTimers())
        expect(result.unavailable).toBe("could not load: user samples (timeout)")
        expect(result.items).toEqual([
            {type: "group", source: "community", count: 1}, {type: "group", source: "stock", count: 2},
            {type: "group", source: "user"}
        ])
        expect(await collect(library, {kind: "sample", source: "user"})).toMatchObject([{name: "Break 120"}])
    })

    it("allows a slow first bank download up to the bank timeout", async () => {
        const pluginPresets = vi.fn(sources.pluginPresets)
            .mockImplementationOnce(() => Promise.withResolvers<ReadonlyArray<string>>().promise)
        const library = {...sources, pluginPresets}
        const request = {kind: "preset", device, folder: "Leads"} as const
        vi.useFakeTimers()
        const pending = AssetCatalog.browse(library, request)
        await vi.advanceTimersByTimeAsync(40000)
        const result = await pending.finally(() => vi.useRealTimers())
        expect(result.unavailable).toContain(device + " (timeout)")
        expect(await collect(library, request)).toMatchObject([{type: "entry", device, preset: "Leads/Glass"}])
    })

    it("uses each bundled plugin's description for browsing and reference", async () => {
        const plugin = (clapId: string, name: string, description: string) =>
            ({clapId, name, vendor: "Acme", description, features: ["audio-effect", "opendaw:device-panel"]})
        const bundle = {
            uuid: UUID.toString(UUID.generate()), name: "Basics", description: "Reverb and chorus",
            size: 100, credits: "", license: "MIT", url: "", supersedes: [],
            plugins: [plugin("room", "Room", "Network reverb"), plugin("wide", "Wide", "Stereo chorus")]
        }
        const wclaps = async (): Promise<ReadonlyArray<WclapSource>> =>
            WclapIndex.devices(bundle).map(wclap => ({wclap, role: "audio-effect"}))
        const result = await AssetCatalog.browse({...sources, wclaps}, {kind: "wclap", source: "webclap"})
        expect(result.items).toMatchObject([
            {id: "wclap:room", description: "Network reverb", tags: "audio-effect"},
            {id: "wclap:wide", description: "Stereo chorus", tags: "audio-effect"}
        ])
        const reference = new CatalogCards({...resolverSources, wclaps, describePlugin: async () => Option.None}, [])
        const card = (await reference.card("wclap:wide")).unwrap("wide")
        expect(card).toContain("Stereo chorus")
        expect(card).not.toMatch(/reverb|opendaw:device-panel/i)
        expect(WclapIndex.devices({...bundle, hidden: true})).toEqual([])
        expect(WclapIndex.devices({...bundle, plugins: [bundle.plugins[0]]})[0].description).toBe(bundle.description)
        const legacy = {...bundle, plugins: bundle.plugins.map(info => ({...info, description: ""}))}
        expect(WclapIndex.devices(legacy)[0].description).toBe(bundle.description)
    })
})

describe("CatalogResolver", () => {
    it("resolves every kind of id for openDAW.add", async () => {
        expect(await CatalogResolver.resolve(resolverSources, "preset:abc")).toMatchObject({type: "preset", preset: {uuid: "abc"}})
        expect(await CatalogResolver.resolve(resolverSources, `soundfont:${soundfontId}`))
            .toEqual({type: "soundfont", uuid: soundfontId, name: "Piano"})
        const plugin = await CatalogResolver.resolve(resolverSources, "wclap:com.acme.verb")
        expect(plugin).toEqual({type: "wclap", role: "audio-effect", url: expect.stringMatching(/^opfs:/), clapId: "com.acme.verb", name: "Acme Verb"})
        expect(stored).toContain("com.acme.verb")
        expect(await CatalogResolver.resolve(resolverSources, "community:tape-wobble"))
            .toEqual({type: "script", device: "Werkstatt", code: ScriptSources["tape-wobble"], name: "Tape Wobble"})
        expect(await CatalogResolver.resolve(resolverSources, "community:drone-organ")).toMatchObject({device: "Apparat"})
        await expect(CatalogResolver.resolve(resolverSources, "community:cleanup")).rejects.toThrow(/project script/)
        await expect(CatalogResolver.resolve(resolverSources, "wclap:nope")).rejects.toThrow(/Unknown WebCLAP/)
        await expect(CatalogResolver.resolve(resolverSources, "soundfont:nope")).rejects.toThrow(/Unknown soundfont/)
        await expect(CatalogResolver.resolve(resolverSources, "stock:Reverb")).rejects.toThrow(/Cannot add/)
    })
})

describe("CatalogCards", () => {
    it("renders WebCLAP cards with the parameters a loaded plugin reported", async () => {
        const verb = (await cards.card("wclap:com.acme.verb")).unwrap()
        expect(verb).toContain("# Acme Verb (WebCLAP audio-effect, wclap:com.acme.verb)")
        expect(verb).toContain("vendor: Acme | features: audio-effect, reverb")
        expect(verb).toContain("openDAW.add(id, unit, index?)")
        expect(verb).toContain("- Decay [7]: 2 \"2.0 s\" (0.1..20, default 2)")
        expect(verb).toContain("presets (await plugin.loadPreset(\"<name>\")): Hall")
        const synth = (await cards.card("wclap:com.acme.synth")).unwrap()
        expect(synth).toContain("openDAW.add(id, project)")
        expect(synth).toContain("parameters: unknown (the plugin could not be loaded here)")
        expect((await cards.card("wclap:nope")).isEmpty()).toBe(true)
    })

    it("keeps unavailable banks distinct from confirmed empty banks", async () => {
        const fallback = new CatalogCards({...resolverSources, describePlugin: async () => Option.wrap({parameters: []})}, [])
        const empty = new CatalogCards({...resolverSources, describePlugin: async () => Option.wrap({parameters: [], presets: []})}, [])
        expect((await fallback.card("wclap:com.acme.synth")).unwrap("fallback")).toContain("presets unavailable")
        expect((await empty.card("wclap:com.acme.synth")).unwrap("empty")).toContain("presets: none")
    })

    it("links long plugin lists to their navigable bank", async () => {
        const reference = new CatalogCards({...resolverSources,
            describePlugin: async source => Option.wrap({parameters: [], presets: await sources.pluginPresets(source)})
        }, [])
        const card = (await reference.card("wclap:com.acme.synth")).unwrap("Acme Synth")
        expect(card).toContain('browse_library({kind:"preset",device:id})')
        expect(card).not.toContain("query:")
    })

    it("hides placeholder slots, searches parameters by name, module or value text and lists enum values", async () => {
        const verb = (await cards.card("wclap:com.acme.verb")).unwrap()
        expect(verb).not.toContain("FX A1")
        expect(verb).toContain("2 unnamed placeholder slots hidden")
        expect(verb).toContain("- Filter/Type [9]: 1 \"LP\" (0..2, default 0) enum {0=HP|1=LP|2=BP}")
        const filter = (await cards.card("wclap:com.acme.verb", "filter")).unwrap()
        expect(filter).toContain("parameters matching 'filter'")
        expect(filter).toContain("Filter/Type")
        expect(filter).not.toContain("- Decay")
        expect((await cards.card("wclap:com.acme.verb", "bp|decay")).unwrap()).toMatch(/- Decay[\s\S]*- Filter\/Type/)
        expect((await cards.card("wclap:com.acme.verb", "chorus")).unwrap()).toContain("none of 5 matches 'chorus'")
        expect(verb).toContain("11=Shape 11|… 28 more: search \"Shape\"}")
        expect((await cards.card("wclap:com.acme.verb", "shape")).unwrap()).toContain("38=Shape 38|39=Shape 39}")
        expect(WclapCardParameters.isPlaceholder({path: "Osc 1/Pitch"})).toBe(false)
        expect(WclapCardParameters.isPlaceholder({path: "Param 12"})).toBe(true)
    })

    it("flags values without units and large boosts or cuts at the default", () => {
        const cautions = WclapCardParameters.cautions([
            {path: "Wow/Wobble Depth", value: 0.05, text: "0.05", default: 0.05},
            {path: "Saturation", value: 0, text: "1.0000", default: 0},
            {path: "Mode", value: 1, text: "2", default: 1, kind: "stepped"},
            {path: "EQ1/Gain", value: 0.9, text: "+17.4 dB", default: 0.9},
            {path: "EQ2/Gain", value: 0.5, text: "+17.4 dB", default: 0.2},
            {path: "Threshold", value: 0.1, text: "-24 dB", default: 0.1},
            {path: "Drive", value: 0.1, text: "+2 dB", default: 0.1}
        ])
        expect(cautions).toEqual([
            "no unit in the plugin's text (2): Wow/Wobble Depth \"0.05\", Saturation \"1.0000\"; the scale is the plugin's own",
            "large default boosts or cuts: EQ1/Gain \"+17.4 dB\""
        ])
    })

    it("renders community script cards with their declarations, project scripts with their source", async () => {
        const wobble = (await cards.card("community:tape-wobble")).unwrap()
        expect(wobble).toContain("author: Ada | tags: lo-fi, modulation")
        expect(wobble).toContain("// @param rate 0.1 20 2 exp Hz")
        expect(wobble).toContain("openDAW.add(id, unit, index?) (a Werkstatt)")
        const cleanup = (await cards.card("community:cleanup")).unwrap()
        expect(cleanup).toContain("not a device")
        expect(cleanup).toContain("project.openInStudio()")
        expect((await cards.card("manual:grooves")).unwrap()).toContain("Shuffle and swing.")
        expect(cards.topicListing()).toContain("grooves")
    })
})

describe("DeviceCatalog", () => {
    it("summarises a manual by its first sentence and example uses", () => {
        const markdown = "# Tidal\n\nA tempo-synced tremolo effect with\ncustomizable waveshape. More text.\n\n---\n\n" +
            "![screenshot](tidal.webp)\n\n## 0. Overview\n\nExample uses:\n\n- Classic tremolo effects\n" +
            "- Rhythmic amplitude gating: short rates\n\n---\n\n- not a use"
        expect(ManualSummary.of(markdown).unwrap()).toBe("A tempo-synced tremolo effect with customizable waveshape. " +
            "Uses: Classic tremolo effects; Rhythmic amplitude gating.")
        expect(ManualSummary.of("# Gate\n\nA **noise** gate.").unwrap()).toBe("A noise gate.")
    })
    it("lists devices by category", () => {
        const listing = devices.listing()
        expect(listing).toMatch(/instrument: .*Vaporisateur/)
        expect(listing).toMatch(/instrument: .*Tubular/)
        expect(listing).toMatch(/audio-effect: .*Compressor/)
        expect(listing).toMatch(/midi-effect: .*Arpeggio/)
    })

    it("renders a Vaporisateur card from the facade and the box fields", () => {
        const card = cardOf("Vaporisateur")
        expect(card).toContain("project.addInstrumentUnit(\"Vaporisateur\"")
        expect(card).toMatch(/- cutoff: float 20\.\.20000 exp Hz, default 8000: Filter cutoff in Hz/)
        expect(card).toMatch(/- oscillators\.N\.volume \[N=0\.\.1]: .*default -6\|-inf/)
        expect(card).toContain("lfo.rate")
        expect(card).toContain("voicingMode: VoicingMode{0=Monophonic,1=Polyphonic}")
        expect(card.length).toBeLessThan(6000)
    })

    it("renders a Tubular card with grouped operators", () => {
        const card = cardOf("tubular")
        expect(card).toMatch(/- operators\.N\.rate1 \[N=0\.\.5]: int/)
        expect(card).toContain("algorithm")
        expect(card.length).toBeLessThan(8000)
    })

    it("renders a Compressor card with side-chain and manual", async () => {
        const entry = devices.find("Compressor").unwrap()
        const card = devices.card(entry)
        expect(card).toContain("unit.addAudioEffect(\"Compressor\"")
        expect(card).toMatch(/- threshold: float -60\.\.0 dB, default -10/)
        expect(card).toContain("sideChain: Nullable<SideChainSource>")
        const manual = devices.manual(entry).unwrap()
        expect(manual).toContain("Squashes peaks.")
        expect(manual).not.toContain("webp")
    })

    it("renders the Apparat card with the programming guide and examples", () => {
        const entry = devices.find("Apparat").unwrap()
        const card = devices.card(entry)
        expect(card).toContain("## Programming guide")
        expect(card).toContain(apparatGuide.trim().slice(0, 60))
        expect(card).toContain("Simple Sine Synth")
        expect(card).toContain("code: string")
        const example = devices.example(entry, "simple sine").unwrap()
        expect(devices.example(entry, "simple-sine").unwrap("simple-sine")).toEqual(example)
        expect(example).toContain(simpleSine.split("\n")[1])
        expect(example).not.toContain("// @label")
        expect(devices.example(entry, "nope").isEmpty()).toBe(true)
    })

    it("shows the DSP library reference and collapses the linked library in examples", () => {
        const linked = ScriptDsp.link("// @label DSP Filter\nclass Processor { constructor() { this.filter = new Dsp.Svf() } process() {} }")
        const catalog = new DeviceCatalog(reference.declarations,
            {Apparat: {guide: ScriptDsp.reference("Apparat"), views: "", examples: [{name: "DSP Filter", code: linked}]}}, () => Option.None)
        const entry = catalog.find("Apparat").unwrap()
        const example = catalog.example(entry, "dsp filter").unwrap()
        expect(example).toContain("// openDAW DSP library v1: core, svf (collapsed here, linked automatically when assigned to device.code)")
        expect(example).toContain("this.filter = new Dsp.Svf()")
        expect(example).not.toContain("Dsp.Svf = class")
        expect(example).not.toContain("// @label")
        const relinked = ScriptDsp.link(example)
        expect(relinked).toContain("Dsp.Svf = class")
        expect(relinked).not.toContain("(collapsed")
        const card = catalog.card(entry)
        expect(card).toContain("## DSP library")
        expect(card).toContain("new Dsp.WavetableOsc(table)")
        expect(card).toContain("DSP Growl Bass")
    })

    it("states the Maximizer's ceiling limits and documents the soft clipper for Werkstatt", () => {
        expect(cardOf("Maximizer")).toMatch(/0 dBFS sample peak.*not oversampled.*true-peak/)
        expect(ScriptDsp.reference("Werkstatt")).toContain("DSP Soft Clipper")
        expect(cardOf("Compressor")).not.toContain("limits:")
    })

    it("appends the declarations of part types a device exposes", () => {
        const card = cardOf("Cubed")
        expect(card).toContain("part types:")
        expect(card).toContain("interface CubedPattern")
        expect(card).toContain("interface CubedStep")
        expect(card).toContain("slide: boolean")
        expect(cardOf("Playfield")).not.toContain("part types:\ninterface PlayfieldSlot")
        expect(cardOf("Tidal")).toMatch(/- rate: int .*1\/4, 3\/16/)
    })

    it("renders parts of container devices", () => {
        expect(cardOf("Playfield")).toMatch(/slot parameters \(PlayfieldSlot.*\n(.*\n)*- pitch: float/)
    })
})

describe("BrowseLibrary and GetStudioDocs", () => {
    const tools = [BrowseLibrary.create(sources), GetStudioDocs.create(devices, cards, reference)]

    it("preserves the library and legacy documentation schemas", () => {
        expect(tools.map(tool => tool.name)).toEqual(["browse_library", "get_studio_docs"])
        expect(tools.every(tool => tool.inputSchema.type === "object")).toBe(true)
    })

    it("shows devices and sound discovery in the text index without fetching any plugin", async () => {
        const wclaps = vi.fn(sources.wclaps)
        const tool = GetStudioDocs.create(devices, new CatalogCards({
            wclaps, scripts: sources.scripts, loadScript: resolverSources.loadScript, describePlugin: async () => Option.None
        }, []), reference)
        const index = await tool.execute({})
        expect(index.ok).toBe(true)
        expect(index.content).toHaveLength(1)
        const [block] = index.content
        if (block.type !== "inputText") {throw new Error("Expected a text index")}
        expect(block.text).toContain(devices.listing())
        expect(block.text).toContain('browse_library({kind:"instrument",source:"webclap"})')
        expect(block.text).toContain('browse_library({kind:"preset",device:id})')
        expect(block.text).toContain('browse_library({kind:"sample"})')
        expect(block.text).toContain("preview_sounds({bank:{device:id,folder:path},notes})")
        expect(block.text).toContain("openDAW.addSound(project, candidate.sound)")
        expect(block.text).toContain("params:[{path,value}]")
        expect(block.text).toContain("preview_sounds({sound:entry.sound})")
        expect(block.text).toContain("measurements")
        expect(await tool.execute({topic: "guide"})).toEqual(index)
        expect(await tool.execute({topic: "API index"})).toEqual(index)
        expect(wclaps).not.toHaveBeenCalled()
        expect(JSON.stringify(tool.inputSchema)).not.toContain("Apparat")
    })

    it("resolves the technical guides and rejects the retired production topic", async () => {
        const referenceTool = tools[1]
        expect((await referenceTool.execute({topic: "production"})).ok).toBe(false)
        const guides = {
            WebCLAP: ["nextCursor", "loadPreset", "Plucks/ACME", "preview_sounds", "compare_project_changes"],
            routing: ["addGroupUnit", "addAuxUnit", "addSend", "compressor.sideChain", "compare_project_changes"],
            sounds: ["openDAW.addSound", "unit.setSound", "PPQN.SemiQuaver", "startStep", "lengthSteps"],
            "reference-audio": ["sample:<uuid>", "referenceAt", "LUFS"],
            analysis: ["lufsPerBar", "sustainDb"],
            probing: ["THD", "RT60"]
        }
        for (const [topic, terms] of Object.entries(guides)) {
            const result = await referenceTool.execute({topic})
            expect(result.ok).toBe(true)
            const [block] = result.content
            if (block.type !== "inputText") {throw new Error("Expected a guide")}
            for (const term of terms) {expect(block.text).toContain(term)}
        }
    })

    it("executes", async () => {
        const [browse, docs] = tools
        expect((await browse.execute({kind: "nope"})).ok).toBe(false)
        expect((await browse.execute({source: "nope"})).ok).toBe(false)
        const listed = await browse.execute({kind: "cartridge"})
        expect(listed.ok).toBe(true)
        const effects = await browse.execute({kind: "audio-effect", source: "webclap"})
        expect(JSON.stringify(effects.content)).toContain("wclap:com.acme.verb")
        const plugin = await docs.execute({device: "wclap:com.acme.verb"})
        expect(JSON.stringify(plugin.content)).toContain("Decay")
        expect((await docs.execute({device: "community:nope"})).ok).toBe(false)
        const stock = await docs.execute({device: "stock:Compressor"})
        expect(JSON.stringify(stock.content)).not.toContain("## Manual")
        const wclapHost = await docs.execute({device: "Wclap"})
        expect(JSON.stringify(wclapHost.content)).toContain("openDAW.add(\\\"wclap:<clapId>\\\"")
        const unknown = await docs.execute({device: "Nope"})
        expect(JSON.stringify(unknown.content)).toContain("Unknown device")
        const manual = await docs.execute({device: "Compressor", section: "manual"})
        expect(JSON.stringify(manual.content)).toContain("## Manual")
        const compact = JSON.stringify((await docs.execute({device: "Apparat"})).content)
        expect(compact).toContain("## Programming guide")
        expect(compact).not.toContain("Squashes peaks.")
        expect(compact).not.toContain("Draw with")
        expect(compact).toContain("section \\\"views\\\" custom-view guide")
        const views = JSON.stringify((await docs.execute({device: "Apparat", section: "views"})).content)
        expect(views).toContain("Draw with")
        expect(views).not.toContain("## Programming guide")
        expect(JSON.stringify((await docs.execute({device: "Apparat", section: "manual"})).content)).toContain("Squashes peaks.")
        const full = JSON.stringify((await docs.execute({device: "Apparat", section: "full"})).content)
        expect(full).toContain("Draw with")
        expect(full).toContain("Squashes peaks.")
        expect((await docs.execute({device: "Apparat", section: "nope"})).ok).toBe(false)
        const index = await docs.execute({})
        expect(JSON.stringify(index.content)).toContain("Entry points")
        const missing = await docs.execute({topic: "Regionz"})
        expect(missing.ok).toBe(false)
    })
})
