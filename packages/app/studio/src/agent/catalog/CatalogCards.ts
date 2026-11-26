import {Option} from "@opendaw/lib-std"
import type {JsonObject} from "@opendaw/studio-codex"
import type {CommunityScript} from "@/opendaw-api/CommunityIndex"
import type {WclapSource} from "./AssetCatalog"
import {CatalogResolver} from "./CatalogResolver"

export interface CardSources {
    wclaps(): Promise<ReadonlyArray<WclapSource>>
    scripts(): Promise<ReadonlyArray<CommunityScript>>
    loadScript(script: CommunityScript): Promise<string>
    // the parameters a loaded plugin with this clap id reported in the open project
    loadedParameters(clapId: string): ReadonlyArray<JsonObject>
}

export type ManualTopic = { readonly slug: string, readonly title: string, readonly markdown: string }

const Declaration = /^\/\/ @(label|param|sample|sidechain|latency|view|window|collection|field|record|buffer|stream)\b.*$/gm

const MaxSource = 8_000

// device_reference cards for catalogue ids (wclap:, community:) and manual topics (manual:<slug>)
export class CatalogCards {
    readonly #sources: CardSources
    readonly #topics: ReadonlyArray<ManualTopic>

    constructor(sources: CardSources, topics: ReadonlyArray<ManualTopic>) {
        this.#sources = sources
        this.#topics = topics
    }

    get topics(): ReadonlyArray<ManualTopic> {return this.#topics}

    topicListing(): string {
        return `manual topics (device_reference({device: "manual:<slug>"})): ${this.#topics.map(({slug}) => slug).join(", ")}`
    }

    handles(id: string): boolean {return /^(wclap|community|manual):/.test(id)}

    async card(id: string): Promise<Option<string>> {
        const separator = id.indexOf(":")
        const key = id.slice(separator + 1).trim()
        switch (id.slice(0, separator)) {
            case "wclap":
                return (await CatalogResolver.findWclap(this.#sources, key)).map(source => this.#wclapCard(source))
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

    #wclapCard({wclap: {name, description, info, local, license}, role}: WclapSource): string {
        const target = role === "instrument" ? "project" : "unit, index?"
        const features = info.features.filter(feature => !feature.startsWith("opendaw:"))
        const parameters = this.#sources.loadedParameters(info.clapId)
        const lines = [
            `# ${name} (WebCLAP ${role}, wclap:${info.clapId})`,
            `vendor: ${info.vendor} | features: ${features.join(", ")} | ${local ? "stored on this device" : "openDAW catalogue"}` +
            (license.length > 0 ? ` | license: ${license}` : ""),
            description,
            `create: const plugin = await openDAW.add("wclap:${info.clapId}", ${target}) (the studio downloads and loads it after apply)`
        ]
        if (parameters.length > 0) {
            lines.push("parameters (label: min..max, default):",
                ...parameters.map(({label, min, max, default: value}) => `- ${String(label)}: ${String(min)}..${String(max)}, default ${String(value)}`),
                "set: plugin.parameter(\"<label>\").value = x | automate: unit.addValueTrack(plugin.parameter(\"<label>\"), \"value\")")
        } else {
            lines.push("parameters: unknown until the plugin is loaded in the project. run_script lists them in `plugins` " +
                "after the run that adds it; then plugin.parameter(\"<label>\").value = x and unit.addValueTrack(plugin.parameter(\"<label>\"), \"value\")")
        }
        lines.push("how the studio hosts WebCLAPs: device_reference({device: \"Wclap\"})")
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
                "Adapt it in run_script (it uses the same scripting API). Source:",
                source.length > MaxSource ? `${source.slice(0, MaxSource)}\n… [truncated]` : source)
            return lines.join("\n")
        }
        const device = target === "apparat" ? "Apparat" : target === "werkstatt" ? "Werkstatt" : "Spielwerk"
        const declarations = source.match(Declaration) ?? []
        lines.push(
            `create: const device = await openDAW.add("community:${slug}", ${device === "Apparat" ? "project" : "unit, index?"}) (a ${device})`,
            ...(declarations.length > 0 ? ["declarations:", ...declarations] : []),
            "set: device.parameter(\"<label>\").value = x | automate: unit.addValueTrack(device.parameter(\"<label>\"), \"value\")",
            `the code is device.code; device_reference({device: "${device}"}) has the programming guide`)
        return lines.filter(line => line.length > 0).join("\n")
    }
}
