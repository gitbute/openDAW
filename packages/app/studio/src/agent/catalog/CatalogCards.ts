import {isDefined, Option, Optional} from "@opendaw/lib-std"
import type {JsonObject} from "@/agent/AgentTool"
import type {CommunityScript} from "@/opendaw-api/CommunityIndex"
import {WclapIndex} from "@/opendaw-api/WclapIndex"
import type {WclapSource} from "./AssetCatalog"
import {CatalogResolver} from "./CatalogResolver"
import {WclapFacts} from "./WclapFacts"
import {WclapPlugins} from "./WclapPlugins"

export interface CardSources {
    wclaps(): Promise<ReadonlyArray<WclapSource>>
    scripts(): Promise<ReadonlyArray<CommunityScript>>
    loadScript(script: CommunityScript): Promise<string>
    // the plugin's parameters (WclapPlugins.describe) and presets, from an instance of its own or the open project
    describePlugin(source: WclapSource): Promise<Option<PluginDescription>>
}

export type PluginDescription = { readonly parameters: ReadonlyArray<JsonObject>, readonly presets: ReadonlyArray<string> }

const MaxCardParameters = 200
const MaxCardPresets = 60

const MaxListedSteps = 12

// all steps when searched, else the first ones and how to see the rest
const stepsText = (steps: string, path: string, all: boolean): string => {
    const entries = steps.split("|")
    if (all || entries.length <= MaxListedSteps) {return steps}
    const label = path.split("/").at(-1) ?? path
    return `${entries.slice(0, MaxListedSteps).join("|")}|… ${entries.length - MaxListedSteps} more: search "${label}"`
}

const parameterLine = ({path, id, value, text, min, max, default: defaultValue, kind, steps}: JsonObject, all: boolean): string =>
    `- ${String(path)} [${String(id)}]: ${String(value)}${typeof text === "string" ? ` "${text}"` : ""} ` +
    `(${String(min)}..${String(max)}, default ${String(defaultValue)})` +
    (typeof kind === "string" ? ` ${kind}` : "") + (typeof steps === "string" ? ` {${stepsText(steps, String(path), all)}}` : "")

export type ParameterSelection = { readonly shown: ReadonlyArray<JsonObject>, readonly hidden: number, readonly matched: boolean }

export namespace WclapCardParameters {
    export const isPlaceholder = ({path}: JsonObject): boolean => typeof path === "string" && WclapPlugins.isPlaceholder(path)

    /** Named parameters only; with a search, those whose path (module/name), id or value texts contain one of its '|' terms. */
    export const select = (parameters: ReadonlyArray<JsonObject>, search: Optional<string>): ParameterSelection => {
        const named = parameters.filter(parameter => !isPlaceholder(parameter))
        const terms = (search ?? "").toLowerCase().split("|").map(term => term.trim()).filter(term => term.length > 0)
        if (terms.length === 0) {return {shown: named, hidden: parameters.length - named.length, matched: true}}
        const found = named.filter(({path, id, steps}) =>
            terms.some(term => [path, id, steps].some(value => isDefined(value) && String(value).toLowerCase().includes(term))))
        return {shown: found, hidden: parameters.length - named.length, matched: found.length > 0}
    }

    const BareNumber = /^\s*[-+]?\d+(\.\d+)?\s*$/
    const Decibels = /([-+]?\d+(?:\.\d+)?)\s*dB\b/i
    const NotALevel = /thresh|ceil|floor|range|knee|limit|attack|release|min|max|gate|output|makeup|volume|trim|mix/i
    const RiskyDb = 6
    const MaxCautioned = 6

    const listed = (entries: ReadonlyArray<JsonObject>): string => entries.slice(0, MaxCautioned)
        .map(({path, text}) => `${String(path)} "${String(text)}"`).join(", ") + (entries.length > MaxCautioned ? `, … ${entries.length - MaxCautioned} more` : "")

    /** What a card should warn about: continuous values shown without a unit, large boosts or cuts at the default. */
    export const cautions = (parameters: ReadonlyArray<JsonObject>): ReadonlyArray<string> => {
        const named = parameters.filter(parameter => !isPlaceholder(parameter) && typeof parameter.text === "string")
        const bare = named.filter(({kind, text}) => !isDefined(kind) && BareNumber.test(String(text)))
        const risky = named.filter(({path, text, value, default: defaultValue}) => {
            const decibels = String(text).match(Decibels)
            return value === defaultValue && isDefined(decibels) && Math.abs(Number(decibels[1])) >= RiskyDb && !NotALevel.test(String(path))
        })
        return [
            ...(bare.length > 0 ? [`no unit in the plugin's text (${bare.length}): ${listed(bare)}; the scale is the plugin's own, measure with probe/analyze before trusting a number`] : []),
            ...(risky.length > 0 ? [`risky defaults (large boost or cut out of the box): ${listed(risky)}; set them deliberately`] : [])
        ]
    }
}

export type ManualTopic = { readonly slug: string, readonly title: string, readonly markdown: string }

const Declaration = /^\/\/ @(label|param|sample|sidechain|latency|view|window|collection|field|record|buffer|stream)\b.*$/gm

const MaxSource = 8_000

// reference cards for catalogue ids (wclap:, community:) and manual topics (manual:<slug>)
export class CatalogCards {
    readonly #sources: CardSources
    readonly #topics: ReadonlyArray<ManualTopic>

