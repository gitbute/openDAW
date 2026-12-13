import {ProductionGuides} from "../ProductionGuides"
import {int, isDefined, Optional} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentTool, AgentToolResult, JsonObject, JsonValue} from "@/agent/AgentTool"
import {AssetCatalog, AssetKind, AssetKinds, AssetOrigin, AssetOrigins, AssetSources} from "./AssetCatalog"
import {CardSection, CardSections, DeviceCatalog} from "./DeviceCatalog"
import {CatalogCards} from "./CatalogCards"
import {ApiReference} from "./ApiReference"

const optString = (args: JsonObject, key: string): Optional<string> => {
    const value: Optional<JsonValue> = args[key]
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

const optInt = (args: JsonObject, key: string): Optional<int> => {
    const value: Optional<JsonValue> = args[key]
    return typeof value === "number" && Number.isFinite(value) ? Math.round(value) : undefined
}

const isAssetKind = (value: Optional<string>): value is AssetKind =>
    isDefined(value) && AssetKinds.some(kind => kind === value)

const isCardSection = (value: string): value is CardSection => CardSections.some(section => section === value)

const isAssetOrigin =(value: Optional<string>): value is AssetOrigin =>
    isDefined(value) && AssetOrigins.some(origin => origin === value)

export namespace CatalogTools {
    export const browse = (sources: AssetSources): AgentTool => ({
        name: "browse",
        description: "Search by musical role (kind=instrument, query=bass or brass). Mixes stock, presets, WebCLAP, scripts and soundfonts. Use id as audition device. Search a plugin bank with kind=preset and device=wclap:<id>. For drums try kind=sample, source=stock.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                kind: {type: "string", enum: [...AssetKinds], description: "What to list (default: everything)"},
                source: {type: "string", enum: [...AssetOrigins], description: "Where it comes from"},
                query: {type: "string", description: "Words matched against name/description/vendor/author/tags; any word matches, more matches rank first"},
                tags: {type: "array", items: {type: "string"}, description: "Tags every result must have, e.g. [\"reverb\"]"},
                device: {type: "string", description: "Host key or exact wclap:<id> for a plugin’s own preset library"},
                offset: {type: "integer", minimum: 0, description: "Use nextOffset for another page of the same search"},
                limit: {type: "integer", minimum: 1, maximum: AssetCatalog.MaxLimit, description: `Max items (default ${AssetCatalog.DefaultLimit}); prefer a query over a high limit`}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const kind = optString(args, "kind")
            if (isDefined(kind) && !isAssetKind(kind)) {return AgentToolResult.failure(`kind must be one of ${AssetKinds.join(", ")}`)}
            const source = optString(args, "source")
            if (isDefined(source) && !isAssetOrigin(source)) {
                return AgentToolResult.failure(`source must be one of ${AssetOrigins.join(", ")}`)
            }
            const tags: Optional<JsonValue> = args.tags
            const listed = await Promises.tryCatch(AssetCatalog.browse(sources, {
                kind: isAssetKind(kind) ? kind : undefined, source: isAssetOrigin(source) ? source : undefined,
                query: optString(args, "query"), device: optString(args, "device"), limit: optInt(args, "limit"), offset: optInt(args, "offset"),
                tags: Array.isArray(tags) ? tags.filter((tag: JsonValue): tag is string => typeof tag === "string") : undefined
            }))
            return listed.status === "resolved"
                ? AgentToolResult.json(listed.value)
                : AgentToolResult.failure(`Cannot browse: ${String(listed.error)}`)
        }
    })

    export const reference = (catalog: DeviceCatalog, cards: CatalogCards, api: ApiReference): AgentTool => ({
        name: "reference",
        description: "Call with no arguments for the scripting index. Use topic for chapters or methods, device for controls, manuals and examples.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                topic: {type: "string", description: "guide, 1 (getting started), 9 (cookbook), production, reference-audio, WebCLAP, analysis, probing, devices, symbol, Type.member or members:Type"},
                device: {type: "string", description: "Device key (Vaporisateur, Compressor, Apparat) or id (stock:, wclap:, community:, manual:)"},
                example: {type: "string", description: "Script devices only: example name to return its code"},
                section: {type: "string", enum: [...CardSections], description: "Stock devices: card (default), views (script devices' custom-view guide), manual, full"},
                search: {type: "string", description: "wclap: cards only: list just the parameters whose name, module or value texts contain this (several terms with |, e.g. 'filter|cutoff')"}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const requested = optString(args, "device")
            const listing = (): string => `${catalog.listing()}\n${cards.topicListing()}`
            const topic = optString(args, "topic")
            if (isDefined(requested) && isDefined(topic)) {return AgentToolResult.failure("Choose device or topic")}
            if (!isDefined(requested)) {
                if (isDefined(args.search) || isDefined(args.example) || isDefined(args.section)) {
                    return AgentToolResult.failure("Specify a device for search, example or section")
                }
                if (topic === "devices") {return AgentToolResult.text(listing())}
                if (!isDefined(topic)) {return AgentToolResult.text(api.overview())}
                if (/^w(eb)?clap$/i.test(topic)) {return AgentToolResult.text(ProductionGuides.webclap)}
                const guide = ProductionGuides.get(topic)
                if (guide.nonEmpty()) {return AgentToolResult.text(guide.unwrap())}
                return api.lookup(topic).match({
                    none: () => {
                        const suggestions = api.suggestions(topic)
                        return AgentToolResult.failure(`No chapter or symbol '${topic}'.` +
                            (suggestions.length > 0 ? ` Did you mean: ${suggestions.slice(0, 5).join(", ")}?` : "") + " Call reference() for the index.")
                    },
                    some: text => AgentToolResult.text(text)
                })
            }
            const key = requested.replace(/^stock:/, "")
            const device = /^webclap$/i.test(key) ? "Wclap" : key
            if (cards.handles(device)) {
                const card = await Promises.tryCatch(cards.card(device, optString(args, "search")))
                if (card.status === "rejected") {return AgentToolResult.failure(`Cannot load '${device}': ${String(card.error)}`)}
                return card.value.match({
                    none: () => AgentToolResult.failure(`Unknown id '${device}'. Find ids with browse.\n${cards.topicListing()}`),
                    some: text => AgentToolResult.text(text)
                })
            }
            return catalog.find(device).match({
                none: () => Promise.resolve(AgentToolResult.text(`Unknown device '${device}'.\n${listing()}`)),
                some: async entry => {
                    const example = optString(args, "example")
                    if (isDefined(example)) {
                        return catalog.example(entry, example).match({
                            none: () => AgentToolResult.failure(`No example '${example}' for ${entry.key}. ` +
                                `Call reference({device: "${entry.key}"}) for the list.`),
                            some: code => AgentToolResult.text(code)
                        })
                    }
                    const section = optString(args, "section") ?? "card"
                    if (!isCardSection(section)) {return AgentToolResult.failure(`section must be one of ${CardSections.join(", ")}`)}
                    return AgentToolResult.text(catalog.reference(entry, section))
                }
            })
        }
    })
}
