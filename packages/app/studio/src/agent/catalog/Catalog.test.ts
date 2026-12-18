import {describe, expect, it, vi} from "vitest"
import {Option, UUID} from "@opendaw/lib-std"
import {JsonObject} from "@/agent/AgentTool"
import type {PresetEntry} from "@opendaw/studio-core"
import type {Sample} from "@opendaw/studio-adapters"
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
import {AssetCatalog, AssetSources, DeviceRole, WclapSource} from "./AssetCatalog"
import {DeviceCatalog, ManualSummary} from "./DeviceCatalog"
import {CatalogTools} from "./CatalogTools"
import {CatalogCards, WclapCardParameters} from "./CatalogCards"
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

const preset = (name: string, category: PresetEntry["category"], device: string, source: "stock" | "user"): PresetEntry => {
    const common = {uuid: UUID.toString(UUID.generate()), name, description: `${name} sound`, created: 0, modified: 0, source}
    switch (category) {
        case "instrument": return {...common, category, device: device as "Vaporisateur"}
        case "audio-effect": return {...common, category, device: device as "Compressor"}
        default: return {...common, category: "audio-effect-chain"}
    }
}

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
        {key: "Vaporisateur", role: "instrument", brief: "Classic subtractive synthesizer. More.", tags: ["synth", "subtractive"]},
        {key: "Korpus", role: "instrument", brief: "Struck, plucked, blown and bowed physical models", tags: []},
        {key: "Reverb", role: "audio-effect", brief: "A reverb.", tags: ["reverb", "space"]},
        {key: "Arpeggio", role: "midi-effect", brief: "Arpeggiator.", tags: ["arpeggiator", "pattern"]}
    ],
    presets: async () => [
        preset("Warm Pad", "instrument", "Vaporisateur", "stock"),
        preset("Acid Lead", "instrument", "Vaporisateur", "user"),
        preset("Glue", "audio-effect", "Compressor", "stock"),
        preset("Bus Chain", "audio-effect-chain", "", "stock")
    ],
    samples: {
        stock: async () => [
            {uuid: UUID.toString(UUID.generate()), name: "Kick 909", bpm: 0, duration: 0.4567, sample_rate: 44100, origin: "openDAW"}
        ],
        user: async () => [
            {uuid: UUID.toString(UUID.generate()), name: "Break 120", bpm: 120, duration: 8, sample_rate: 44100, origin: "import"}
        ],
        community: async () => []
    },
    pluginPresets: async () => [...Array.from({length: 70}, (_, index) => "Bass " + index), "Leads/Glass", "Pads/Glass"],
    soundfonts: async () => [
        {soundfont: {uuid: soundfontId, name: "Piano", size: 2048, url: "", license: "CC0", origin: "openDAW"}, local: false}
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
        ? Option.wrap({parameters: [{path: "Decay", id: 7, value: 2, text: "2.0 s", min: 0.1, max: 20, default: 2},
            {path: "Filter/Type", id: 9, value: 1, text: "LP", min: 0, max: 2, default: 0, kind: "enum", steps: "0=HP|1=LP|2=BP"},
            {path: "Shaper/Shape", id: 11, value: 0, text: "Off", min: 0, max: 1, default: 0, kind: "stepped",
                steps: Array.from({length: 40}, (_, index) => `${index}=Shape ${index}`).join("|")},
            {path: "FX A1 -#3032550496", id: 3032550496, value: 0, min: 0, max: 1, default: 0},
            {path: "FX A1 -#3032550497", id: 3032550497, value: 0, min: 0, max: 1, default: 0}], presets: ["Hall"]})
        : Option.None
}, [{slug: "grooves", title: "Grooves", markdown: "# Grooves\n\nShuffle and swing."}])

const itemsOf = (result: JsonObject): ReadonlyArray<Record<string, unknown>> => result.items as ReadonlyArray<Record<string, unknown>>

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
        const overview = reference.overview()
        // next-release added openDrum, Sampler, Guitar, Surgeon and dialog types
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

