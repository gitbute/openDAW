import {ProductionGuides} from "../ProductionGuides"
import {isAbsent, isDefined, Option, Provider} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentTool, AgentToolResult, JsonObject, JsonValue} from "@/agent/AgentTool"
import {CardSection, CardSections, DeviceCatalog} from "./DeviceCatalog"
import {CatalogCards} from "./CatalogCards"
import {ApiReference} from "./ApiReference"

const optString = (value: JsonValue): Option<string> => {
    const trimmed = typeof value === "string" ? value.trim() : ""
    return trimmed.length > 0 ? Option.wrap(trimmed) : Option.None
}

const isCardSection = (value: string): value is CardSection => CardSections.some(section => section === value)

export namespace GetStudioDocs {
    export const create = (catalog: DeviceCatalog, cards: CatalogCards, api: ApiReference, library?: Provider<JsonObject>): AgentTool => ({
        name: "get_studio_docs",
        description: "Look up a scripting type, method or chapter with topic, or a device’s controls and examples with device. "
            + "Use topic 'sounds' for addSound and setSound, 'routing' for groups, sends and sidechains. "
            + "No arguments returns the API index. Find IDs with browse_library. WebCLAP cards may download a bundle.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                topic: {type: "string", description: "guide, 1 (getting started), 9 (cookbook), routing, sounds, reference-audio, WebCLAP, analysis, probing, devices, symbol, Type.member or members:Type"},
                device: {type: "string", description: "Device key from get_studio_docs() or id (stock:, wclap:, community:, manual:)"},
                example: {type: "string", description: "Script devices only: example name to return its code"},
                section: {type: "string", enum: [...CardSections], description: "Stock devices: card (default), views (script devices' custom-view guide), manual, full"},
                search: {type: "string", description: "wclap: cards only: list just the parameters whose name, module or value texts contain this (several terms with |, e.g. 'filter|cutoff')"}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const requested = optString(args.device).unwrapOrUndefined()
            const listing = (): string => `${catalog.listing()}\n${cards.topicListing()}`
            const topic = optString(args.topic).unwrapOrUndefined()
            if (isDefined(requested) && isDefined(topic)) {return AgentToolResult.failure("Choose device or topic")}
            if (isAbsent(requested)) {
                if (isDefined(args.search) || isDefined(args.example) || isDefined(args.section)) {
                    return AgentToolResult.failure("Specify a device for search, example or section")
                }
                if (topic === "devices") {return AgentToolResult.text(listing())}
                if (isAbsent(topic) || /^(guide|api index)$/i.test(topic)) {
                    const index = api.overview(catalog)
                    return AgentToolResult.text(isDefined(library) ? `${index}\nLibrary data\n${JSON.stringify(library())}` : index)
                }
                if (/^w(eb)?clap$/i.test(topic)) {return AgentToolResult.text(ProductionGuides.webclap)}
                const guide = ProductionGuides.get(topic)
                if (guide.nonEmpty()) {return AgentToolResult.text(guide.unwrap())}
                return api.lookup(topic, catalog).match({
                    none: () => {
                        const suggestions = api.suggestions(topic)
                        return AgentToolResult.failure(`No chapter or symbol '${topic}'.` +
                            (suggestions.length > 0 ? ` Did you mean: ${suggestions.slice(0, 5).join(", ")}?` : "") + " Call get_studio_docs() for the index.")
                    },
                    some: text => AgentToolResult.text(text)
                })
            }
            const key = requested.replace(/^stock:/, "")
            const device = /^webclap$/i.test(key) ? "Wclap" : key
            if (cards.handles(device)) {
                const card = await Promises.tryCatch(cards.card(device, optString(args.search).unwrapOrUndefined()))
                if (card.status === "rejected") {return AgentToolResult.failure(`Cannot load '${device}': ${String(card.error)}`)}
                return card.value.match({
                    none: () => AgentToolResult.failure(`Unknown id '${device}'. Find ids with browse_library.\n${cards.topicListing()}`),
                    some: text => AgentToolResult.text(text)
                })
            }
            return catalog.find(device).match({
                none: () => Promise.resolve(AgentToolResult.text(`Unknown device '${device}'.\n${listing()}`)),
                some: async entry => {
                    const example = optString(args.example).unwrapOrUndefined()
                    if (isDefined(example)) {
                        return catalog.example(entry, example).match({
                            none: () => AgentToolResult.failure(`No example '${example}' for ${entry.key}. ` +
                                `Call get_studio_docs({device: "${entry.key}"}) for the list.`),
                            some: code => AgentToolResult.text(code)
                        })
                    }
                    const section = optString(args.section).unwrapOrElse("card")
                    if (!isCardSection(section)) {return AgentToolResult.failure(`section must be one of ${CardSections.join(", ")}`)}
                    return AgentToolResult.text(catalog.reference(entry, section))
                }
            })
        }
    })
}
