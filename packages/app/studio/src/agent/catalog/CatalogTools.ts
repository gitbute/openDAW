import {int, isDefined, Optional} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentTool, AgentToolResult, JsonObject, JsonValue} from "@opendaw/studio-codex"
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
        description: "Search the studio's whole catalogue with ids exactly as a script needs them: stock devices " +
            "(stock:<Key>), presets (preset:<uuid>, stock and user, with tags), WebCLAP plugins (wclap:<clapId>), " +
            "community device scripts (community:<slug>), soundfonts (soundfont:<uuid>), samples (sample:<uuid>) and " +
            "Tubular DX7 cartridges. kind instrument/audio-effect/midi-effect returns everything that can fill that slot. " +
            "A kind without a query lists everything of that kind (raise limit to see all), so list a slot instead of " +
            "guessing keywords. query matches any of its words, ranked by how many match. " +
            "Add any device id with `await openDAW.add(id, project | unit, index?)` in run_script; every result carries `usage`.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                kind: {type: "string", enum: [...AssetKinds], description: "What to list (default: everything)"},
                source: {type: "string", enum: [...AssetOrigins], description: "Where it comes from"},
                query: {type: "string", description: "Words matched against name/description/vendor/author/tags; any word matches, more matches rank first"},
                tags: {type: "array", items: {type: "string"}, description: "Tags every result must have, e.g. [\"reverb\"]"},
                device: {type: "string", description: "Host device key, e.g. Vaporisateur, Compressor, Apparat, Wclap"},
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
                query: optString(args, "query"), device: optString(args, "device"), limit: optInt(args, "limit"),
                tags: Array.isArray(tags) ? tags.filter((tag: JsonValue): tag is string => typeof tag === "string") : undefined
            }))
            return listed.status === "resolved"
                ? AgentToolResult.json(listed.value)
                : AgentToolResult.failure(`Cannot browse: ${String(listed.error)}`)
        }
    })

    export const deviceReference = (catalog: DeviceCatalog, cards: CatalogCards): AgentTool => ({
        name: "device_reference",
        description: "Compact card for a device type (instrument, audio or MIDI effect): how to create it in a script, " +
            "every automatable parameter path with type, range, unit, default and meaning, then its user manual. Apparat/Werkstatt/Spielwerk " +
            "cards carry the processor API (keyAt/chordAt, @sidechain, @latency), the Dsp library and example names " +
            "(pass `example` for code); their custom-view guide and manual come with section 'views' / 'manual' / 'full'. Also takes browse ids: wclap:<clapId> " +
            "(plugin card with its named parameters and presets; 'search' narrows the parameters), community:<slug> (script card with its declarations), and " +
            "manual:<slug> for manual topics (grooves, key-and-chords, mastering, ...). No device: list all.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                device: {type: "string", description: "Device key (Vaporisateur, Compressor, Apparat) or id (stock:, wclap:, community:, manual:)"},
                example: {type: "string", description: "Script devices only: example name to return its code"},
                section: {type: "string", enum: [...CardSections], description: "Stock devices: card (default), views (script devices' custom-view guide), manual, full"},
                search: {type: "string", description: "wclap: cards only: list just the parameters whose name, module or value texts contain this (several terms with |, e.g. 'filter|cutoff')"}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const requested = optString(args, "device")
            const listing = (): string => `${catalog.listing()}\n${cards.topicListing()}`
            if (!isDefined(requested)) {return AgentToolResult.text(listing())}
            const device = requested.replace(/^stock:/, "")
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
                                `Call device_reference({device: "${entry.key}"}) for the list.`),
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

    export const apiReference = (reference: ApiReference): AgentTool => ({
        name: "api_reference",
        description: "openDAW scripting API reference. No topic: compact index of guide chapters and entry points. " +
            "Topic: a guide chapter (number or title) or a symbol/member (NoteRegion, AudioUnit, Project.addInstrumentUnit) " +
            "returning the chapter or the declaration with JSDoc; 'members:<Type>' (members:WclapEffect) lists all its " +
            "properties and methods, inherited ones included.",
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                topic: {type: "string", description: "Guide chapter or API symbol"}
            }
        },
        execute: async (args: JsonObject): Promise<AgentToolResult> => {
            const topic = optString(args, "topic")
            if (!isDefined(topic)) {return AgentToolResult.text(reference.overview())}
            return reference.lookup(topic).match({
                none: () => {
                    const suggestions = reference.suggestions(topic)
                    return AgentToolResult.failure(`No chapter or symbol '${topic}'.` +
                        (suggestions.length > 0 ? ` Did you mean: ${suggestions.join(", ")}?` : " Call api_reference() for the index."))
                },
                some: text => AgentToolResult.text(text)
            })
        }
    })
}