describe("AssetCatalog", () => {
    it("filters presets by device and query with user presets first", async () => {
        const result = await AssetCatalog.browse(sources, {kind: "preset", device: "vaporisateur"})
        const items = itemsOf(result)
        expect(items.map(item => item.name)).toEqual(["Acid Lead", "Warm Pad"])
        expect(Object.keys(items[0]).sort()).toEqual(["brief", "category", "device", "id", "name", "source"])
        expect(items[0].id).toMatch(/^preset:[0-9a-f-]{36}$/)
        expect(JSON.stringify(result.usage)).toContain("openDAW.applyPreset")
        const chains = await AssetCatalog.browse(sources, {kind: "preset", query: "chain"})
        expect(chains.total).toBe(1)
    })

    it("limits results and reports the total and counts", async () => {
        const result = await AssetCatalog.browse(sources, {kind: "preset", limit: 2})
        expect(result.total).toBe(4)
        expect(result.shown).toBe(2)
        expect(itemsOf(result).length).toBe(2)
        expect(result.hint).toBeDefined()
        expect(result.counts).toEqual({preset: 4})
    })

    it("lists samples, soundfonts and cartridge voices with stable ids", async () => {
        const samples = await AssetCatalog.browse(sources, {kind: "sample", query: "kick"})
        expect(samples.items).toEqual([{id: expect.stringMatching(/^sample:/), name: "Kick 909", seconds: 0.46, source: "stock"}])
        expect(itemsOf(await AssetCatalog.browse(sources, {kind: "sample", source: "user"}))).toEqual([
            {id: expect.stringMatching(/^sample:/), name: "Break 120", bpm: 120, seconds: 8}
        ])
        const soundfonts = await AssetCatalog.browse(sources, {kind: "soundfont"})
        expect(itemsOf(soundfonts)[0].id).toBe(`soundfont:${soundfontId}`)
        expect(JSON.stringify(soundfonts.usage)).toContain("soundfont.file")
        const voices = await AssetCatalog.browse(sources, {kind: "cartridge", query: "rh"})
        expect(voices.items).toEqual([{id: "cartridge:Tubular Classics", cartridge: "Tubular Classics", author: "openDAW", voices: "0:Rhodes, 1:Soft Rhds"}])
        expect(JSON.stringify(voices.usage)).toContain("loadTubularVoice")
    })

    it("uses each bundled plugin's description for search and reference", async () => {
        const plugin = (clapId: string, name: string, description: string) =>
            ({clapId, name, vendor: "Acme", description, features: ["audio-effect", "opendaw:device-panel"]})
        const bundle = {
            uuid: UUID.toString(UUID.generate()), name: "Basics", description: "Reverb and chorus",
            size: 100, credits: "", license: "MIT", url: "", supersedes: [],
            plugins: [plugin("room", "Room", "Network reverb"), plugin("wide", "Wide", "Stereo chorus")]
        }
        const wclaps = async (): Promise<ReadonlyArray<WclapSource>> =>
            WclapIndex.devices(bundle).map(wclap => ({wclap, role: "audio-effect"}))
        const result = await AssetCatalog.browse({...sources, wclaps}, {kind: "wclap", query: "reverb"})
        expect(itemsOf(result)).toMatchObject([{id: "wclap:room", brief: "Network reverb", tags: "audio-effect"}])
        const reference = new CatalogCards({...resolverSources, wclaps, describePlugin: async () => Option.None}, [])
        const card = (await reference.card("wclap:wide")).unwrap("wide")
        expect(card).toContain("Stereo chorus")
        expect(card).not.toMatch(/reverb|opendaw:device-panel/i)
        expect(WclapIndex.devices({...bundle, plugins: [bundle.plugins[0]]})[0].description).toBe(bundle.description)
        const legacy = {...bundle, plugins: bundle.plugins.map(info => ({...info, description: ""}))}
        expect(WclapIndex.devices(legacy)[0].description).toBe(bundle.description)
    })

    it("lists WebCLAPs and community scripts with their ids, roles and tags", async () => {
        const plugins = itemsOf(await AssetCatalog.browse(sources, {kind: "wclap"}))
        expect(plugins.map(item => item.id)).toEqual(["wclap:org.local.fx", "wclap:com.acme.arp", "wclap:com.acme.synth", "wclap:com.acme.verb"])
        expect(plugins[2]).toEqual({
            id: "wclap:com.acme.synth", role: "instrument", name: "Acme Synth", vendor: "Acme", source: "webclap",
            brief: "Acme Synth is a plugin.", tags: "instrument, synthesizer"
        })
        expect(itemsOf(await AssetCatalog.browse(sources, {kind: "wclap", source: "user"})).map(item => item.id)).toEqual(["wclap:org.local.fx"])
        const scriptItems = itemsOf(await AssetCatalog.browse(sources, {kind: "script"}))
        expect(scriptItems.map(item => [item.id, item.device])).toEqual([
            ["community:cleanup", "project"], ["community:drone-organ", "Apparat"], ["community:euclid", "Spielwerk"],
            ["community:tape-wobble", "Werkstatt"]
        ])
        expect(itemsOf(await AssetCatalog.browse(sources, {source: "community", tags: ["Lo-Fi"]})).map(item => item.id))
            .toEqual(["community:tape-wobble"])
    })

    it("fills a slot from every source: stock, presets, plugins, scripts, soundfonts", async () => {
        const instruments = await AssetCatalog.browse(sources, {kind: "instrument"})
        expect(itemsOf(instruments).map(item => item.id)).toEqual([
            "stock:Korpus", expect.stringMatching(/^preset:/), "wclap:com.acme.synth", "community:drone-organ",
            `soundfont:${soundfontId}`, "stock:Vaporisateur", expect.stringMatching(/^preset:/)
        ])
        const page = await AssetCatalog.browse(sources, {kind: "instrument", limit: 3})
        expect(page.nextOffset).toBe(3)
        expect(itemsOf(page)[2].id).toBe("wclap:com.acme.synth")
        const rest = await AssetCatalog.browse(sources, {kind: "instrument", offset: 3})
        expect([...itemsOf(page), ...itemsOf(rest)].map(item => item.name)).toEqual(itemsOf(instruments).map(item => item.name))
        expect(rest.nextOffset).toBeUndefined()
        expect(instruments.counts).toEqual({instrument: 2, preset: 2, wclap: 1, script: 1, soundfont: 1})
        const reverbs = itemsOf(await AssetCatalog.browse(sources, {kind: "audio-effect", tags: ["reverb"]}))
        expect(reverbs.map(item => item.id)).toEqual(["stock:Reverb", "wclap:com.acme.verb"])
        const midi = itemsOf(await AssetCatalog.browse(sources, {kind: "midi-effect", query: "arp"}))
        expect(midi.map(item => item.id)).toEqual(["stock:Arpeggio", "wclap:com.acme.arp"])
        const stock = itemsOf(await AssetCatalog.browse(sources, {source: "stock", query: "synth"}))
        expect(stock.map(item => item.id)).toEqual(["stock:Vaporisateur"])
    })

    it("lists stock devices without hitting the network and bounds a stuck source", async () => {
        const soundfonts = vi.fn(() => Promise.withResolvers<ReadonlyArray<never>>().promise)
        const wclaps = vi.fn(sources.wclaps)
        const offline = {...sources, soundfonts, wclaps}
        const devices = await AssetCatalog.browse(offline, {kind: "device", source: "stock"})
        expect(itemsOf(devices).map(item => item.id)).toContain("stock:Vaporisateur")
        expect(soundfonts).not.toHaveBeenCalled()
        expect(wclaps).not.toHaveBeenCalled()
        vi.useFakeTimers()
        const pending = AssetCatalog.browse(offline, {kind: "instrument", source: "stock"})
        await vi.advanceTimersByTimeAsync(3000)
        const result = await pending.finally(() => vi.useRealTimers())
        expect(result.unavailable).toContain("soundfont")
        expect(itemsOf(result).map(item => item.id)).toContain("stock:Vaporisateur")
    })

    it("shares a library scan across parallel sample lookups and retries after timeout", async () => {
        const samples = vi.fn(sources.samples.stock)
        const library = {...sources, samples: {...sources.samples, stock: samples}}
        const browse = (query: string) => AssetCatalog.browse(library, {kind: "sample", query})
        vi.useFakeTimers()
        samples.mockImplementationOnce(() => Promise.withResolvers<ReadonlyArray<Sample>>().promise)
        const waiting = Promise.all([browse("kick"), browse("hat")])
        await vi.advanceTimersByTimeAsync(3000)
        const stalled = await waiting.finally(() => vi.useRealTimers())
        expect(stalled.every(result => result.unavailable === "could not load: stock samples (timeout)")).toBe(true)
        expect(samples).toHaveBeenCalledTimes(1)
        const [kick, loop] = await Promise.all([browse("kick"), browse("break")])
        expect(samples).toHaveBeenCalledTimes(2)
        expect(itemsOf(kick)[0].name).toBe("Kick 909")
        expect(itemsOf(loop)[0].name).toBe("Break 120")
        expect(JSON.stringify(kick.usage)).toContain("audition({sound")
    })

    it("keeps stock drums when local storage stalls and skips other sources on a stock search", async () => {
        const user = vi.fn(() => Promise.withResolvers<ReadonlyArray<Sample>>().promise)
        const community = vi.fn(sources.samples.community)
        const library = {...sources, samples: {...sources.samples, user, community}}
        const stock = await AssetCatalog.browse(library, {kind: "sample", source: "stock"})
        expect(itemsOf(stock)[0].name).toBe("Kick 909")
        expect(user).not.toHaveBeenCalled()
        expect(community).not.toHaveBeenCalled()
        vi.useFakeTimers()
        const pending = AssetCatalog.browse(library, {kind: "sample"})
        await vi.advanceTimersByTimeAsync(3000)
        const result = await pending.finally(() => vi.useRealTimers())
        expect(itemsOf(result)[0].name).toBe("Kick 909")
        expect(result.unavailable).toContain("user samples (timeout)")
    })

    it("deduplicates cached samples and preserves community origin", async () => {
        const stock = await sources.samples.stock()
        const community: Sample = {...stock[0], uuid: UUID.toString(UUID.generate()), name: "Chime", origin: "community"}
        const library = {...sources, samples: {
            stock: async () => stock, community: async () => [community], user: async () => [...stock, community]
        }}
        const result = await AssetCatalog.browse(library, {kind: "sample"})
        expect(result.total).toBe(2)
        expect(itemsOf(result).find(item => item.name === "Chime")?.source).toBe("community")
    })

    it("searches beyond the WebCLAP card preview and returns usable sound options", async () => {
        const device = "wclap:com.acme.synth"
        const result = await AssetCatalog.browse(sources, {kind: "preset", device, query: "glass", limit: 1})
        expect(result.total).toBe(2)
        expect(result.items).toEqual([{device, preset: "Leads/Glass"}])
        expect(result.nextOffset).toBe(1)
        const next = await AssetCatalog.browse(sources, {kind: "preset", device, query: "glass", offset: 1})
        expect(next.items).toEqual([{device, preset: "Pads/Glass"}])
        await expect(AssetCatalog.browse(sources, {kind: "preset", device: "wclap:unknown"})).rejects.toThrow(/Unknown WebCLAP/)
    })

    it("reports sources that failed to load and keeps the rest", async () => {
        const broken: AssetSources = {...sources, wclaps: () => Promise.reject(new Error("offline"))}
        const result = await AssetCatalog.browse(broken, {kind: "audio-effect"})
        expect(result.unavailable).toBe("could not load: wclap")
        expect(itemsOf(result).map(item => item.id)).toContain("stock:Reverb")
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
        expect(verb).toContain("openDAW.add(\"wclap:com.acme.verb\", unit, index?)")
        expect(verb).toContain("- Decay [7]: 2 \"2.0 s\" (0.1..20, default 2)")
        expect(verb).toContain("presets (await plugin.loadPreset(\"<name>\")): Hall")
        const synth = (await cards.card("wclap:com.acme.synth")).unwrap()
        expect(synth).toContain("openDAW.add(\"wclap:com.acme.synth\", project)")
        expect(synth).toContain("parameters: unknown (the plugin could not be loaded here)")
        expect((await cards.card("wclap:nope")).isEmpty()).toBe(true)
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
            "no unit in the plugin's text (2): Wow/Wobble Depth \"0.05\", Saturation \"1.0000\"; the scale is the plugin's own, measure with probe/analyze before trusting a number",
            "risky defaults (large boost or cut out of the box): EQ1/Gain \"+17.4 dB\"; set them deliberately"
        ])
    })

    it("renders community script cards with their declarations, project scripts with their source", async () => {
        const wobble = (await cards.card("community:tape-wobble")).unwrap()
        expect(wobble).toContain("author: Ada | tags: lo-fi, modulation")
        expect(wobble).toContain("// @param rate 0.1 20 2 exp Hz")
        expect(wobble).toContain("openDAW.add(\"community:tape-wobble\", unit, index?) (a Werkstatt)")
        const cleanup = (await cards.card("community:cleanup")).unwrap()
        expect(cleanup).toContain("not a device")
        expect(cleanup).toContain("project.openInStudio()")
        expect((await cards.card("manual:grooves")).unwrap()).toContain("Shuffle and swing.")
        expect(cards.topicListing()).toContain("grooves")
    })
})

