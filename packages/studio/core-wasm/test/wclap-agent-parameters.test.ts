// The path an agent's openDAW.add("wclap:<clapId>") takes once its edits are applied: a Wclap instrument box naming
// a stored bundle and a clap id, synced to the real engine, which loads the plugin, reports "ready" and its parameters;
// the studio turns them into WclapParameterBoxes (WclapParameters.reconcile, as EngineWorklet does), which is what
// run_script's plugin cards and a script's device.parameters / parameter(label) read. Radar is a cloud plugin
// (com.andremichelle.radar), Xenon a community one (studio.opendaw.commons.xenon).
import {describe, expect, it} from "vitest"
import * as path from "node:path"
import {readFileSync} from "node:fs"
import {asInstanceOf, Option, Terminable, UUID} from "@opendaw/lib-std"
import {WclapInstrumentBox, WclapParameterBox} from "@opendaw/studio-boxes"
import {InstrumentFactories, ProjectSkeleton, WclapBundle, WclapParamInfo, WclapStatus} from "@opendaw/studio-adapters"
import type {ProjectEnv} from "../../core/src/project/ProjectEnv"
import {WclapParameters} from "../../core/src/wclap/WclapParameters"
import {loadFullEngine} from "./helpers/load-full-engine"
import {connectSyncToEngine} from "./helpers/connect-sync"

const bundleOf = (name: string): WclapBundle =>
    ({files: [{path: "module.wasm", bytes: new Uint8Array(readFileSync(path.resolve(__dirname, "assets", name)))}]})

const Plugins: ReadonlyArray<{ readonly clapId: string, readonly url: string, readonly bundle: WclapBundle }> = [
    {clapId: "com.andremichelle.radar", url: "opfs:/wclaps/radar", bundle: bundleOf("radar.wasm")},
    {clapId: "studio.opendaw.commons.xenon", url: "opfs:/wclaps/xenon", bundle: bundleOf("xenon.wasm")}
]

const createEnv = (): ProjectEnv => ({
    audioContext: undefined, audioWorklets: undefined,
    sampleManager: {
        getOrCreate: (uuid: UUID.Bytes) => ({
            get data() {return Option.None}, get peaks() {return Option.None}, get uuid() {return uuid},
            get state() {return {type: "idle"} as const}, invalidate() {}, subscribe: () => Terminable.Empty
        }),
        record: () => {}, invalidate: () => {}, remove: () => {}, register: () => Terminable.Empty
    },
    soundfontManager: undefined, sampleService: undefined, soundfontService: undefined
}) as unknown as ProjectEnv

describe("WebCLAP parameters for the agent", () => {
    for (const {clapId, url, bundle} of Plugins) {
        it(`loads ${clapId} and turns its reported parameters into parameter boxes`, async () => {
            const {Project} = await import("../../core/src/project/Project")
            const project = Project.fromSkeleton(createEnv(), ProjectSkeleton.empty({createDefaultUser: true, createOutputMaximizer: false}))
            const events: Array<string> = []
            const statuses: Array<WclapStatus> = []
            const reported: Array<ReadonlyArray<WclapParamInfo>> = []
            const {engine, memory} = await loadFullEngine(48000, () => {}, () => null, {
                loadBundle: (requested: string) => requested === url ? Promise.resolve(bundle) : Promise.reject(new Error(`unknown ${requested}`)),
                sendStatus: (_uuid, status) => {
                    statuses.push(status)
                    events.push(`status:${status.state}`)
                },
                sendParams: (uuid, params) => {
                    reported.push(params)
                    events.push(`params:${params.length}`)
                    WclapParameters.reconcile(project, uuid, params)
                }
            })
            project.boxGraph.beginTransaction()
            const {instrumentBox} = project.api.createInstrument(InstrumentFactories.Wclap)
            const plugin = asInstanceOf(instrumentBox, WclapInstrumentBox)
            plugin.url.setValue(url)
            plugin.clapId.setValue(clapId)
            project.boxGraph.endTransaction()
            const sync = connectSyncToEngine(engine, memory, project.boxGraph)
            await sync.settle(); engine.bind(); await sync.settle()
            const parameters = () => plugin.parameters.pointerHub.incoming().map(({box}) => asInstanceOf(box, WclapParameterBox))
            for (let attempt = 0; attempt < 400 && (parameters().length === 0 || !statuses.some(({state}) => state !== "loading")); attempt++) {
                for (let quantum = 0; quantum < 8; quantum++) {engine.render()}
                await new Promise(resolve => setTimeout(resolve, 5))
            }
            await sync.settle()
            console.log(clapId, events.slice(0, 6), parameters().slice(0, 8).map(box => box.label.getValue()))
            expect(statuses.at(-1)?.state).toBe("ready")
            expect(reported.length).toBeGreaterThan(0)
            const boxes = parameters()
            expect(boxes.length).toBeGreaterThan(0)
            expect(boxes.every(box => box.label.getValue().length > 0)).toBe(true)
            const target = boxes[0]
            const id = target.clapId.getValue() >>> 0
            const value = (target.min.getValue() + target.max.getValue()) / 2
            WclapParameters.apply(project, UUID.toString(plugin.address.uuid), id, value, 0)
            expect(target.value.getValue()).toBeCloseTo(value)
            await sync.settle()
        }, 60000)
    }
})
