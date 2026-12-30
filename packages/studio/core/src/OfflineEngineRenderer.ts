import {SchemaRegistry} from "@opendaw/lib-box"
import {
    Arrays,
    DefaultObservableValue,
    EmptyProcedure,
    Errors,
    Procedure,
    int,
    isDefined,
    Nullable,
    Option,
    panic,
    SyncStream,
    Terminable,
    Terminator,
    TimeSpan,
    UUID
} from "@opendaw/lib-std"
import {AudioData, PcmData, ppqn} from "@opendaw/lib-dsp"
import {SoundfontLoading} from "./soundfont/SoundfontLoading"
import {AudioFileBox, SoundfontFileBox, ApparatDeviceBox, SpielwerkDeviceBox, WerkstattDeviceBox} from "@opendaw/studio-boxes"
import {Communicator, Messenger, Promises, Wait} from "@opendaw/lib-runtime"
import {AnimationFrame} from "@opendaw/lib-dom"
import {
    EngineCommands,
    EngineState,
    EngineStateSchema,
    EngineNotice,
    EngineToClient,
    ExportConfiguration,
    MonitoringMapEntry,
    NoteSignal,
    OfflineEngineInitializeConfig,
    OfflineEngineProtocol,
    OfflineEngineRenderConfig,
    RecordedBroadcast,
    SampleLoader,
    ScriptCompiler,
    ScriptLoadReport,
    SignalGraph,
    SoundfontBank,
    WclapBundle,
    WclapGuiInfo,
    WclapGuiSize,
    WclapPanelInfo,
    WclapPluginInfo
} from "@opendaw/studio-adapters"
import {Project} from "./project"
import {WclapBundles} from "./wclap"
import {AudioWorklets} from "./AudioWorklets"
import {MIDIReceiver} from "./midi"
import {MixdownSection} from "./MixdownSection"
import {PluginPackages} from "./plugins/PluginPackages"
import {RenderQuantum} from "./RenderQuantum"
import {NamWasm} from "./NamWasm"

// The engine worker every offline render runs in: the wasm engine, installed by `WasmEngine.install`.
// studio-core cannot import studio-core-wasm (that package depends on THIS one), so the url + artifact
// attachment are injected here rather than imported.
let engineWorker: Option<{url: string, attachment: Record<string, unknown>}> = Option.None

const abortable = <T>(promise: Promise<T>, abortSignal?: AbortSignal): Promise<T> => {
    if (!isDefined(abortSignal)) {return promise}
    if (abortSignal.aborted) {return Promise.reject(Errors.AbortError)}
    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => reject(Errors.AbortError)
        abortSignal.addEventListener("abort", onAbort, {once: true})
        promise.then(resolve, reject).finally(() => abortSignal.removeEventListener("abort", onAbort))
    })
}

export type RenderResource = {readonly name: string, readonly loading: Promise<unknown>}

export class OfflineEngineRenderer {
    // `attachment` travels to the worker as `config.variant` (the wasm artifacts base url).
    static install(url: string, attachment: Record<string, unknown>): void {
        console.debug(`OfflineEngineWorkerUrl: '${url}'`)
        engineWorker = Option.wrap({url, attachment})
    }

    static isInstalled(): boolean {return engineWorker.nonEmpty()}