describe("AssetCatalog query", () => {
    it("matches any query word and ranks by how many match", async () => {
        const items = itemsOf(await AssetCatalog.browse(sources, {kind: "instrument", query: "psy acme synth"}))
        expect(items.map(item => item.id).slice(0, 2)).toEqual(["wclap:com.acme.synth", "stock:Vaporisateur"])
        expect(itemsOf(await AssetCatalog.browse(sources, {kind: "instrument", query: "psy"}))).toEqual([])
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
        expect(cardOf("Maximizer")).toMatch(/0 dBFS sample peak.*not oversampled.*ZL Limiter/)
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

describe("CatalogTools", () => {
    const tools = [CatalogTools.browse(sources), CatalogTools.reference(devices, cards, reference)]

    it("declares object schemas", () => {
        expect(tools.every(tool => tool.inputSchema.type === "object")).toBe(true)
    })

    it("keeps the production workflow inside a short preview and resolves WebCLAP by name", async () => {
        const guide = await tools[1].execute({topic: "production"})
        const block = guide.content[0]
        if (block.type !== "inputText") {throw new Error("Expected a guide")}
        expect(block.text.length).toBeLessThan(2800)
        expect(block.text).toContain("spectrogram")
        expect(block.text).toContain("audio(block)")
        const plugin = await tools[1].execute({topic: "WebCLAP"})
        expect(JSON.stringify(plugin.content)).toContain("loadPreset")
        expect((await tools[1].execute({topic: "reference-audio"})).ok).toBe(true)
    })

    it("executes", async () => {
        const [browse, device] = tools
        const api = device
        expect((await browse.execute({kind: "nope"})).ok).toBe(false)
        expect((await browse.execute({source: "nope"})).ok).toBe(false)
        const listed = await browse.execute({kind: "cartridge"})
        expect(listed.ok).toBe(true)
        const tagged = await browse.execute({tags: ["reverb"], source: "webclap"})
        expect(JSON.stringify(tagged.content)).toContain("wclap:com.acme.verb")
        const plugin = await device.execute({device: "wclap:com.acme.verb"})
        expect(JSON.stringify(plugin.content)).toContain("Decay")
        expect((await device.execute({device: "community:nope"})).ok).toBe(false)
        const stock = await device.execute({device: "stock:Compressor"})
        expect(JSON.stringify(stock.content)).not.toContain("## Manual")
        const wclapHost = await device.execute({device: "Wclap"})
        expect(JSON.stringify(wclapHost.content)).toContain("openDAW.add(\\\"wclap:<clapId>\\\"")
        const unknown = await device.execute({device: "Nope"})
        expect(JSON.stringify(unknown.content)).toContain("Unknown device")
        const manual = await device.execute({device: "Compressor", section: "manual"})
        expect(JSON.stringify(manual.content)).toContain("## Manual")
        const compact = JSON.stringify((await device.execute({device: "Apparat"})).content)
        expect(compact).toContain("## Programming guide")
        expect(compact).not.toContain("Squashes peaks.")
        expect(compact).not.toContain("Draw with")
        expect(compact).toContain("section \\\"views\\\" custom-view guide")
        const views = JSON.stringify((await device.execute({device: "Apparat", section: "views"})).content)
        expect(views).toContain("Draw with")
        expect(views).not.toContain("## Programming guide")
        expect(JSON.stringify((await device.execute({device: "Apparat", section: "manual"})).content)).toContain("Squashes peaks.")
        const full = JSON.stringify((await device.execute({device: "Apparat", section: "full"})).content)
        expect(full).toContain("Draw with")
        expect(full).toContain("Squashes peaks.")
        expect((await device.execute({device: "Apparat", section: "nope"})).ok).toBe(false)
        const index = await api.execute({})
        expect(JSON.stringify(index.content)).toContain("Entry points")
        const missing = await api.execute({topic: "Regionz"})
        expect(missing.ok).toBe(false)
    })
})
