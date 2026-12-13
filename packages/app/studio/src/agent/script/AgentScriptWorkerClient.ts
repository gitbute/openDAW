import {EmptyExec, Exec, int, isDefined, isNull, Nullable, Terminable} from "@opendaw/lib-std"
import {Communicator, Messenger} from "@opendaw/lib-runtime"
import {
    AgentScriptChannels,
    AgentScriptExecutionProtocol,
    AgentScriptOutcome,
    ScriptExecutionContext,
    ScriptHostProtocol
} from "@opendaw/studio-scripting"

type Connection = { worker: Worker, executor: AgentScriptExecutionProtocol, host: Terminable }

// Owns the agent's script worker and replaces it when a script hangs past the timeout.
export class AgentScriptWorkerClient implements Terminable {
    readonly #host: ScriptHostProtocol
    readonly #workerUrl: string
    readonly #timeoutMillis: int
    readonly #onStop: Exec
    #connection: Nullable<Connection>

    // onStop runs whenever the worker is stopped, to abort host work the stopped script started
    constructor(host: ScriptHostProtocol, workerUrl: string, timeoutMillis: int, onStop: Exec = EmptyExec) {
        this.#host = host
        this.#workerUrl = workerUrl
        this.#timeoutMillis = timeoutMillis
        this.#onStop = onStop
        this.#connection = null
    }

    async execute(script: string, context: ScriptExecutionContext, signal?: AbortSignal): Promise<AgentScriptOutcome> {
        signal?.throwIfAborted()
        const {executor} = this.#connect()
        return new Promise<AgentScriptOutcome>((resolve, reject) => {
            const cleanup = (): void => {
                clearTimeout(timer)
                signal?.removeEventListener("abort", cancel)
            }
            const cancel = (): void => {
                cleanup()
                this.terminate()
                reject(signal?.reason)
            }
            signal?.addEventListener("abort", cancel, {once: true})
            const timer = setTimeout(() => {
                cleanup()
                this.terminate()
                reject(new Error(`Script did not finish within ${Math.round(this.#timeoutMillis / 1000)}s and was stopped`))
            }, this.#timeoutMillis)
            executor.executeAgentScript(script, context).then(resolve, reject).finally(cleanup)
        })
    }

    terminate(): void {
        if (isNull(this.#connection)) {return}
        this.#connection.host.terminate()
        this.#connection.worker.terminate()
        this.#connection = null
        this.#onStop()
    }

    #connect(): Connection {
        if (isDefined(this.#connection)) {return this.#connection}
        const worker = new Worker(this.#workerUrl, {type: "module"})
        const messenger = Messenger.for(worker)
        const host = Communicator.executor<ScriptHostProtocol>(messenger.channel(AgentScriptChannels.Host), this.#host)
        const executor = Communicator.sender<AgentScriptExecutionProtocol>(messenger.channel(AgentScriptChannels.Execution),
            dispatcher => new class implements AgentScriptExecutionProtocol {
                executeAgentScript(script: string, context: ScriptExecutionContext): Promise<AgentScriptOutcome> {
                    return dispatcher.dispatchAndReturn(this.executeAgentScript, script, context)
                }
            })
        this.#connection = {worker, executor, host}
        return this.#connection
    }
}
