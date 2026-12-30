import {Files} from "@opendaw/lib-dom"
import {RouteLocation} from "@opendaw/lib-jsx"
import {DefaultObservableValue, Func, isDefined, Option, Optional, panic, RuntimeNotifier, UUID} from "@opendaw/lib-std"
import {Promises} from "@opendaw/lib-runtime"
import {PluginScriptRef, ScriptHost} from "@opendaw/studio-scripting"
import {AudioContexts, PluginLoader, PluginPackages, PluginSandbox, Project, SampleStorage} from "@opendaw/studio-core"
import {AudioData, WavFile} from "@opendaw/lib-dsp"
import {PluginCatalogue, PluginResolver, ProjectSkeleton, Sample} from "@opendaw/studio-adapters"
import {BoxGraph, UpdateTask} from "@opendaw/lib-box"
import {BoxIO} from "@opendaw/studio-boxes"
import {MixdownRequest, ScriptHostProtocol} from "@opendaw/studio-scripting"
import scriptWorkerUrl from "@opendaw/studio-scripting/ScriptWorker.js?worker&url"
import {DevicePreviewRoute} from "@/service/StudioNavigation"
import type {StudioService} from "@/service/StudioService"
import {ScriptFormDialog} from "@/script/ScriptFormDialog"
import {ScriptEdits} from "./ScriptEdits"
import {ScriptMixdown} from "./ScriptMixdown"
import {ScriptMixdowns} from "./ScriptMixdowns"
import {ScriptSampleLedger} from "./ScriptSampleLedger"
import {ScriptAssetHost} from "@/agent/catalog/ScriptAssetHost"

const isMimeType = (value: string): value is `${string}/${string}` => /^[^/]+\/[^/]+$/.test(value)
const isExtension = (value: string): value is `.${string}` => value.length > 1 && value.startsWith(".")
const acceptTypes = (fileName: string, mimeType: string): Optional<Array<FilePickerAcceptType>> => {
    const extension = fileName.substring(fileName.lastIndexOf("."))
    if (!isMimeType(mimeType) || !isExtension(extension)) {return undefined}
    return [{description: mimeType, accept: {[mimeType]: [extension]}}]
}

type Resources = Omit<ScriptHostProtocol, "openProject" | "applyUpdates" | "showInfo" | "showDialog" | "addSample" | "renderMixdown">

const resources = (service: StudioService): Resources => ({
    ...ScriptAssetHost.create(service),
    hasProject: async (): Promise<boolean> => service.projectProfileService.getValue().nonEmpty(),
    fetchProject: async (): Promise<{ buffer: ArrayBuffer; name: string }> => {
        return service.projectProfileService.getValue().match({
            none: () => panic("No project available"),
            some: ({project, meta}) => ({
                buffer: ProjectSkeleton.encode(project.boxGraph) as ArrayBuffer,
                name: meta.name
            })
        })
    },
    listSamples: async (): Promise<ReadonlyArray<Sample>> => service.sampleService.list(),
    saveFile: async (buffer: ArrayBuffer, fileName: string, mimeType: string): Promise<void> =>
        Files.saveWithApproval({
            buffer, headline: "Save File", suggestedName: fileName, types: acceptTypes(fileName, mimeType)
        })
})

export namespace StudioScriptHost {
    export const create = (service: StudioService, wrap: Func<ScriptHostProtocol, ScriptHostProtocol> = host => host): ScriptHost =>
        new ScriptHost(wrap(protocol(service)), scriptWorkerUrl,
            script => pluginScripts(service, script), Option.wrap(sandbox))

