import type {IncomingMessage} from "node:http"
import type {Duplex} from "node:stream"
import {isDefined, tryCatch} from "@opendaw/lib-std"
import type {Plugin} from "vite"
import {WebSocket, WebSocketServer} from "ws"
import {CLAUDE_AGENT_PATH} from "../ClaudeProtocol"
import {ClaudeAgentHub, ClaudeAgentHubOptions} from "./ClaudeAgentHub"

const MaxPayload = 64 * 1024 * 1024

const isLoopback = (address: string): boolean =>
    address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1"

const isSameOrigin = (request: IncomingMessage): boolean => {
    const {origin, host} = request.headers
    if (!isDefined(origin) || !isDefined(host)) {return false}
    const parsed = tryCatch(() => new URL(origin).host)
    return parsed.status === "success" && parsed.value === host
}

// Dev server only: hosts the Claude Agent SDK sessions behind a same-origin WebSocket.
export const claudeAgentPlugin = (options: ClaudeAgentHubOptions = {}): Plugin => ({
    name: "opendaw-claude-agent",
    apply: "serve",
    configureServer(server) {
        const httpServer = server.httpServer
        if (!isDefined(httpServer)) {return}
        const hub = new ClaudeAgentHub(options)
        const sockets = new WebSocketServer({noServer: true, maxPayload: MaxPayload})
        httpServer.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
            if ((request.url ?? "").split("?")[0] !== CLAUDE_AGENT_PATH) {return}
            if (!isLoopback(request.socket.remoteAddress ?? "") || !isSameOrigin(request)) {
                socket.destroy()
                return
            }
            sockets.handleUpgrade(request, socket, head, webSocket => {
                const connection = hub.connect({
                    send: text => {if (webSocket.readyState === WebSocket.OPEN) {webSocket.send(text)}},
                    close: () => webSocket.close()
                })
                webSocket.on("message", data => connection.receive(data.toString()))
                webSocket.on("close", () => connection.closed())
                webSocket.on("error", error => console.warn("[claude-agent] socket error", error.message))
            })
        })
        httpServer.on("close", () => {
            hub.dispose()
            sockets.close()
        })
    }
})
