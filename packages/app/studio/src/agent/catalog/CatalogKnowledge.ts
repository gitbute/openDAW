import {Option} from "@opendaw/lib-std"
import {DeviceManualUrls, PluginCatalogue, ScriptDsp} from "@opendaw/studio-adapters"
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
import werkstattGuide from "@/ui/devices/audio-effects/werkstatt-starter-prompt.txt?raw"
import spielwerkGuide from "@/ui/devices/midi-effects/spielwerk-starter-prompt.txt?raw"
import viewsGuide from "@/ui/devices/script-views-prompt.txt?raw"
import {ScriptEntryPointDocs} from "@/ui/devices/script-entry-points"
import {ApiReference, GuideChapter} from "./ApiReference"
import {DeviceCatalog, ManualLoader, ScriptDeviceDocs} from "./DeviceCatalog"
import type {ManualTopic} from "./CatalogCards"
import {ScriptEntryPointSummary} from "./ScriptEntryPointSummary"
import {ApparatExamples, SpielwerkExamples, WerkstattExamples} from "./ScriptExamples"

const GuideFiles: ReadonlyArray<[string, string]> = [
    ["01-getting-started", guide01], ["02-time-and-units", guide02], ["03-project-tree", guide03],
    ["04-parameters", guide04], ["05-automation-and-modulation", guide05], ["06-samples-and-audio", guide06],
    ["07-validation", guide07], ["08-globals", guide08], ["09-cookbook", guide09]
]

const scriptGuide = (starter: string, entryPoints: string, dsp: string, routing: string = ""): string =>
    [starter.trim(), entryPoints, dsp, routing].filter(part => part.length > 0).join("\n\n")

const SidechainRouting = "## Routing a // @sidechain from edit_project\n" +
    "device.sidechain(\"<name>\").source = kickUnit (a unit, instrument or effect, null disconnects), or device.sideChain = kickUnit " +
    "for the first declared one. Assign the code first to declare the inputs. get_studio_docs({topic:\"ScriptSidechain\"})."

const ScriptDocs: Readonly<Record<string, ScriptDeviceDocs>> = {
    Apparat: {
        guide: scriptGuide(apparatGuide, ScriptEntryPointSummary.of(ScriptEntryPointDocs.apparat), ScriptDsp.reference("Apparat"), SidechainRouting),
        views: viewsGuide, examples: ApparatExamples
    },
    Werkstatt: {
        guide: scriptGuide(werkstattGuide, ScriptEntryPointSummary.of(ScriptEntryPointDocs.werkstatt), ScriptDsp.reference("Werkstatt"), SidechainRouting),
        views: viewsGuide, examples: WerkstattExamples
    },
    Spielwerk: {
        guide: scriptGuide(spielwerkGuide, ScriptEntryPointSummary.of(ScriptEntryPointDocs.spielwerk), ""),
        views: viewsGuide, examples: SpielwerkExamples
    }
}

const ManualUrls: Readonly<Record<string, string>> = {
    ...DeviceManualUrls, Composite: DeviceManualUrls.AudioEffectComposite, StereoSplit: DeviceManualUrls.StereoComposite,
    Cubed: "manuals/devices/instruments/cubed", Korpus: "manuals/devices/instruments/korpus", WclapMidi: DeviceManualUrls.Wclap
}

const ManualFiles: Readonly<Record<string, string>> = import.meta.glob<string>(
    "../../../../manual/public/devices/**/*.md", {query: "?raw", import: "default", eager: true})

const TopicFiles: Readonly<Record<string, string>> = import.meta.glob<string>(
    "../../../../manual/public/{community-scripts,community-webclaps,device-browser,grooves,key-and-chords,mastering,group-bus,delay-compensation}.md",
    {query: "?raw", import: "default", eager: true})

const loadManual: ManualLoader = (key: string): Option<string> => {
    const url = PluginCatalogue.byKey(key).mapOr(plugin => plugin.manual, ManualUrls[key])
    if (typeof url !== "string") {return Option.None}
    return Option.wrap(ManualFiles[`../../../../manual/public/${url.replace(/^manuals\//, "")}.md`])
}

// what the agent knows without the studio: the scripting API, device cards and manual topics
export namespace CatalogKnowledge {
    export const Topics: ReadonlyArray<ManualTopic> = Object.entries(TopicFiles)
        .map(([path, markdown]) => ({
            slug: path.replace(/^.*\/([^/]+)\.md$/, "$1"),
            title: markdown.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? "",
            markdown: markdown.replace(/^!\[.*\]\(.*\)\s*$/gm, "").replace(/\n{3,}/g, "\n\n").trim()
        }))
        .toSorted((left, right) => left.slug.localeCompare(right.slug))

    class Knowledge {
        readonly reference: ApiReference
        readonly devices: DeviceCatalog

        constructor() {
            this.reference = new ApiReference(declarations, GuideFiles.map(([name, markdown]) => GuideChapter.parse(name, markdown)))
            this.devices = new DeviceCatalog(this.reference.declarations, ScriptDocs, loadManual)
        }
    }

    let knowledge: Option<Knowledge> = Option.None

    const shared = (): Knowledge => knowledge.match({
        none: () => {
            const created = new Knowledge()
            knowledge = Option.wrap(created)
            return created
        },
        some: existing => existing
    })

    export const reference = (): ApiReference => shared().reference
    export const devices = (): DeviceCatalog => shared().devices
}
