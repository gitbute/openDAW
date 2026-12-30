import {int, isAbsent, isDefined, tryCatch} from "@opendaw/lib-std"
import type {JsonObject} from "@/agent/AgentTool"
import type {BrowseRequest} from "./AssetCatalog"

type Group = {readonly type: "group", readonly count?: int, readonly installed?: int} & Pick<BrowseRequest, "kind" | "source" | "device">
type Folder = {readonly type: "folder", readonly folder: string, readonly count: int}
export type CatalogEntry = {readonly type: "entry", readonly id: string, readonly name: string} & JsonObject
type Patch = {readonly type: "entry", readonly device: string, readonly preset: string}
type Item = Group | Folder | CatalogEntry | Patch
type Key = readonly [section: int, name: string, id: string]

export type CatalogPath = {readonly folder: string, readonly entry: CatalogEntry | Patch}
export type CatalogPage = {readonly items: ReadonlyArray<Item>, readonly nextCursor?: string, readonly unavailable?: string}

export namespace CatalogPage {
    const PageSize = 20
    export const CursorError = "Invalid cursor for this listing. Call again without cursor."

    const keyOf = (item: Item): Key => {
        switch (item.type) {
            case "group": {
                const name = item.kind ?? item.source ?? item.device ?? ""
                return [0, name, name]
            }
            case "folder": return [0, item.folder, item.folder]
            case "entry": {
                const {preset, name, id}: JsonObject = item
                return typeof preset === "string"
                    ? [1, preset.slice(preset.lastIndexOf("/") + 1), preset]
                    : [1, String(name), String(id)]
            }
        }
    }

    const compare = ([section, name, id]: Key, [otherSection, otherName, otherId]: Key): int =>
        section - otherSection || name.localeCompare(otherName, "en") || (id < otherId ? -1 : id > otherId ? 1 : 0)

    const encode = (listing: string, key: Key): string => btoa(encodeURIComponent(JSON.stringify([listing, ...key])))

    const decode = (listing: string, cursor: string): Key => {
        const decoded = tryCatch((): unknown => JSON.parse(decodeURIComponent(atob(cursor))))
        if (decoded.status === "failure" || !Array.isArray(decoded.value)) {throw new Error(CursorError)}
        const [scope, section, name, id] = decoded.value
        if (scope !== listing || (section !== 0 && section !== 1) || typeof name !== "string" || typeof id !== "string"
            || encode(listing, [section, name, id]) !== cursor) {throw new Error(CursorError)}
        return [section, name, id]
    }

    export const paginate = ({kind, source, device, folder, cursor}: BrowseRequest, unavailable: ReadonlyArray<string>) => {
        const listing = JSON.stringify([kind, source, device, folder])
        const after = isDefined(cursor) ? decode(listing, cursor) : undefined
        return (items: ReadonlyArray<Item>): CatalogPage => {
            const sorted = items.map(item => ({item, key: keyOf(item)}))
                .filter(({key}) => isAbsent(after) || compare(key, after) > 0)
                .sort((left, right) => compare(left.key, right.key))
            return {
                items: sorted.slice(0, PageSize).map(({item}) => item),
                ...(sorted.length > PageSize ? {nextCursor: encode(listing, sorted[PageSize - 1].key)} : {}),
                ...(unavailable.length > 0 ? {unavailable: `could not load: ${unavailable.join(", ")}`} : {})
            }
        }
    }

    const normalize = (folder: string): string => folder.split("/").filter(segment => segment.length > 0).join("/")

    export const folderOf = (preset: string): string => normalize(preset.slice(0, Math.max(0, preset.lastIndexOf("/"))))

    export const children = (paths: ReadonlyArray<CatalogPath>, folder: string = ""): ReadonlyArray<Item> => {
        const prefix = folder.length === 0 ? "" : folder + "/"
        const folders = new Map<string, int>()
        const entries: Array<Item> = []
        for (const {folder: parent, entry} of paths) {
            const path = normalize(parent)
            if (path === folder) {
                entries.push(entry)
            } else if (path.startsWith(prefix)) {
                const next = path.indexOf("/", prefix.length)
                const child = next < 0 ? path : path.slice(0, next)
                folders.set(child, (folders.get(child) ?? 0) + 1)
            }
        }
        if (folder.length > 0 && folders.size === 0 && entries.length === 0) {throw new Error(`Unknown folder '${folder}'`)}
        folders.forEach((count, folder) => entries.push({type: "folder", folder, count}))
        return entries
    }
}
