import {isDefined, Nullable, Optional} from "@opendaw/lib-std"
import {CLAUDE_AGENT_PATH} from "./ClaudeProtocol"

export type ClaudeTransportHandlers = {
    message(text: string): void
    closed(reason: Nullable<string>): void
}

export type ClaudeTransport = {
    open(handlers: ClaudeTransportHandlers): Promise<void>
    send(text: string): void
    close(): void
}

export namespace ClaudeTransport {
    export const defaultUrl = (): string =>
        `${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}${CLAUDE_AGENT_PATH}`

    export const webSocket = (url: string): ClaudeTransport => {
        let socket: Optional<WebSocket> = undefined
        return {
            open: handlers => new Promise((resolve, reject) => {
                const next = new WebSocket(url)
                let opened = false
                socket = next
                next.onopen = () => {
                    opened = true
                    resolve()
                }
                next.onmessage = event => {if (typeof event.data === "string") {handlers.message(event.data)}}
                next.onclose = event => {
                    if (socket === next) {socket = undefined}
                    if (opened) {
                        handlers.closed(event.reason.length > 0 ? event.reason : null)
                    } else {
                        reject(new Error(`Could not reach the Claude agent at ${url}. It runs inside the studio dev server.`))
                    }
                }
            }),
            send: text => {if (isDefined(socket) && socket.readyState === WebSocket.OPEN) {socket.send(text)}},
            close: () => socket?.close()
        }
    }
}