    static async create(source: Project,
                        optExportConfiguration: Option<ExportConfiguration>,
                        sampleRate: int = 48_000,
                        abortSignal?: AbortSignal,
                        onDeviceMessage?: (uuid: string, message: string) => void,
                        profileScripts: boolean = false,
                        recordBroadcasts: ReadonlyArray<string> = [],
                        observe?: Procedure<RenderResource>
    ): Promise<OfflineEngineRenderer> {
        const numStems = ExportConfiguration.countStems(optExportConfiguration)
        if (numStems === 0) {return panic("Nothing to export")}
        if (isDefined(abortSignal) && abortSignal.aborted) {return Promise.reject(Errors.AbortError)}

        const numberOfChannels = numStems * 2
        const engine = engineWorker.unwrap("No engine worker installed (WasmEngine.install must run first)")
        const worker = new Worker(engine.url, {type: "module"})
        const messenger = Messenger.for(worker, "offline engine worker (main side)")
        const protocol = Communicator.sender<OfflineEngineProtocol>(
            messenger.channel("offline-engine"),
            dispatcher => new class implements OfflineEngineProtocol {
                initialize(enginePort: MessagePort, config: OfflineEngineInitializeConfig): Promise<void> {
                    return dispatcher.dispatchAndReturn(this.initialize, enginePort, config)
                }
                addModule(code: string): Promise<void> {
                    return dispatcher.dispatchAndReturn(this.addModule, code)
                }
                render(config: OfflineEngineRenderConfig): Promise<Float32Array[]> {
                    return dispatcher.dispatchAndReturn(this.render, config)
                }
                step(samples: number): Promise<Float32Array[]> {
                    return dispatcher.dispatchAndReturn(this.step, samples)
                }
                scriptLoad(): Promise<Nullable<ScriptLoadReport>> {
                    return dispatcher.dispatchAndReturn(this.scriptLoad)
                }
                recordedBroadcasts(): Promise<ReadonlyArray<RecordedBroadcast>> {
                    return dispatcher.dispatchAndReturn(this.recordedBroadcasts)
                }
                stop(): void { dispatcher.dispatchAndForget(this.stop) }
            }
        )
        const channel = new MessageChannel()
        const engineStateIO = EngineStateSchema()
        const reader = SyncStream.reader<EngineState>(engineStateIO, () => {})
        const controlFlagsBuffer = new SharedArrayBuffer(4)
        const terminator = new Terminator()
        const engineMessenger = Messenger.for(channel.port2, "offline engine (main side)")
        const resource = <T>(name: string, loading: Promise<T>): Promise<T> => {
            observe?.({name, loading})
            return loading
        }
        const file = (kind: string, uuid: UUID.Bytes): string => {
            const label = source.boxGraph.findBox(uuid).mapOr(box =>
                box instanceof AudioFileBox || box instanceof SoundfontFileBox ? box.fileName.getValue() : "", "")
            return [kind, label, UUID.toString(uuid)].filter(part => part.length > 0).join(" ")
        }
        const sample = (uuid: UUID.Bytes): SampleLoader => {
            const loader = source.sampleManager.getOrCreate(uuid)
            if (isDefined(observe) && loader.state.type === "error") {source.sampleManager.invalidate(uuid)}
            return loader
        }
        Communicator.executor<EngineToClient>(engineMessenger.channel("engine-to-client"), {
            log: (message: string): void => console.info("OFFLINE-ENGINE", message),
            error: (reason: unknown) => console.error("OFFLINE-ENGINE", reason),
            notice: (notice: EngineNotice): void => console.warn("OFFLINE-ENGINE", notice),
            ready: (): void => {},
            fetchAudio: (uuid: UUID.Bytes): Promise<AudioData> =>
                resource(file("sample", uuid), SampleLoader.frames(sample(uuid))),
            fetchSample: (uuid: UUID.Bytes): Promise<PcmData> =>
                resource(file("sample", uuid), SampleLoader.stored(sample(uuid))),
            fetchSoundfont: (uuid: UUID.Bytes): Promise<SoundfontBank.Bank> => resource(file("soundfont", uuid),
                SoundfontLoading.bank(source.soundfontManager.getOrCreate(uuid), EmptyProcedure)),
            fetchNamWasm: (): Promise<ArrayBuffer> => resource("NeuralAmp module", NamWasm.fetchBytes()),
            fetchWclapBundle: (url: string): Promise<WclapBundle> => resource("WebCLAP " + url, WclapBundles.fetch(url)),
            wclapSend: (): void => {},
            wclapState: (): void => {},
            wclapParams: (): void => {},
            wclapParam: (): void => {},
            wclapHovered: (): void => {},
            wclapResizeGui: (): void => {},
            wclapShowGui: (): void => {},
            wclapHideGui: (): void => {},
            wclapStatus: (): void => {},
            wclapRequestSave: (): void => {},
            notifyClipSequenceChanges: (): void => {},
            switchMarkerState: (): void => {},
            recordingStarted: (): void => {},
            transportAnchors: (): void => {},
            deviceMessage: (uuid: string, message: string): void => {
                console.warn(`OFFLINE-ENGINE device(${uuid}): ${message}`)
                onDeviceMessage?.(uuid, message)
            }
        })

        const engineCommands = Communicator.sender<EngineCommands>(
            engineMessenger.channel("engine-commands"),
            dispatcher => new class implements EngineCommands {
                play(): void { dispatcher.dispatchAndForget(this.play) }
                stop(reset: boolean): void { dispatcher.dispatchAndForget(this.stop, reset) }
                setPosition(position: ppqn): void { dispatcher.dispatchAndForget(this.setPosition, position) }
                prepareRecordingState(countIn: boolean, generation: int): void { dispatcher.dispatchAndForget(this.prepareRecordingState, countIn, generation) }
                stopRecording(): void { dispatcher.dispatchAndForget(this.stopRecording) }
                queryLoadingComplete(): Promise<boolean> { return dispatcher.dispatchAndReturn(this.queryLoadingComplete) }
                panic(): void { dispatcher.dispatchAndForget(this.panic) }
                noteSignal(signal: NoteSignal): void { dispatcher.dispatchAndForget(this.noteSignal, signal) }
                ignoreNoteRegion(uuid: UUID.Bytes): void { dispatcher.dispatchAndForget(this.ignoreNoteRegion, uuid) }
                suspendAutomation(uuid: UUID.Bytes): void { dispatcher.dispatchAndForget(this.suspendAutomation, uuid) }
                scheduleClipPlay(clipIds: ReadonlyArray<UUID.Bytes>): void { dispatcher.dispatchAndForget(this.scheduleClipPlay, clipIds) }
                scheduleClipStop(trackIds: ReadonlyArray<UUID.Bytes>): void { dispatcher.dispatchAndForget(this.scheduleClipStop, trackIds) }
                setupMIDI(port: MessagePort, buffer: SharedArrayBuffer): void { dispatcher.dispatchAndForget(this.setupMIDI, port, buffer) }
                updateMonitoringMap(map: ReadonlyArray<MonitoringMapEntry>): void { dispatcher.dispatchAndForget(this.updateMonitoringMap, map) }
                loadClickSound(index: 0 | 1, data: AudioData): void { dispatcher.dispatchAndForget(this.loadClickSound, index, data) }
                setFrozenAudio(uuid: UUID.Bytes, audioData: Nullable<AudioData>): void { dispatcher.dispatchAndForget(this.setFrozenAudio, uuid, audioData) }
                wclapOpenGui(uuid: UUID.Bytes): Promise<WclapGuiInfo> { return dispatcher.dispatchAndReturn(this.wclapOpenGui, uuid) }
                wclapCloseGui(uuid: UUID.Bytes): void { dispatcher.dispatchAndForget(this.wclapCloseGui, uuid) }
                wclapOpenPanel(uuid: UUID.Bytes, height: number): Promise<WclapPanelInfo> {
                    return dispatcher.dispatchAndReturn(this.wclapOpenPanel, uuid, height)
                }
                wclapResizeGui(uuid: UUID.Bytes, width: number, height: number): Promise<WclapGuiSize> {
                    return dispatcher.dispatchAndReturn(this.wclapResizeGui, uuid, width, height)
                }
                wclapReceive(uuid: UUID.Bytes, bytes: ArrayBuffer): void { dispatcher.dispatchAndForget(this.wclapReceive, uuid, bytes) }
                wclapSaveState(uuid: UUID.Bytes): void { dispatcher.dispatchAndForget(this.wclapSaveState, uuid) }
                wclapDescribe(url: string): Promise<ReadonlyArray<WclapPluginInfo>> { return dispatcher.dispatchAndReturn(this.wclapDescribe, url) }
                wclapValueToText(uuid: UUID.Bytes, paramId: number, value: number): Promise<string> {
                    return dispatcher.dispatchAndReturn(this.wclapValueToText, uuid, paramId, value)
                }
                wclapTextToValue(uuid: UUID.Bytes, paramId: number, text: string): Promise<Nullable<number>> {
                    return dispatcher.dispatchAndReturn(this.wclapTextToValue, uuid, paramId, text)
                }
                wclapRetry(url: string): void { dispatcher.dispatchAndForget(this.wclapRetry, url) }
                scriptMessage(uuid: UUID.Bytes, message: unknown): void { dispatcher.dispatchAndForget(this.scriptMessage, uuid, message) }
                overrideDeviceField(uuid: UUID.Bytes, key: int, value: boolean | number): void {
                    dispatcher.dispatchAndForget(this.overrideDeviceField, uuid, key, value)
                }
                querySignalGraph(): Promise<SignalGraph> { return dispatcher.dispatchAndReturn(this.querySignalGraph) }
                terminate(): void { dispatcher.dispatchAndForget(this.terminate) }
            }
        )

        channel.port2.start()

        terminator.own(source.liveStreamReceiver.connect(engineMessenger.channel("engine-live-data")))

        const {port, sab} = terminator.own(MIDIReceiver.create(MIDIReceiver.immediateClock,
            (deviceId, data, timestamp) => source.sendMIDIFromEngine(deviceId, data, timestamp)))

        // The SAME wrapper as the live worklet path (`ScriptCompiler.wrap`): the registry entry must carry
        // `params`/`samples` too — the WASM script bridge reads them (the TS worker ignores the extras).
        const loadScriptDevice = async (code: string,
                                        headerPattern: RegExp,
                                        headerTag: string,
                                        registryName: string,
                                        functionName: string,
                                        uuid: string): Promise<void> => {
            const match = code.match(headerPattern)
            if (match === null) {return}
            const userCode = code.slice(match[0].length)
            const update = parseInt(match[3])
            await protocol.addModule(ScriptCompiler.wrap({headerTag, registryName, functionName}, uuid, update, userCode))
        }
        const initialize = async (): Promise<void> => {
            for (const box of source.boxGraph.boxes()) {
                if (box instanceof WerkstattDeviceBox) {
                    await loadScriptDevice(box.code.getValue(),
                        /^\/\/ @werkstatt (\w+) (\d+) (\d+)\n/,
                        "werkstatt", "werkstattProcessors", "werkstatt",
                        UUID.toString(box.address.uuid))
                } else if (box instanceof SpielwerkDeviceBox) {
                    await loadScriptDevice(box.code.getValue(),
                        /^\/\/ @spielwerk (\w+) (\d+) (\d+)\n/,
                        "spielwerk", "spielwerkProcessors", "spielwerk",
                        UUID.toString(box.address.uuid))
                } else if (box instanceof ApparatDeviceBox) {
                    await loadScriptDevice(box.code.getValue(),
                        /^\/\/ @apparat (\w+) (\d+) (\d+)\n/,
                        "apparat", "apparatProcessors", "apparat",
                        UUID.toString(box.address.uuid))
                }
            }
            await protocol.initialize(channel.port1, {
                sampleRate,
                numberOfChannels,
                syncStreamBuffer: reader.buffer,
                controlFlagsBuffer,
                project: source.toArrayBuffer(),
                exportConfiguration: optExportConfiguration.unwrapOrUndefined(),
                variant: {...engine.attachment, pluginModules: PluginPackages.moduleUrls(), pluginWorkers: PluginPackages.workerUrls()},
                fetchSample: true,
                schemas: SchemaRegistry.schemaList(),
                placeholders: SchemaRegistry.placeholderList(),
                profileScripts,
                recordBroadcasts
            })
        }
        const {promise: abortPromise, reject: rejectOnAbort} = Promise.withResolvers<never>()
        const onAbort = (): void => rejectOnAbort(Errors.AbortError)
        if (isDefined(abortSignal)) {abortSignal.addEventListener("abort", onAbort, {once: true})}
        const result = await Promises.tryCatch(Promise.race([initialize(), abortPromise]))
        if (isDefined(abortSignal)) {abortSignal.removeEventListener("abort", onAbort)}
        if (result.status === "rejected") {
            terminator.terminate()
            channel.port1.close()
            channel.port2.close()
            worker.terminate()
            return Promise.reject(result.error)
        }
        engineCommands.setupMIDI(port, sab)
        return new OfflineEngineRenderer(
            worker,
            protocol,
            engineCommands,
            terminator,
            reader,
            engineStateIO,
            sampleRate,
            numberOfChannels,
            profileScripts,
            recordBroadcasts.length > 0
        )
    }

