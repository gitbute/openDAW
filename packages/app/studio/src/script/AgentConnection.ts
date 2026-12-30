import {
    DefaultObservableValue, isDefined, isNotNull, MutableObservableOption, Nullable, ObservableOption, ObservableValue,
    Option, Optional, RuntimeNotifier, tryCatch
} from "@opendaw/lib-std"
import {IconSymbol} from "@opendaw/studio-enums"
import {Browser} from "@opendaw/lib-dom"
import type {StudioService} from "@/service/StudioService"
import type {ToolProgress} from "@/agent/AgentTool"
import {AgentMcp} from "@/agent/AgentMcp"

export type AgentConnectionState = "off" | "waiting" | "connected"

export type AgentRelayMode = "server" | "local"

export type AgentToken = { readonly token: string, readonly expires: number }

type AgentToolCall = { readonly id: number, readonly kind: "tool", readonly name: string, readonly arguments: unknown }

const isToolCall = (value: unknown): value is AgentToolCall =>
    typeof value === "object" && isNotNull(value) && typeof Reflect.get(value, "id") === "number"
    && Reflect.get(value, "kind") === "tool" && typeof Reflect.get(value, "name") === "string"

const argumentOf = (args: unknown, name: string): unknown =>
    typeof args === "object" && isNotNull(args) ? Reflect.get(args, name) : undefined

const isTokenMessage = (value: unknown): value is { readonly type: "token", readonly token?: string, readonly expires: number } =>
    typeof value === "object" && isNotNull(value) && Reflect.get(value, "type") === "token"
    && typeof Reflect.get(value, "expires") === "number"

const isAgentToken = (value: unknown): value is AgentToken =>
    typeof value === "object" && isNotNull(value)
    && typeof Reflect.get(value, "token") === "string" && typeof Reflect.get(value, "expires") === "number"

const readStorage = (key: string): Nullable<string> => {
    const result = tryCatch(() => localStorage.getItem(key))
    return result.status === "success" ? result.value : null
}

const writeStorage = (key: string, value: string): void => {tryCatch(() => localStorage.setItem(key, value))}

const notify = (message: string): void => RuntimeNotifier.notify({message, icon: IconSymbol.toName(IconSymbol.Robot)})

export class AgentConnection {
    static readonly LocalUrl = "ws://127.0.0.1:8790"
    // a self-hosted dev server runs its own relay: tabs through its /agent proxy, agents over plain HTTP on port 8791
    static readonly ServerUrl = import.meta.env.SELF_HOSTED ? `wss://${window.location.host}/agent/studio`
        : Browser.isLocalHost() ? "ws://127.0.0.1:8791/agent/studio" : "wss://live.opendaw.studio/agent/studio"
    static readonly ServerMcpUrl = import.meta.env.SELF_HOSTED ? `http://${window.location.hostname === "localhost" ? "127.0.0.1" : window.location.hostname}:8791/agent/mcp`
        : Browser.isLocalHost() ? "http://127.0.0.1:8791/agent/mcp" : "https://live.opendaw.studio/agent/mcp"
    static readonly TokenKey = "agent-relay-token"
    static readonly ModeKey = "agent-relay-mode"
    static readonly RetryMillis = 2000
    static readonly ConnectMillis = 5000
    static readonly ServerUnreachable = Browser.isLocalHost()
        ? "The openDAW server is not running on this computer. Start it or choose Local Relay."
        : "The openDAW server is not reachable."
    static readonly LocalUnreachable = "No local relay found on this computer. Start one, then connect again."
    readonly #state: DefaultObservableValue<AgentConnectionState>
    readonly #mode: DefaultObservableValue<AgentRelayMode>
    readonly #token: MutableObservableOption<AgentToken>

    #socket: Option<WebSocket> = Option.None
    #timeout: Option<number> = Option.None
    #retry: Option<number> = Option.None
    readonly #mcp: AgentMcp

    constructor(service: StudioService) {
        this.#mcp = new AgentMcp(service)
        this.#state = new DefaultObservableValue<AgentConnectionState>("off")
        this.#mode = new DefaultObservableValue<AgentRelayMode>(readStorage(AgentConnection.ModeKey) === "local" ? "local" : "server")
        this.#token = new MutableObservableOption<AgentToken>()
        const stored = tryCatch(() => JSON.parse(readStorage(AgentConnection.TokenKey) ?? "null"))
        if (stored.status === "success" && isAgentToken(stored.value) && stored.value.expires > Date.now()) {
            this.#token.wrap(stored.value)
        }
    }

