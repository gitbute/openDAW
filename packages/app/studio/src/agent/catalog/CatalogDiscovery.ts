import {Arrays, Func, int, Option, Procedure, Provider, TimeSpan} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import type {PresetMeta} from "@opendaw/studio-core"
import type {IndexReader} from "@/opendaw-api/IndexReader"
import type {JsonObject} from "@/agent/AgentTool"
import {AssetCatalog, StockDevice, WclapSource} from "./AssetCatalog"
import {CatalogResolver} from "./CatalogResolver"

export namespace CatalogDiscovery {
    type Index<T> = Func<IndexReader, Promise<ReadonlyArray<T>>>
    type Status = "pending" | "ready" | "unavailable" | "partial"

    const load = async <T>(read: Index<T>, accept: Procedure<ReadonlyArray<T>>): Promise<Status> => {
        const missing = new Set<IndexReader.Source>()
        const reader: IndexReader = {
            read: (source, task, fallback) => task.catch(error => {
                missing.add(source)
                console.warn(`${source} unavailable`, error)
                return fallback
            })
        }
        const result = await Promises.tryCatch(Promises.timeout(Promise.resolve().then(() => read(reader)), TimeSpan.seconds(10)))
        if (result.status === "rejected") {
            console.warn("Catalog index unavailable", result.error)
            return "unavailable"
        }
        accept(result.value)
        return missing.size === 0 ? "ready" : result.value.length > 0 ? "partial" : "unavailable"
    }

    const short = (value: string, max: int): string => value.length <= max ? value : value.slice(0, max - 1) + "…"

    const instrument = (id: string, name: string, description: string, count: Option<int>): JsonObject => ({
        id, name: short(name, 64), description: short(description, 120), presetCount: count.unwrapOrUndefined() ?? "unknown",
        ...AssetCatalog.sound(id)
    })

    type Snapshot = {
        webclap: Status
        stockPresets: Status
        entries: ReadonlyArray<WclapSource>
        counts: Map<string, int>
    }

    const pending = (): Snapshot => ({
        webclap: "pending", stockPresets: "pending", entries: Arrays.empty(), counts: new Map()
    })

    export const create = (devices: Provider<ReadonlyArray<StockDevice>>, plugins: Index<WclapSource>,
                           presets: Index<PresetMeta>, pluginCount: Func<WclapSource, Option<int>>) => {
        const state = {current: pending()}
        const stockCount = (key: string): Option<int> =>
            state.current.stockPresets === "ready" ? Option.wrap(state.current.counts.get(key) ?? 0) : Option.None
        const warmup = (): void => {
            const snapshot = pending()
            state.current = snapshot
            void load(plugins, entries => {
                snapshot.entries = Array.from(CatalogResolver.wclapsById(entries).values())
                    .filter(({role, wclap: {info}}) => role === "instrument" && info.clapId.length > 0 && info.clapId.length <= 160)
                    .slice(0, 6)
            }).then(status => {snapshot.webclap = status})
            void load(presets, entries => {
                for (const entry of AssetCatalog.distinctPresets(entries)) {
                    const key = AssetCatalog.deviceOf(entry)
                    snapshot.counts.set(key, (snapshot.counts.get(key) ?? 0) + 1)
                }
            }).then(status => {snapshot.stockPresets = status})
        }
        const overview = (): JsonObject => ({
            status: {webclap: state.current.webclap, stockPresets: state.current.stockPresets},
            stock: devices().filter(({role, key}) => role === "instrument" && AssetCatalog.playable(key)).slice(0, 6)
                .map(({key, description}) => instrument(`stock:${key}`, key, description, stockCount(key))),
            webclap: state.current.entries.map(entry => {
                const {info, name, description} = entry.wclap
                const summary = description.length > 0 ? description : info.description
                return instrument(`wclap:${info.clapId}`, name, summary, pluginCount(entry))
            })
        })
        return {warmup, overview, stockCount}
    }
}
