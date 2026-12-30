import {Hash, int, isAbsent, isDefined, Optional, panic, tryCatch} from "@opendaw/lib-std"
import type {ScriptHostProtocol} from "@opendaw/studio-scripting"
import {OdplugCatalog} from "@/agent/catalog/OdplugCatalog"
import {CatalogPage} from "@/agent/catalog/CatalogPage"
import {WclapInspection} from "@/agent/catalog/WclapInspection"
import {RenderDeadline} from "@/agent/listen/RenderDeadline"
import {AgentJson, JsonObject} from "@/agent/AgentTool"
import type {SoundPreviewRequest} from "./SoundPreviewSpec"

export namespace PreviewBank {
    export const MaxCount = 6
    export const Properties: JsonObject = {
        bank: {
            type: "object", additionalProperties: false, required: ["device"],
            description: "Sample across folders, or restrict to an exact folder and its descendants.",
            properties: {
                device: {type: "string", description: "Installed odPlug or WebCLAP instrument ID from browse_library."},
                folder: {type: "string", description: "Full folder path from browse_library."}
            }
        },
        count: {type: "integer", minimum: 1, maximum: MaxCount, description: "Bank patches per page (default 6)."},
        cursor: {type: "string", description: "Repeat the same bank with nextCursor from preview_sounds."}
    }

    const sequence = (names: ReadonlyArray<string>, folder: Optional<string>): ReadonlyArray<string> => {
        const groups = new Map<string, Array<string>>()
        for (const preset of Array.from(new Set(names)).sort()) {
            const parent = CatalogPage.folderOf(preset)
            if (isDefined(folder) && parent !== folder && !parent.startsWith(folder + "/")) {continue}
            const group = groups.get(parent)
            if (isAbsent(group)) {groups.set(parent, [preset])} else {group.push(preset)}
        }
        const rounds: Array<Array<string>> = []
        groups.forEach(group => group.forEach((preset, index) => (rounds[index] ??= []).push(preset)))
        return rounds.flat()
    }

    const offsetOf = (scope: string, cursor: string, total: int): int => {
        const decoded = tryCatch(() => atob(cursor))
        if (decoded.status === "failure") {return panic(CatalogPage.CursorError)}
        const offset = Number(decoded.value.split(":")[1])
        if (!Number.isInteger(offset) || offset <= 0 || offset >= total || btoa(scope + ":" + offset) !== cursor) {
            return panic(CatalogPage.CursorError)
        }
        return offset
    }

    export const load = async (host: ScriptHostProtocol, {bank, count = MaxCount, cursor}: JsonObject,
                               request: SoundPreviewRequest, signal?: AbortSignal) => {
        if (!AgentJson.isJsonObject(bank) || Object.keys(bank).some(key => key !== "device" && key !== "folder")) {
            return panic("'bank' takes {device, folder?}")
        }
        const {device, folder} = bank
        if (typeof device !== "string" || !/^(odplug|wclap):\S/.test(device)) {
            return panic("'bank.device' must be a WebCLAP instrument ID (wclap:<clapId>) or odplug:<id>")
        }
        if (Object.hasOwn(bank, "folder") && (typeof folder !== "string" || folder.length === 0)) {
            return panic("'bank.folder' must be an exact folder path")
        }
        if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > MaxCount) {
            return panic(`'count' must be an integer from 1 to ${MaxCount}`)
        }
        if (isDefined(cursor) && typeof cursor !== "string") {return panic(CatalogPage.CursorError)}
        const path = typeof folder === "string" ? folder : undefined
        const {plugin, names} = await RenderDeadline.run(40, signal, async loading => {
            if (device.startsWith("odplug:")) {
                const {role, names} = await OdplugCatalog.bank(device)
                if (role !== "instrument") {return panic(`'${device}' is not an instrument`)}
                return {plugin: undefined, names}
            }
            const plugin = await host.fetchAddition(device)
            loading.throwIfAborted()
            if (plugin.type !== "wclap" || plugin.role !== "instrument" || device !== "wclap:" + plugin.clapId) {
                return panic(`'${device}' is not a WebCLAP instrument`)
            }
            return {plugin, names: await WclapInspection.presets(plugin.url, plugin.clapId)}
        })
        if (names.length === 0) {return panic(`'${device}' has no readable presets`)}
        const ordered = sequence(names, path)
        if (ordered.length === 0) {return panic(`Unknown folder '${path}' in '${device}'`)}
        const bytes = new TextEncoder().encode(JSON.stringify([device, path, ordered]))
        const scope = Hash.toString(await Hash.fromBuffers(bytes.buffer))
        const offset = typeof cursor === "string" ? offsetOf(scope, cursor, ordered.length) : 0
        const end = offset + count
        const variations = ordered.slice(offset, end).map(preset => ({
            label: preset, sound: {device, preset, code: undefined, params: []}, effects: request.effects
        }))
        const preview = {bank, total: ordered.length, ...(end < ordered.length ? {nextCursor: btoa(scope + ":" + end)} : {})}
        return {
            request: {...request, variations}, preview,
            host: isDefined(plugin) ? {...host, fetchAddition: async (id: string, preset?: string) =>
                id === device ? plugin : host.fetchAddition(id, preset)} : host
        }
    }
}