    get state(): ObservableValue<AgentConnectionState> {return this.#state}
    get mode(): ObservableValue<AgentRelayMode> {return this.#mode}
    get token(): ObservableOption<AgentToken> {return this.#token}

    connect(mode: AgentRelayMode): void {
        this.#close()
        this.#mode.setValue(mode)
        writeStorage(AgentConnection.ModeKey, mode)
        this.#state.setValue("waiting")
        this.#timeout = Option.wrap(window.setTimeout(() => {
            this.#close()
            notify(mode === "server" ? AgentConnection.ServerUnreachable : AgentConnection.LocalUnreachable)
        }, AgentConnection.ConnectMillis))
        this.#open()
    }

    renew(): void {
        if (this.#mode.getValue() !== "server") {return}
        this.#socket.ifSome(socket => {
            if (socket.readyState === WebSocket.OPEN) {socket.send(JSON.stringify({type: "renew"}))}
        })
    }

    disconnect(): void {
        const state = this.#state.getValue()
        if (state === "off") {return}
        this.#close()
        notify(state === "connected" ? "Agent disconnected" : "Connecting to the agent cancelled")
    }

    #close(): void {
        this.#clearTimeout()
        this.#state.setValue("off")
        this.#mcp.reset("The studio disconnected")
        this.#retry.ifSome(handle => clearTimeout(handle))
        this.#retry = Option.None
        this.#socket.ifSome(socket => socket.close())
        this.#socket = Option.None
    }

    #clearTimeout(): void {
        this.#timeout.ifSome(handle => clearTimeout(handle))
        this.#timeout = Option.None
    }

    #connected(): void {
        this.#clearTimeout()
        this.#state.setValue("connected")
    }

    #open(): void {
        this.#retry = Option.None
        const server = this.#mode.getValue() === "server"
        const socket = new WebSocket(server ? AgentConnection.ServerUrl : AgentConnection.LocalUrl)
        this.#socket = Option.wrap(socket)
        const sendAgent = () => this.#mcp.agent().then(
            agent => {if (socket.readyState === WebSocket.OPEN) {socket.send(JSON.stringify({type: "agent", ...agent}))}},
            error => console.warn("Could not send the agent tools", error))
        const room = this.#mcp.observeRoom(() => {
            if (socket.readyState === WebSocket.OPEN && this.#state.getValue() === "connected") {sendAgent()}
        })
        socket.onopen = () => {
            if (this.#socket.unwrapOrNull() !== socket) {return}
            if (server) {
                socket.send(JSON.stringify({type: "hello", token: this.#token.match({none: () => null, some: ({token}) => token})}))
            } else {
                this.#connected()
                sendAgent()
            }
        }
        const calls = new Map<number, AbortController>()
        socket.onmessage = async (event: MessageEvent) => {
            if (this.#socket.unwrapOrNull() !== socket) {return}
            const request: unknown = JSON.parse(String(event.data))
            if (argumentOf(request, "type") === "cancel") {
                const id = argumentOf(request, "id")
                if (typeof id === "number") {calls.get(id)?.abort()}
                return
            }
            if (isTokenMessage(request)) {
                if (isDefined(request.token) && this.#state.getValue() === "connected") {
                    this.#mcp.reset("The agent token changed")
                }
                this.#storeToken(request.token, request.expires)
                if (this.#state.getValue() !== "connected") {
                    this.#connected()
                    sendAgent()
                }
                return
            }
            if (!isToolCall(request) || this.#state.getValue() !== "connected") {return}
            const controller = new AbortController()
            calls.set(request.id, controller)
            const progress: ToolProgress = phase => {
                if (controller.signal.aborted || socket.readyState !== WebSocket.OPEN) {return}
                socket.send(JSON.stringify({type: "tool-stage", id: request.id, phase, hidden: document.hidden}))
            }
            progress("received")
            const result = await this.#mcp.call(request.name, request.arguments, controller.signal, progress)
                .catch(error => AgentMcp.failure(String(error)))
            calls.delete(request.id)
            if (controller.signal.aborted || socket.readyState !== WebSocket.OPEN) {return}
            socket.send(JSON.stringify({type: "tool-result", id: request.id, ...result}))
        }
        socket.onclose = () => {
            room.terminate()
            calls.forEach(controller => controller.abort())
            calls.clear()
            if (this.#socket.unwrapOrNull() !== socket) {return}
            this.#mcp.reset("The studio disconnected")
            this.#socket = Option.None
            if (this.#state.getValue() === "off") {return}
            this.#state.setValue("waiting")
            this.#retry = Option.wrap(window.setTimeout(() => this.#open(), AgentConnection.RetryMillis))
        }
    }

    #storeToken(token: Optional<string>, expires: number): void {
        const value = isDefined(token) ? token : this.#token.match({none: () => null, some: current => current.token})
        if (!isDefined(value)) {return}
        const next: AgentToken = {token: value, expires}
        this.#token.wrap(next)
        writeStorage(AgentConnection.TokenKey, JSON.stringify(next))
    }
}
