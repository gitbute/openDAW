#!/usr/bin/env node
// Studio publishes its live manifest over a local WebSocket.
import {createInterface} from "node:readline"
import {readFileSync} from "node:fs"
import {WebSocket, WebSocketServer} from "ws"

const port = Number(process.env.OPENDAW_MCP_PORT ?? 8790)
const log = message => process.stderr.write(`[opendaw-mcp] ${message}\n`)
const packaged = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"))
const mismatch = "Studio and MCP relay versions differ. Update both, reconnect Studio and restart the MCP client."
const incompatible = agent => typeof agent?.version === "string" && agent.version !== packaged.version
const notConnected = "No studio connected. Ask the user to connect the studio: openDAW menu > Connect Agent."
let studio = null
let agent = null
let initialized = false
let nextId = 0
const pending = new Map()
// Give a studio already retrying its local connection time to publish the live tool list.
const AgentWaitMillis = 5_000
let agentWaiters = []
const agentReady = () => agent !== null ? Promise.resolve() : new Promise(resolve => {
    const timer = setTimeout(() => {
        agentWaiters = agentWaiters.filter(waiter => waiter !== done)
        resolve()
    }, AgentWaitMillis)
    const done = () => {
        clearTimeout(timer)
        resolve()
    }
    agentWaiters.push(done)
})
const send = message => process.stdout.write(`${JSON.stringify(message)}\n`)
// the studio sends content (text, data URL images and audio) or, before content existed, text
const dataOf = url => {
    const comma = typeof url === "string" ? url.indexOf(",") : -1
    const head = comma < 0 ? "" : url.slice(0, comma)
    return head.startsWith("data:") && head.endsWith(";base64") ? {mimeType: head.slice(5, -7), data: url.slice(comma + 1)} : null
}
const blockOf = item => {
    if (item?.type === "inputImage") {
        const image = dataOf(item.imageUrl)
        return image === null ? null : {type: "image", ...image}
    }
    if (item?.type === "inputAudio") {
        const audio = dataOf(item.audioUrl)
        return audio === null ? null : {type: "audio", ...audio}
    }
    return {type: "text", text: String(item?.text ?? "")}
}
const contentOf = message => Array.isArray(message.content)
    ? message.content.map(blockOf).filter(block => block !== null)
    : [{type: "text", text: String(message.text ?? "")}]
const textResult = (text, isError) => ({content: [{type: "text", text}], isError})

const toolsChanged = () => {if (initialized) {send({jsonrpc: "2.0", method: "notifications/tools/list_changed"})}}
const server = new WebSocketServer({host: "127.0.0.1", port})
server.on("listening", () => log(`waiting for the studio on ws://127.0.0.1:${server.address().port}`))
server.on("connection", socket => {
    if (studio !== null) {
        socket.close(1013, "A studio is already connected")
        return
    }
    studio = socket
    log("studio connected")
    socket.on("message", data => {
        const message = JSON.parse(String(data))
        if (message.type === "agent") {
            agent = {version: message.version, instructions: message.instructions, tools: message.tools}
            agentWaiters.forEach(done => done())
            agentWaiters = []
            toolsChanged()
        } else if (message.type === "tool-stage") {
            pending.get(message.id)?.stage(message)
        } else if (message.type === "tool-result") {
            const call = pending.get(message.id)
            pending.delete(message.id)
            call?.finish({content: contentOf(message), isError: message.isError === true})
        }
    })
    socket.on("close", () => {
        studio = null
        agent = null
        pending.forEach(({finish}) => finish(textResult("The studio disconnected.", true)))
        pending.clear()
        toolsChanged()
        log("studio disconnected")
    })
})
const callTool = ({name, arguments: args}, requestId) => new Promise(resolve => {
    if (studio === null || agent === null) {
        resolve(textResult(notConnected, true))
        return
    }
    if (incompatible(agent)) {
        resolve(textResult(mismatch, true))
        return
    }
    const id = ++nextId
    const socket = studio
    const started = Date.now()
    const report = (phase, extra = {}) => log(JSON.stringify({id, tool: name, phase, ms: Date.now() - started, ...extra}))
    report("request")
    const cancel = message => {
        if (!pending.has(id)) {return}
        pending.delete(id)
        finish(textResult(message, true))
        if (socket.readyState === socket.OPEN) {socket.send(JSON.stringify({type: "cancel", id}))}
    }
    const timer = setTimeout(() => cancel("The studio did not answer in time."), 60_000)
    const finish = result => {
        clearTimeout(timer)
        const audio = result.content.filter(block => block.type === "audio").length
        const images = result.content.filter(block => block.type === "image").length
        report(result.isError ? "error" : "ok", audio + images > 0 ? {audio, images} : {})
        resolve(result)
    }
    pending.set(id, {requestId, finish, cancel, stage: message => report(message.phase)})
    studio.send(JSON.stringify({id, kind: "tool", name, arguments: args ?? {}}))
})
const handle = async ({id, method, params}) => {
    switch (method) {
        case "initialize":
            await agentReady()
            initialized = true
            return {
                protocolVersion: params.protocolVersion,
                capabilities: {tools: {listChanged: true}},
                serverInfo: {name: "opendaw", version: packaged.version},
                instructions: incompatible(agent) ? mismatch : agent?.instructions ?? packaged.instructions
            }
        case "ping":
            return {}
        case "tools/list":
            if (studio?.readyState === WebSocket.OPEN) {await agentReady()}
            return {tools: incompatible(agent) ? packaged.tools : agent?.tools ?? packaged.tools}
        case "tools/call":
            return callTool(params, id)
        default:
            throw {code: -32601, message: `Unknown method ${method}`}
    }
}
createInterface({input: process.stdin}).on("line", line => {
    if (line.trim().length === 0) {return}
    const message = JSON.parse(line)
    if (message.id === undefined) {
        if (message.method === "notifications/cancelled") {
            const call = Array.from(pending.values()).find(entry => entry.requestId === message.params?.requestId)
            call?.cancel("The agent cancelled the call.")
        }
        return
    }
    handle(message).then(
        result => send({jsonrpc: "2.0", id: message.id, result}),
        error => send({jsonrpc: "2.0", id: message.id, error: {code: error.code ?? -32603, message: String(error.message ?? error)}}))
}).on("close", () => process.exit(0))
