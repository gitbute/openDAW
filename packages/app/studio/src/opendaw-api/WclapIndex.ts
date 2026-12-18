import * as z from "zod"
import type {WclapPluginInfo} from "@opendaw/studio-adapters"
import {WclapNames} from "@/service/WclapNames"

// The folder tree published to assets.opendaw.studio/wclaps/index.json, same contract as SoundfontIndex
export type WclapIndexPlugin = Readonly<WclapPluginInfo>

export type WclapIndexEntry = {
    readonly uuid: string
    readonly name: string
    readonly size: number
    readonly url: string
    readonly credits: string
    // what the bundle is and does, a few sentences (empty when the catalogue has none yet)
    readonly description: string
    readonly license: string
    readonly plugins: ReadonlyArray<WclapIndexPlugin>
    // the ids of the older builds this one replaced
    readonly supersedes: ReadonlyArray<string>
}

export type WclapIndexFolder = {
    readonly name: string
    readonly folders?: ReadonlyArray<WclapIndexFolder>
    readonly wclaps?: ReadonlyArray<WclapIndexEntry>
}

export type WclapIndex = {
    readonly version: 1
    readonly updatedAt?: string
    readonly folders: ReadonlyArray<WclapIndexFolder>
}

export namespace WclapIndex {
    export type Device = {
        readonly id: string, readonly name: string, readonly info: WclapPluginInfo
        readonly local: boolean, readonly license: string, readonly size: number, readonly description: string
    }

    export const Empty: WclapIndex = {version: 1, folders: []}

    export const tagsOf = ({features}: WclapIndexPlugin): ReadonlyArray<string> =>
        features.filter(feature => !feature.startsWith("opendaw:"))

    export const devices = ({uuid, name, plugins, license, size, description}: WclapIndexEntry): ReadonlyArray<Device> => {
        const shortNames = WclapNames.distinct(plugins.map(info => info.name))
        return plugins.map((info, index) => ({
            id: uuid, name: plugins.length > 1 ? shortNames[index] : name, info, local: false, license, size,
            description: plugins.length > 1 && info.description.length > 0 ? info.description : description
        }))
    }

    const Plugin = z.object({
        clapId: z.string(), name: z.string(), vendor: z.string(),
        description: z.string().default(""), // Older indexes only describe the bundle.
        features: z.array(z.string())
    })

    const Entry = z.object({
        uuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
        name: z.string(),
        size: z.number(),
        url: z.string(),
        credits: z.string().default(""),
        description: z.string().default(""),
        license: z.string(),
        plugins: z.array(Plugin),
        supersedes: z.array(z.string()).default([])
    })

    export const folderSchema: z.ZodType<WclapIndexFolder> = z.lazy(() => z.object({
        name: z.string().min(1),
        folders: z.array(folderSchema).optional(),
        wclaps: z.array(Entry).optional()
    }))

    export const schema: z.ZodType<WclapIndex> = z.object({
        version: z.literal(1),
        updatedAt: z.string().optional(),
        folders: z.array(folderSchema)
    })

    export const flatten = (index: WclapIndex): ReadonlyArray<WclapIndexEntry> => {
        const entries: Array<WclapIndexEntry> = []
        const collect = (folder: WclapIndexFolder): void => {
            folder.wclaps?.forEach(entry => entries.push(entry))
            folder.folders?.forEach(collect)
        }
        index.folders.forEach(collect)
        return entries
    }
}
