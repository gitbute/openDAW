import {PluginLoader} from "@opendaw/studio-core"
import {PluginCatalogue} from "@opendaw/studio-adapters"
import {int, panic, TimeSpan} from "@opendaw/lib-std"
import {Promises, Wait} from "@opendaw/lib-runtime"
import agentScriptWorkerUrl from "@opendaw/studio-scripting/AgentScriptWorker.js?worker&url"
import type {StudioService} from "@/service/StudioService"
import {dynamicImportWithRetry} from "@/ui/components/dynamicImportWithRetry"
import {ScriptCompiler} from "@/script/ScriptCompiler"
import {StudioScriptHost} from "@/script/StudioScriptHost"
import {AgentScriptRunner} from "./AgentScriptRunner"
import {CandidateDependencies} from "./CandidateDependencies"
import {AgentScriptWorkerClient} from "./AgentScriptWorkerClient"
import {InspectRouting} from "@/agent/inspect/InspectRouting"
import {WclapPlugins} from "@/agent/catalog/WclapPlugins"
import {WclapInspection} from "@/agent/catalog/WclapInspection"

const loadMonacoSetup = dynamicImportWithRetry(() => import("@/ui/pages/code-editor/monaco-setup"))

const ModelUri = "file:///agent/edit.ts"

type Monaco = Awaited<ReturnType<typeof loadMonacoSetup>>["monaco"]

// Monaco registers its TypeScript worker lazily after the first typescript model exists.
const awaitTypeScript = async (monaco: Monaco): Promise<void> => {
    for (let attempt = 0; attempt < 50; attempt++) {
        const worker = await Promises.tryCatch(monaco.languages.typescript.getTypeScriptWorker())
        if (worker.status === "resolved") {return}
        await Wait.timeSpan(TimeSpan.millis(100))
    }
}

export namespace AgentScriptStudio {
    // Type-checks on a hidden Monaco model and runs in a dedicated worker against the open project.
    export const createRunner = (service: StudioService, timeoutMillis: int = 45_000): AgentScriptRunner => {
        loadMonacoSetup().catch(error => console.warn("MCP editor preload failed", error))
        const host = StudioScriptHost.createHeadless(service)
        const client = new AgentScriptWorkerClient(host, agentScriptWorkerUrl, timeoutMillis, () => host.abortMixdowns())
        const comparisonClient = new AgentScriptWorkerClient({
            ...host,
            renderMixdown: async () => panic("Comparison scripts cannot render additional mixdowns.")
        }, agentScriptWorkerUrl, timeoutMillis)
        return new AgentScriptRunner({
            compile: async (code, signal) => {
                const {monaco} = await loadMonacoSetup()
                signal?.throwIfAborted()
                const uri = monaco.Uri.parse(ModelUri)
                const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(code, "typescript", uri)
                model.setValue(code)
                await awaitTypeScript(monaco)
                signal?.throwIfAborted()
                return ScriptCompiler.compile(monaco, model)
            },
            execute: async (js, context, signal, comparison = false) => {
                const result = await (comparison ? comparisonClient : client).execute(js, context, signal)
                const names = result.edits?.updates.flatMap(task => task.type === "new" ? [String(task.name)] : []) ?? []
                await PluginLoader.ensure(PluginLoader.idsOf(names))
                return result
            },
            target: () => service.optProject,
            routing: () => InspectRouting.summary(service.optProject.unwrap("optProject")),
            context: () => ({
                catalogue: PluginCatalogue.json(), added: PluginCatalogue.addedJson(), plugins: StudioScriptHost.stockScripts(),
                sampleRate: service.audioContext.sampleRate,
                baseFrequency: service.optProject.map(project => project.rootBox.baseFrequency.getValue()).unwrapOrElse(440.0)
            }),
            discardUnusedSamples: () => host.discardUnusedSamples(),
            hasTemporarySamples: () => host.hasTemporarySamples(),
            dependencies: CandidateDependencies.identities,
            settlePlugins: uuids => service.optProject.match({
                none: () => Promise.resolve([]),
                some: project => WclapPlugins.settle(project.boxGraph,
                    (uuid, listener) => project.engine.subscribeWclapStatus(uuid, listener), uuids, undefined,
                    box => WclapInspection.views(box.url.getValue(), box.clapId.getValue(), WclapPlugins.values(box)))
            }),
            terminate: () => {
                comparisonClient.terminate()
                client.terminate()
            }
        })
    }
}
