import {ProductionGuides} from "../ProductionGuides"
import {isAbsent, isDefined, Optional, Provider} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentTool, AgentToolResult, JsonObject, JsonValue} from "@/agent/AgentTool"
import {AssetCatalog, AssetKinds, AssetOrigins, AssetSources} from "./AssetCatalog"
import {CardSection, CardSections, DeviceCatalog} from "./DeviceCatalog"
import {CatalogPage} from "./CatalogPage"
import {CatalogCards} from "./CatalogCards"
import {ApiReference} from "./ApiReference"

const optString = (args: JsonObject, key: string): Optional<string> => {
    const value: Optional<JsonValue> = args[key]
    return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined
}

const isCardSection = (value: string): value is CardSection => CardSections.some(section => section === value)

export namespace CatalogTools {
    export const browse = (sources: AssetSources): AgentTool => ({
        name: "browse",
        description: 'Choose sounds here. Start with {kind:"instrument",source:"webclap"}, then {kind:"preset",device:id} '
            + 'for a plugin bank (may download the bundle). Add folder for its patches. {kind:"sample"} lists sample sources. '
            + 'Use {} for all kinds including effects, soundfonts and scripts. Pass the bank device and folder or an entry’s '
            + 'sound to preview_sounds. Keep IDs and paths verbatim. Page with the same arguments and cursor=nextCursor '
            + 'until omitted. If unavailable lists missing sources, restart without cursor after recovery.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                kind: {type: "string", enum: [...AssetKinds], description: "Catalogue kind from the root listing"},
                source: {type: "string", enum: [...AssetOrigins], description: "Source within the kind"},
                device: {type: "string", description: "Preset group key, chains, or a wclap:<id> from an instrument or effect"},
                folder: {type: "string", description: "Full folder path from a sample source or preset bank"},
                cursor: {type: "string", description: "Opaque nextCursor from the same listing"}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            if (["query", "tags", "offset", "limit"].some(key => Object.hasOwn(args, key))) {
                return AgentToolResult.failure("Browse by source or folder and continue with cursor.")
            }
            const {device, folder, cursor} = args
            const kind = AssetKinds.find(value => value === args.kind)
            const source = AssetOrigins.find(value => value === args.source)
            if (Object.hasOwn(args, "cursor") && (typeof cursor !== "string" || cursor.length === 0)) {
                return AgentToolResult.failure(CatalogPage.CursorError)
            }
            if (Object.hasOwn(args, "kind") && isAbsent(kind)) {
                return AgentToolResult.failure(`kind must be one of ${AssetKinds.join(", ")}`)
            }
            if (Object.hasOwn(args, "source") && isAbsent(source)) {
                return AgentToolResult.failure(`source must be one of ${AssetOrigins.join(", ")}`)
            }
            if (Object.hasOwn(args, "device") && (typeof device !== "string" || device.length === 0)) {
                return AgentToolResult.failure("device must be a non-empty string")
            }
            if (Object.hasOwn(args, "folder") && (typeof folder !== "string" || folder.length === 0)) {
                return AgentToolResult.failure("folder must be a non-empty string")
            }
            const listed = await Promises.tryCatch(AssetCatalog.browse(sources, {
                kind, source, device: typeof device === "string" ? device : undefined,
                folder: typeof folder === "string" ? folder : undefined, cursor: typeof cursor === "string" ? cursor : undefined
            }))
            return listed.status === "resolved"
                ? AgentToolResult.json(listed.value)
                : AgentToolResult.failure(`Cannot browse: ${String(listed.error)}`)
        }
    })

    export const reference = (catalog: DeviceCatalog, cards: CatalogCards, api: ApiReference, library?: Provider<JsonObject>): AgentTool => ({
        name: "reference",
        description: "Look up a scripting type, method or chapter with topic, or a device’s controls and examples with device. "
            + "Use topic 'sounds' for addSound and setSound, 'routing' for groups, sends and sidechains. "
            + "No arguments returns the API index. Choose sounds with browse_library. WebCLAP cards may download a bundle.",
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
            const requested = optString(args, "device")
            const listing = (): string => `${catalog.listing()}\n${cards.topicListing()}`
            const topic = optString(args, "topic")
            if (isDefined(requested) && isDefined(topic)) {return AgentToolResult.failure("Choose device or topic")}
            if (!isDefined(requested)) {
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
                const card = await Promises.tryCatch(cards.card(device, optString(args, "search")))
                if (card.status === "rejected") {return AgentToolResult.failure(`Cannot load '${device}': ${String(card.error)}`)}
                return card.value.match({
                    none: () => AgentToolResult.failure(`Unknown id '${device}'. Find ids with browse_library.\n${cards.topicListing()}`),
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
                                `Call get_studio_docs({device: "${entry.key}"}) for the list.`),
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