    constructor(sources: CardSources, topics: ReadonlyArray<ManualTopic>) {
        this.#sources = sources
        this.#topics = topics
    }

    get topics(): ReadonlyArray<ManualTopic> {return this.#topics}

    topicListing(): string {
        return `manual topics (reference({device: "manual:<slug>"})): ${this.#topics.map(({slug}) => slug).join(", ")}`
    }

    handles(id: string): boolean {return /^(wclap|community|manual):/.test(id)}

    async card(id: string, search?: string): Promise<Option<string>> {
        const separator = id.indexOf(":")
        const key = id.slice(separator + 1).trim()
        switch (id.slice(0, separator)) {
            case "wclap": {
                const source = await CatalogResolver.findWclap(this.#sources, key)
                if (source.isEmpty()) {return Option.None}
                return Option.wrap(await this.#wclapCard(source.unwrap(), search))
            }
            case "community": {
                const script = await CatalogResolver.findScript(this.#sources, key)
                if (script.isEmpty()) {return Option.None}
                return Option.wrap(await this.#scriptCard(script.unwrap()))
            }
            case "manual":
                return Option.wrap(this.#topics.find(topic => topic.slug === key.toLowerCase())).map(topic => topic.markdown)
            default:
                return Option.None
        }
    }

    async #wclapCard(source: WclapSource, search: Optional<string>): Promise<string> {
        const {wclap: {name, description, info, local, license}, role} = source
        const target = role === "instrument" ? "project" : "unit, index?"
        const features = WclapIndex.tagsOf(info)
        const described = await this.#sources.describePlugin(source)
        const lines = [
            `# ${name} (WebCLAP ${role}, wclap:${info.clapId})`,
            `vendor: ${info.vendor} | features: ${features.join(", ")} | ${local ? "stored on this device" : "openDAW catalogue"}` +
            (license.length > 0 ? ` | license: ${license}` : ""),
            description,
            `create: const plugin = await openDAW.add("wclap:${info.clapId}", ${target}); await plugin.ready() (parameters in the same run)`,
            ...WclapFacts.of(info.clapId)
        ]
        if (described.isEmpty()) {
            lines.push("parameters: unknown (the plugin could not be loaded here); await plugin.ready() in a script lists them")
        } else {
            const {parameters, presets} = described.unwrap()
            const {shown, hidden, matched} = WclapCardParameters.select(parameters, search)
            const scope = isDefined(search) ? ` matching '${search}'` : ""
            lines.push(`parameters${scope} (path [id]: value "text" (min..max, default) kind {value=text steps}), values in the plugin's own units:`,
                ...(matched ? [] : [`none of ${parameters.length} matches '${search}'; search by name or module (several terms with |), or omit search`]),
                ...shown.slice(0, MaxCardParameters).map(parameter => parameterLine(parameter, isDefined(search))),
                ...(shown.length > MaxCardParameters
                    ? [`… ${shown.length - MaxCardParameters} more: reference({device: "wclap:${info.clapId}", search: "<name or module>"})` +
                    ", several terms with | (\"Filter|Waveshaper\"), or plugin.parameters in a script"] : []),
                ...(hidden > 0 ? [`${hidden} unnamed placeholder slots hidden (still in plugin.parameters)`] : []),
                ...WclapCardParameters.cautions(parameters),
                `set: ${WclapPlugins.Usage}`,
                presets.length > 0
                    ? `presets (await plugin.loadPreset("<name>")): ${presets.slice(0, MaxCardPresets).join(", ")}` +
                    (presets.length > MaxCardPresets ? `, … ${presets.length - MaxCardPresets} more. Search with browse({kind:"preset",device:"wclap:${info.clapId}",query:"..."})` : "")
                    : "presets: none the studio can read (neither clap.preset-discovery nor preset files in the bundle)")
        }
        lines.push("how the studio hosts WebCLAPs: reference({device: \"Wclap\"})")
        return lines.filter(line => line.length > 0).join("\n")
    }

    async #scriptCard(script: CommunityScript): Promise<string> {
        const {name, slug, description, author, tags, license, target} = script
        const lines = [
            `# ${name} (community ${target} script, community:${slug})`,
            `author: ${author.name} | tags: ${tags.join(", ")} | license: ${license}`,
            description
        ]
        const source = await this.#sources.loadScript(script)
        if (target === "project") {
            lines.push("A project script (it edits a whole project), not a device: openDAW.add cannot install it. " +
                "Adapt it in edit (it uses the same scripting API). Source:",
                source.length > MaxSource ? `${source.slice(0, MaxSource)}\n… [truncated]` : source)
            return lines.join("\n")
        }
        const device = target === "apparat" ? "Apparat" : target === "werkstatt" ? "Werkstatt" : "Spielwerk"
        const declarations = source.match(Declaration) ?? []
        lines.push(
            `create: const device = await openDAW.add("community:${slug}", ${device === "Apparat" ? "project" : "unit, index?"}) (a ${device})`,
            ...(declarations.length > 0 ? ["declarations:", ...declarations] : []),
            "set: device.parameter(\"<label>\").value = x | automate: unit.addValueTrack(device.parameter(\"<label>\"), \"value\")",
            ...(declarations.some(line => line.startsWith("// @sidechain"))
                ? ["route: device.sidechain(\"<name>\").source = <unit, instrument or effect> (device.sideChain for the first)"] : []),
            `the code is device.code; reference({device: "${device}"}) has the programming guide`)
        return lines.filter(line => line.length > 0).join("\n")
    }
}