    static async start(source: Project,
                       optExportConfiguration: Option<ExportConfiguration>,
                       progress: DefaultObservableValue<number>,
                       abortSignal?: AbortSignal,
                       sampleRate: int = 48_000,
                       observe?: Procedure<RenderResource>
    ): Promise<AudioData> {
        const {timelineBox: {loopArea: {enabled}}, boxGraph} = source
        const wasEnabled = enabled.getValue()
        boxGraph.beginTransaction()
        enabled.setValue(false)
        boxGraph.endTransaction()
        const range = optExportConfiguration.flatMap(cfg => Option.wrap(cfg.range))
        const {startPosition, endPosition} = range.match({
            none: () => ({startPosition: 0 as ppqn, endPosition: source.lastRegionAction()}),
            some: r => r === "full"
                ? {startPosition: 0 as ppqn, endPosition: source.lastRegionAction()}
                : {startPosition: r.start, endPosition: r.end}
        })
        const minDurationSeconds = source.tempoMap.intervalToSeconds(startPosition, endPosition)
        const maxDurationSeconds = minDurationSeconds + 30
        const result = await Promises.tryCatch(
            this.create(source, optExportConfiguration, sampleRate, abortSignal, undefined, false, [], observe).then(renderer =>
                renderer.render({minDurationSeconds, maxDurationSeconds}, startPosition, endPosition, progress, abortSignal)))
        boxGraph.beginTransaction()
        enabled.setValue(wasEnabled)
        boxGraph.endTransaction()
        if (result.status === "rejected") {return Promise.reject(result.error)}
        return result.value
    }

