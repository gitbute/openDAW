import {Arrays, isAbsent, isDefined, panic, UUID} from "@opendaw/lib-std"
import {applyUpdateTasks, BoxGraph} from "@opendaw/lib-box"
import {PluginCatalogue, ProjectSkeleton} from "@opendaw/studio-adapters"
import {AudioFileBox, SoundfontFileBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {FactoryCatalog, PluginPackages, SampleStorage, SoundfontStorage, WclapBundles, WclapStorage} from "@opendaw/studio-core"
import type {AgentScriptEdits} from "@opendaw/studio-scripting"
import {WclapPlugins} from "@/agent/catalog/WclapPlugins"

const relevant = [...WclapPlugins.BoxNames, "WclapParameterBox", "AudioFileBox", "SoundfontFileBox"]

const sampleIdentity = async (uuid: UUID.Bytes): Promise<string> => {
    const id = UUID.toString(uuid)
    const stock = (await FactoryCatalog.get().samples()).find(sample => sample.uuid === id)
    if (isDefined(stock)) {return `sample:${id}:${stock.duration}:${stock.sample_rate}`}
    const storage = SampleStorage.get()
    if (await storage.exists(uuid)) {
        const bytes = await storage.readAudio(uuid)
        return `sample:${id}:${UUID.toString(await UUID.sha256(bytes.slice().buffer))}`
    }
    return panic(`Missing sample ${id}. Compare again.`)
}

const pluginIdentity = async (url: string, clapId: string): Promise<string> => {
    if (WclapStorage.isLocal(url)) {
        if (!await WclapStorage.exists(WclapStorage.idOf(url))) {return panic(`Missing WebCLAP ${clapId}. Compare again.`)}
        return `wclap:${clapId}:${url}`
    }
    const module = WclapBundles.file(await WclapBundles.fetch(url), "module.wasm")
    if (isAbsent(module)) {return panic(`Missing WebCLAP module ${clapId}. Compare again.`)}
    return `wclap:${clapId}:${url}:${UUID.toString(await UUID.sha256(module.bytes.slice().buffer))}`
}

export namespace CandidateDependencies {
    const odplugs = (graph: BoxGraph, edits: AgentScriptEdits): ReadonlyArray<string> => {
        if (PluginCatalogue.added.length === 0) {return Arrays.empty()}
        const names = new Set(graph.boxes().map(box => box.name))
        for (const task of edits.updates) {
            if (task.type === "new") {names.add(String(task.name))}
        }
        return PluginCatalogue.added.filter(({boxType}) => names.has(boxType)).map(({id, boxType}) => {
            const url = PluginPackages.moduleUrl(boxType) ?? panic(`Missing odPlug ${id}. Compare again.`)
            return `odplug:${id}:${url}`
        })
    }

    export const identities = async (graph: BoxGraph, edits: AgentScriptEdits): Promise<ReadonlyArray<string>> => {
        const touched = UUID.newSet<UUID.Bytes>(uuid => uuid)
        for (const task of edits.updates) {
            if (task.type === "delete") {continue}
            if (task.type === "new") {
                if (relevant.includes(String(task.name))) {touched.add(task.uuid, true)}
            } else {
                const [uuid] = task.address
                if (graph.findBox(uuid).mapOr(box => relevant.includes(box.name), false)) {touched.add(uuid, true)}
                if (task.type === "update-pointer" && isDefined(task.target)) {touched.add(task.target[0], true)}
            }
        }
        const installed = odplugs(graph, edits)
        if (touched.isEmpty()) {return installed}
        const {boxGraph} = ProjectSkeleton.decode(ProjectSkeleton.encode(graph))
        boxGraph.beginTransaction()
        applyUpdateTasks(boxGraph, edits.updates)
        boxGraph.endTransaction()
        const resources = new Map<string, Promise<string>>()
        for (const uuid of touched.values()) {
            const box = boxGraph.findBox(uuid).unwrapOrNull()
            if (box instanceof AudioFileBox) {
                resources.set(UUID.toString(uuid), sampleIdentity(uuid))
            } else if (box instanceof SoundfontFileBox) {
                const id = UUID.toString(uuid)
                resources.set(id, soundfontIdentity(id))
            } else if (isDefined(box)) {
                const device = box instanceof WclapParameterBox ? box.owner.targetVertex.unwrap("owner").box : box
                if (!WclapPlugins.isPluginBox(device)) {continue}
                const id = UUID.toString(device.address.uuid)
                if (!resources.has(id)) {
                    resources.set(id, pluginIdentity(device.url.getValue(), device.clapId.getValue()))
                }
            }
        }
        return [...installed, ...await Promise.all(resources.values())]
    }

    const soundfontIdentity = async (id: string): Promise<string> => {
        const local = (await SoundfontStorage.get().list()).find(soundfont => soundfont.uuid === id)
        const found = local ?? (await FactoryCatalog.get().soundfonts()).find(soundfont => soundfont.uuid === id)
        if (isAbsent(found)) {return panic(`Missing soundfont ${id}. Compare again.`)}
        return `soundfont:${id}:${found.size}:${found.url}`
    }
}