    // The code editor's host: opens or edits the studio project, then shows it.
    export const protocol = (service: StudioService): ScriptHostProtocol => {
        const pendingSamples = UUID.newSet<UUID.Bytes>(uuid => uuid)
        return {
            ...resources(service),
            addSample: async (data: AudioData, name: string, bpm?: number): Promise<Sample> => {
                const sample = await service.sampleService.importFile({name, bpm, arrayBuffer: WavFile.encodeFloats(data)})
                const uuid = UUID.parse(sample.uuid)
                service.optProject.match({
                    none: () => {pendingSamples.add(uuid)},
                    some: project => {project.trackUserCreatedSample(uuid)}
                })
                return sample
            },
            renderMixdown: async (buffer: ArrayBufferLike, request: MixdownRequest): Promise<AudioData> => {
                await PluginLoader.ensureForGraph(ProjectSkeleton.graphChunk(buffer))
                const project = Project.load(service, buffer as ArrayBuffer)
                const abortController = new AbortController()
                const progress = new DefaultObservableValue(0.0)
                const dialog = RuntimeNotifier.progress({
                    headline: "Rendering mixdown...",
                    progress,
                    cancel: () => abortController.abort()
                })
                await service.audioContext.suspend()
                const result = await Promises.tryCatch(ScriptMixdown.render(project, request, progress, abortController.signal))
                dialog.terminate()
                project.terminate()
                AudioContexts.resume(service.audioContext).then()
                if (result.status === "rejected") {return Promise.reject(result.error)}
                return result.value
            },
            openProject: async (buffer: ArrayBufferLike, name?: string): Promise<void> => {
                if (!await service.projectProfileService.approveLosingChanges()) {return}
                await PluginResolver.resolve(buffer)
                await PluginLoader.ensureForGraph(buffer)
                const boxGraph = new BoxGraph<BoxIO.TypeMap>(Option.wrap(BoxIO.create))
                boxGraph.fromArrayBuffer(buffer, false)
                const mandatoryBoxes = ProjectSkeleton.findMandatoryBoxes(boxGraph)
                const project = Project.fromSkeleton(service, {boxGraph, mandatoryBoxes})
                pendingSamples.forEach(uuid => project.trackUserCreatedSample(uuid))
                pendingSamples.clear()
                service.projectProfileService.setProject(project, name ?? "Scripted Project")
            },
            applyUpdates: async (updates: ReadonlyArray<UpdateTask<BoxIO.TypeMap>>, checksum: Int8Array): Promise<void> => {
                await PluginLoader.ensure(PluginLoader.idsOf(updates.flatMap(task => task.type === "new" ? [String(task.name)] : [])))
                return service.optProject.match({
                    none: () => RuntimeNotifier.notify({message: "No project to apply the script to.", icon: "Warning"}),
                    some: project => {
                        if (!ScriptEdits.apply(project, updates, checksum)) {
                            RuntimeNotifier.notify({message: "The project changed while the script ran. Run it again.", icon: "Warning"})
                            return
                        }
                        if (RouteLocation.get().path !== DevicePreviewRoute) {RouteLocation.get().navigateTo("/create")}
                    }
                })
            },
            showInfo: (headline: string, message: string): Promise<void> => RuntimeNotifier.info({headline, message}),
            showDialog: request => ScriptFormDialog.show(request)
        }
    }

    export interface Headless extends ScriptHostProtocol {
        hasTemporarySamples(): boolean
        discardUnusedSamples(): Promise<void>
        abortMixdowns(): void
    }

    // For scripts run on behalf of the agent: edits come back to the caller, nothing navigates or pops up.
    export const createHeadless = (service: StudioService): Headless => {
        const ledger = new ScriptSampleLedger(SampleStorage.get())
        const mixdowns = new ScriptMixdowns()
        return {
            ...resources(service), schemaOnlyOdplugs: true,
            openProject: (): void => panic("Headless scripts cannot open projects"),
            applyUpdates: (): void => panic("Headless scripts return their edits to the caller"),
            showInfo: async (): Promise<void> => {},
            showDialog: async (): Promise<never> => panic("agent scripts cannot show dialogs, pass values directly"),
            addSample: async (data: AudioData, name: string, bpm?: number): Promise<Sample> => {
                const arrayBuffer = WavFile.encodeFloats(data)
                return ledger.add(arrayBuffer, uuid => service.sampleService.importFile({uuid, name, bpm, arrayBuffer}))
            },
            hasTemporarySamples: () => ledger.hasTemporarySamples(),
            discardUnusedSamples: async (): Promise<void> => {
                await ledger.discardUnused(uuid => service.optProject.mapOr(project => project.boxGraph.findBox(uuid).nonEmpty(), false))
            },
            renderMixdown: async (buffer: ArrayBufferLike, request: MixdownRequest): Promise<AudioData> => {
                await PluginLoader.ensureForGraph(ProjectSkeleton.graphChunk(buffer))
                const project = Project.load(service, buffer as ArrayBuffer)
                return mixdowns.run(project, ScriptMixdown.seconds(project, request),
                    (signal, observe) => ScriptMixdown.render(project, request, new DefaultObservableValue(0.0), signal, observe))
            },
            abortMixdowns: (): void => mixdowns.abort(),
            saveFile: async (): Promise<void> => panic("Headless scripts cannot save files; return data from the script instead")
        }
    }

    const sandbox: ScriptHost.Sandbox = {
        needs: ({boxType}) => PluginPackages.byBoxType(boxType).mapOr(({manifest: {id}}) => !PluginPackages.isStock(id), false),
        open: () => import("@opendaw/studio-scripting/ScriptWorker.bundle.js?raw")
            .then(({default: code}) => PluginSandbox.scriptWorker(code))
    }

    // the script modules a script runs with: the plugins whose key its text names and those in the open project
    export const stockScripts = (): ReadonlyArray<PluginScriptRef> =>
        PluginCatalogue.stock.flatMap(({id, boxType, script}) => isDefined(script)
            ? PluginPackages.byId(id).mapOr(({url}) => [{boxType, url: url(script)}], [])
            : [])

    const pluginScripts = (service: StudioService, script: string): ReadonlyArray<PluginScriptRef> => {
        const inProject = service.optProject.mapOr(project =>
            PluginLoader.idsOf(project.boxGraph.boxes().map(box => box.name)), [])
        return [...PluginCatalogue.stock, ...PluginCatalogue.added].flatMap(({id, key, boxType, script: module}): ReadonlyArray<PluginScriptRef> => {
            if (!isDefined(module)) {return []}
            const named = new RegExp(`["'\`]${key}["'\`]`).test(script)
            if (!named && !inProject.includes(id)) {return []}
            return PluginPackages.byId(id).mapOr(({url}) => [{boxType, url: url(module)}], [])
        })
    }
}