    static async renderSection(source: Project,
                               optExportConfiguration: Option<ExportConfiguration>,
                               section: MixdownSection,
                               progress: DefaultObservableValue<number>,
                               abortSignal?: AbortSignal,
                               sampleRate: int = 48_000
    ): Promise<AudioData> {
        const {timelineBox: {loopArea, markerTrack}, boxGraph} = source
        const {start, end, passes, tail} = section
        const was = {
            loopEnabled: loopArea.enabled.getValue(), from: loopArea.from.getValue(), to: loopArea.to.getValue(),
            markersEnabled: markerTrack.enabled.getValue()
        }
        boxGraph.beginTransaction()
        loopArea.enabled.setValue(passes === 2)
        if (passes === 2) {
            loopArea.from.setValue(start)
            loopArea.to.setValue(end)
        }
        markerTrack.enabled.setValue(false)
        boxGraph.endTransaction()
        const seconds = source.tempoMap.intervalToSeconds(start, end)
        const numFrames = Math.round(seconds * sampleRate)
        const result = await Promises.tryCatch(
            this.create(source, optExportConfiguration, sampleRate, abortSignal).then(renderer => tail
                ? renderer.render({minDurationSeconds: seconds, maxDurationSeconds: seconds + 30}, start, end, progress, abortSignal)
                : renderer.#renderFrames(start, numFrames, passes, progress, abortSignal)))
        boxGraph.beginTransaction()
        loopArea.enabled.setValue(was.loopEnabled)
        loopArea.from.setValue(was.from)
        loopArea.to.setValue(was.to)
        markerTrack.enabled.setValue(was.markersEnabled)
        boxGraph.endTransaction()
        if (result.status === "rejected") {return Promise.reject(result.error)}
        return result.value
    }

    readonly #worker: Worker
    readonly #protocol: OfflineEngineProtocol
    readonly #engineCommands: EngineCommands
    readonly #terminator: Terminator
    readonly #reader: SyncStream.Reader
    readonly #engineStateIO: ReturnType<typeof EngineStateSchema>
    readonly #sampleRate: int
    readonly #numberOfChannels: int
    readonly #profileScripts: boolean
    readonly #recordsBroadcasts: boolean

    #totalFrames: int = 0
    #scriptLoad: Option<ScriptLoadReport> = Option.None
    #recordedBroadcasts: ReadonlyArray<RecordedBroadcast> = []

    private constructor(
        worker: Worker,
        protocol: OfflineEngineProtocol,
        engineCommands: EngineCommands,
        terminator: Terminator,
        reader: SyncStream.Reader,
        engineStateIO: ReturnType<typeof EngineStateSchema>,
        sampleRate: int,
        numberOfChannels: int,
        profileScripts: boolean,
        recordsBroadcasts: boolean
    ) {
        this.#worker = worker
        this.#protocol = protocol
        this.#engineCommands = engineCommands
        this.#terminator = terminator
        this.#reader = reader
        this.#engineStateIO = engineStateIO
        this.#sampleRate = sampleRate
        this.#numberOfChannels = numberOfChannels
        this.#profileScripts = profileScripts
        this.#recordsBroadcasts = recordsBroadcasts
    }

    get sampleRate(): int {return this.#sampleRate}
    get numberOfChannels(): int {return this.#numberOfChannels}
    get totalFrames(): int {return this.#totalFrames}
    // present after `renderFrames` when created with `profileScripts`
    get scriptLoad(): Option<ScriptLoadReport> {return this.#scriptLoad}
    // filled after `renderFrames` when created with `recordBroadcasts`
    get recordedBroadcasts(): ReadonlyArray<RecordedBroadcast> {return this.#recordedBroadcasts}

    async play(): Promise<void> {
        this.#engineCommands.play()
        await this.#engineCommands.queryLoadingComplete()
    }

    stop(): void {
        this.#engineCommands.stop(true)
        this.#protocol.stop()
    }

    setPosition(position: ppqn): void {
        this.#engineCommands.setPosition(position)
    }

    async waitForLoading(abortSignal?: AbortSignal): Promise<void> {
        while (!await abortable(this.#engineCommands.queryLoadingComplete(), abortSignal)) {
            await abortable(Wait.timeSpan(TimeSpan.millis(100)), abortSignal)
        }
    }

    terminate(): void {
        this.#terminator.terminate()
        this.#worker.terminate()
    }

    async step(samples: int): Promise<Float32Array[]> {
        const channels = await this.#protocol.step(samples)
        this.#totalFrames += samples
        return channels
    }

    // Renders exactly `numberOfFrames` from `startPosition` (no silence detection, no implicit tail), then terminates.
    async renderFrames(startPosition: ppqn, numberOfFrames: int, abortSignal?: AbortSignal): Promise<ReadonlyArray<Float32Array>> {
        const rendering = async (): Promise<ReadonlyArray<Float32Array>> => {
            await this.waitForLoading(abortSignal)
            this.setPosition(startPosition)
            await abortable(this.play(), abortSignal)
            await this.waitForLoading(abortSignal)
            const output = Arrays.create(() => new Float32Array(numberOfFrames), this.#numberOfChannels)
            const chunkFrames = RenderQuantum * 375
            for (let offset = 0; offset < numberOfFrames; offset += chunkFrames) {
                const channels = await abortable(this.step(Math.min(chunkFrames, numberOfFrames - offset)), abortSignal)
                channels.forEach((channel, index) => output[index].set(channel, offset))
            }
            if (this.#profileScripts) {this.#scriptLoad = Option.wrap(await this.#protocol.scriptLoad())}
            if (this.#recordsBroadcasts) {this.#recordedBroadcasts = await this.#protocol.recordedBroadcasts()}
            return output
        }
        const result = await Promises.tryCatch(abortable(rendering(), abortSignal))
        this.terminate()
        if (result.status === "rejected") {return Promise.reject(result.error)}
        return result.value
    }

    async #renderFrames(startPosition: ppqn,
                        numFrames: int,
                        passes: int,
                        progress: DefaultObservableValue<number>,
                        abortSignal?: AbortSignal
    ): Promise<AudioData> {
        const totalFrames = numFrames * passes
        const skipFrames = totalFrames - numFrames
        const audioData = AudioData.create(this.#sampleRate, numFrames, this.#numberOfChannels)
        const result = await Promises.tryCatch((async () => {
            await this.waitForLoading(abortSignal)
            this.setPosition(startPosition)
            await abortable(this.play(), abortSignal)
            await this.waitForLoading(abortSignal)
            let rendered = 0
            while (rendered < totalFrames) {
                const numSamples = Math.min(RenderQuantum * 375, totalFrames - rendered)
                const channels = await abortable(this.step(numSamples), abortSignal)
                const sourceOffset = Math.max(0, skipFrames - rendered)
                if (sourceOffset < numSamples) {
                    for (let channelIndex = 0; channelIndex < this.#numberOfChannels; channelIndex++) {
                        audioData.frames[channelIndex]
                            .set(channels[channelIndex].subarray(sourceOffset), rendered + sourceOffset - skipFrames)
                    }
                }
                rendered += numSamples
                progress.setValue(rendered / totalFrames)
            }
            return audioData
        })())
        this.terminate()
        if (result.status === "rejected") {return Promise.reject(result.error)}
        return result.value
    }

    async render(config: OfflineEngineRenderConfig,
                 startPosition: ppqn,
                 endPosition: ppqn,
                 progress: DefaultObservableValue<number>,
                 abortSignal?: AbortSignal
    ): Promise<AudioData> {
        if (isDefined(abortSignal) && abortSignal.aborted) {
            this.terminate()
            return Promise.reject(Errors.AbortError)
        }
        const {promise, reject, resolve} = Promise.withResolvers<AudioData>()
        let cancelled = false
        const span = endPosition - startPosition
        const polling = span > 0
            ? AnimationFrame.add(() => {
                this.#reader.tryRead()
                progress.setValue(Math.min(1.0,
                    Math.max(0, this.#engineStateIO.object.position - startPosition) / span))
            })
            : Terminable.Empty
        const onAbort = (): void => {
            polling.terminate()
            this.stop()
            this.terminate()
            cancelled = true
            reject(Errors.AbortError)
        }
        if (isDefined(abortSignal)) {abortSignal.addEventListener("abort", onAbort, {once: true})}
        const started = await Promises.tryCatch(this.waitForLoading(abortSignal).then(() => {
            if (startPosition !== 0) {this.setPosition(startPosition)}
            return abortable(this.play(), abortSignal)
        }))
        if (started.status === "rejected") {
            if (!cancelled) {
                polling.terminate()
                if (isDefined(abortSignal)) {abortSignal.removeEventListener("abort", onAbort)}
                this.terminate()
                reject(started.error)
            }
            return promise
        }
        this.#protocol.render(config).then(channels => {
            polling.terminate()
            if (isDefined(abortSignal)) {abortSignal.removeEventListener("abort", onAbort)}
            if (cancelled) {return}
            progress.setValue(1.0)
            this.terminate()
            const numberOfFrames = channels[0].length
            const audioData = AudioData.create(this.#sampleRate, numberOfFrames, this.#numberOfChannels)
            for (let channelIndex = 0; channelIndex < this.#numberOfChannels; channelIndex++) {
                audioData.frames[channelIndex].set(channels[channelIndex])
            }
            resolve(audioData)
        }).catch(reason => {
            polling.terminate()
            if (isDefined(abortSignal)) {abortSignal.removeEventListener("abort", onAbort)}
            if (!cancelled) {
                this.terminate()
                reject(reason)
            }
        })
        return promise
    }
}
