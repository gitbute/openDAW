import {isAbsent} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {AgentJson, AgentTool, AgentToolResult, JsonObject} from "@/agent/AgentTool"
import {AssetCatalog, AssetKinds, AssetOrigins, AssetSources} from "./AssetCatalog"
import {CatalogPage} from "./CatalogPage"
import {CatalogControls} from "./CatalogControls"

export namespace BrowseLibrary {
    export const create = (sources: AssetSources, controls?: CatalogControls.Sources): AgentTool => ({
        name: "browse_library",
        description: 'List plugins with {kind:"instrument",source:"odplug"} or source:"webclap". Only installed odPlugs can play. '
            + 'Open a bank with {kind:"preset",device:id} '
            + '(may download the bundle). Add folder for its patches. {kind:"sample"} lists sample sources. '
            + 'For controls use {controls:["stock:Revamp","stock:Compressor"]} or {controls:[id]} for one odPlug or WebCLAP '
            + '(may download a bundle). Add module from modules to get its paths for sound.params:[{path,value}]. '
            + 'Use {} for all kinds including effects, soundfonts and scripts. Pass the bank device and folder or an entry’s '
            + 'sound to preview_sounds. Keep IDs and paths verbatim. Page with the same arguments and cursor=nextCursor '
            + 'until omitted. If unavailable lists missing sources, restart without cursor after recovery.',
        inputSchema: {
            type: "object",
            additionalProperties: false,
            properties: {
                kind: {type: "string", enum: [...AssetKinds], description: "Catalogue kind from the root listing"},
                source: {type: "string", enum: [...AssetOrigins], description: "Source within the kind"},
                device: {type: "string", description: "Preset group key, chains, or an odplug:<id> or wclap:<id> from an instrument or effect"},
                folder: {type: "string", description: "Full folder path from a sample source or preset bank"},
                controls: {
                    type: "array", items: {type: "string", minLength: 1}, minItems: 1, maxItems: CatalogControls.BatchSize,
                    description: "Up to four stock IDs including script processors, or one odPlug or WebCLAP ID. Use separately from kind."
                },
                module: {type: "string", description: "Exact WebCLAP module from a controls listing, empty for ungrouped parameters"},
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
            if (Object.hasOwn(args, "controls") || Object.hasOwn(args, "module")) {
                if (isAbsent(controls)) {return AgentToolResult.failure("Device control inspection is unavailable here")}
                const result = await Promises.tryCatch(CatalogControls.list(controls, args))
                return result.status === "resolved"
                    ? AgentToolResult.json(result.value)
                    : AgentToolResult.failure(AgentJson.errorMessage(result.error))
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
}
