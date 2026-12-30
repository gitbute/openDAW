import http from "node:http"
import {readFileSync} from "node:fs"
import {WebSocketServer} from "ws"
import {TokenStore} from "./tokens.js"
import {RateLimit} from "./rate-limit.js"

const StudioPath = "/agent/studio"
const McpPath = "/agent/mcp"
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

const resultInfo = (tool, result) => {
    const text = result.content[0]?.text ?? ""
    if (tool === "chat") {return {}}
    if ((tool === "edit_project" || tool === "edit") && text.startsWith("{")) {
        const stage = /"stage":"(typecheck|runtime|apply|done)"/.exec(text)?.[1]
        return {stage}
    }
    if (result.isError) {
        return {reason: text.split("\n", 1)[0].replace(/Bearer\s+\S+|https?:\/\/\S+/gi, "[redacted]").slice(0, 240)}
    }
    if ((tool === "browse_library" || tool === "browse") && text.includes('"unavailable"')) {
        const unavailable = /"unavailable":"([^"]{1,200})"/.exec(text)?.[1]
        return {unavailable}
    }
    const audio = result.content.filter(block => block.type === "audio").length
    const images = result.content.filter(block => block.type === "image").length
    return audio + images > 0 ? {audio, images} : {}
}

const ReplacedCode = 4000
const TutorialTools = ["test_tutorial", "publish_tutorial"]
const packaged = JSON.parse(readFileSync(new URL("./manifest.json", import.meta.url), "utf8"))
const mismatch = "Studio and MCP relay versions differ. Update both, reconnect Studio and restart the MCP client."
const incompatible = agent => typeof agent?.version === "string" && agent.version !== packaged.version
const notConnected = "No studio is connected with this token. Ask the user to open openDAW, choose openDAW menu > Connect Agent > " +
    "Copy Command and run the copied command again, then start a new session."

export const createRelay = ({
                                host = "127.0.0.1", port = 8790, tokenFile = null, origins,
                                tokenTtl = 30 * 24 * 60 * 60 * 1000, callTimeout = 60_000, tutorialTimeout = 10 * 60_000, maxPending = 8,
                                maxBody = 1024 * 1024, maxMessage = 4 * 1024 * 1024, helloTimeout = 10_000, now = Date.now,
                                failureLimit = 10, failureWindow = 60_000, blockDuration = 10 * 60_000, log = () => {}, trace = () => {}
                            }) => {
    const tokens = new TokenStore({file: tokenFile, ttl: tokenTtl, now})
    const limiter = new RateLimit({limit: failureLimit, window: failureWindow, block: blockDuration, now})
    const studios = new Map()
    let nextId = 0
    const clientOf = request => {
        const forwarded = request.headers["x-forwarded-for"]
        const remote = request.socket.remoteAddress
        const local = remote === "127.0.0.1" || remote === "::1" || remote === "::ffff:127.0.0.1"
        return local && typeof forwarded === "string" ? forwarded.split(",")[0].trim() : remote
    }
    const closeStudio = (studio, code, reason) => {
        studio.waiters.forEach(done => done())
        studio.pending.forEach(({resolve, timer}) => {
            clearTimeout(timer)
            resolve(textResult("The studio disconnected.", true), "disconnected")
        })
        studio.pending.clear()
        studio.socket.close(code, reason)
    }
    const attach = (socket, hash) => {
        const previous = studios.get(hash)
        if (previous !== undefined) {
            studios.delete(hash)
            closeStudio(previous, ReplacedCode, "Another studio connected with this token")
        }
        const studio = {socket, hash, pending: new Map(), agent: packaged, waiters: new Set()}
        studios.set(hash, studio)
        return studio
    }
    const waitForManifest = studio => new Promise(resolve => {
        const done = () => {
            clearTimeout(timer)
            studio.waiters.delete(done)
            resolve()
        }
        const timer = setTimeout(done, 5_000)
        studio.waiters.add(done)
    })
    const sendToken = (socket, hash, token) =>
        socket.send(JSON.stringify({type: "token", token, expires: tokens.expires(hash)}))
    const wss = new WebSocketServer({noServer: true, maxPayload: maxMessage})
    wss.on("connection", socket => {
        let studio = null
        const hello = setTimeout(() => socket.close(1008, "No hello"), helloTimeout)
        socket.on("message", data => {
            let message
            try {message = JSON.parse(String(data))} catch {return}
            if (studio === null) {
                if (message.type !== "hello") {return}
                clearTimeout(hello)
                const known = tokens.resolve(message.token)
                if (known !== null) {
                    studio = attach(socket, known)
                    socket.send(JSON.stringify({type: "token", expires: tokens.expires(known)}))
                } else {
                    const {token, hash} = tokens.issue()
                    studio = attach(socket, hash)
                    sendToken(socket, hash, token)
                }
                log("studio connected")
                return
            }
            if (studios.get(studio.hash) !== studio) {return}
            if (message.type === "agent") {
                studio.agent = {version: message.version, instructions: message.instructions, tools: message.tools}
                studio.waiters.forEach(done => done())
            } else if (message.type === "renew") {
                studio.pending.forEach(call => call.cancel("The agent token changed."))
                const old = studio.hash
                const {token, hash} = tokens.issue()
                studios.delete(old)
                tokens.revoke(old)
                studio.hash = hash
                studios.set(hash, studio)
                sendToken(socket, hash, token)
            } else if (message.type === "tool-stage") {
                studio.pending.get(message.id)?.stage(message)
            } else if (message.type === "tool-result") {
                const call = studio.pending.get(message.id)
                if (call === undefined) {return}
                studio.pending.delete(message.id)
                clearTimeout(call.timer)
                call.resolve({content: contentOf(message), isError: message.isError === true}, message.isError ? "error" : "ok")
            }
        })
        socket.on("close", () => {
            clearTimeout(hello)
            if (studio === null) {return}
            studio.waiters.forEach(done => done())
            if (studios.get(studio.hash) === studio) {studios.delete(studio.hash)}
            studio.pending.forEach(({resolve, timer}) => {
                clearTimeout(timer)
                resolve(textResult("The studio disconnected.", true), "disconnected")
            })
            studio.pending.clear()
            log("studio disconnected")
        })
    })
    const callStudio = (hash, name, args, abandoned, requestId) => new Promise(resolve => {
        const id = ++nextId
        const started = now()
        const tool = typeof name === "string" ? name.slice(0, 48) : "unknown"
        const event = (phase, extra = {}) => trace({id, tool, phase, ms: now() - started, ...extra})
        const studio = studios.get(hash)
        const detail = tool === "browse_library" || tool === "browse" ? args?.kind
            : tool === "get_studio_docs" || tool === "reference" ? args?.topic ?? args?.device : undefined
        event("request", {rpc: typeof requestId === "number" ? requestId : undefined,
            detail: typeof detail === "string" ? detail.slice(0, 64) : undefined, pending: studio?.pending.size})
        const finish = (result, phase) => {
            event(phase, resultInfo(tool, result))
            resolve(result)
        }
        if ((studio?.agent ?? packaged) === packaged) {
            finish(textResult(notConnected, true), "offline")
            return
        }
        if (incompatible(studio.agent)) {
            finish(textResult(mismatch, true), "incompatible")
            return
        }
        if (studio.pending.size >= maxPending) {
            finish(textResult("Too many calls at once, wait for the running ones.", true), "busy")
            return
        }
        let last = "sent"
        const stage = ({phase, hidden}) => {
            if (!["received", "running", "committed", "render", "rendered", "compile", "execute", "apply"].includes(phase)) {return}
            last = phase
            event(phase, {hidden: hidden === true})
        }
        const cancel = (message, phase = "cancelled") => {
            if (!studio.pending.delete(id)) {return}
            clearTimeout(timer)
            finish(textResult(message, true), phase)
            if (studio.socket.readyState === studio.socket.OPEN) {studio.socket.send(JSON.stringify({type: "cancel", id}))}
        }
        const timer = setTimeout(() => cancel(`The studio did not answer in time. Call #${id}, last stage: ${last}.`, "timeout"), TutorialTools.includes(name) ? tutorialTimeout : callTimeout)
        studio.pending.set(id, {resolve: finish, timer, requestId, cancel, stage})
        abandoned?.addEventListener("abort", () => cancel("The agent stopped waiting.", "abandoned"), {once: true})
        studio.socket.send(JSON.stringify({id, kind: "tool", name, arguments: args ?? {}}))
    })
    const handleRpc = async (hash, {id, method, params}, abandoned) => {
        const studio = studios.get(hash)
        if ((method === "initialize" || method === "tools/list") && studio?.agent === packaged) {
            await waitForManifest(studio)
        }
        const agent = studios.get(hash)?.agent
        switch (method) {
            case "initialize":
                return {
                    protocolVersion: params?.protocolVersion ?? "2025-06-18",
                    capabilities: {tools: {}},
                    serverInfo: {name: "opendaw", version: packaged.version},
                    instructions: incompatible(agent) ? mismatch : agent?.instructions ?? packaged.instructions
                }
            case "ping":
                return {}
            case "tools/list":
                return {tools: incompatible(agent) ? packaged.tools : agent?.tools ?? packaged.tools}
            case "tools/call": {
                return callStudio(hash, params?.name, params?.arguments, abandoned, id)
            }
            default:
                throw {code: -32601, message: `Unknown method ${method}`}
        }
    }
    const respond = (response, status, body) => {
        response.writeHead(status, {"Content-Type": "application/json"})
        response.end(body === undefined ? "" : JSON.stringify(body))
    }
    const readBody = request => new Promise((resolve, reject) => {
        const chunks = []
        let size = 0
        request.on("data", chunk => {
            size += chunk.length
            if (size > maxBody * 4) {
                request.destroy()
                reject(new Error("too large"))
                return
            }
            if (size <= maxBody) {chunks.push(chunk)}
        })
        request.on("end", () => size > maxBody
            ? reject(new Error("too large"))
            : resolve(Buffer.concat(chunks).toString("utf8")))
        request.on("error", reject)
    })
    const handleMcp = async (request, response) => {
        const client = clientOf(request)
        if (limiter.isBlocked(client)) {return respond(response, 429, {error: "Too many failed attempts"})}
        const header = request.headers["authorization"]
        const token = typeof header === "string" && header.startsWith("Bearer ") ? header.slice(7).trim() : null
        const hash = tokens.resolve(token)
        if (hash === null) {
            limiter.fail(client)
            return respond(response, 401, {error: "Unknown or expired token"})
        }
        if (request.method !== "POST") {
            response.writeHead(405, {"Allow": "POST"})
            return response.end()
        }
        let message
        try {
            message = JSON.parse(await readBody(request))
        } catch (error) {
            return error.message === "too large"
                ? respond(response, 413, {error: "Request too large"})
                : respond(response, 400, {jsonrpc: "2.0", id: null, error: {code: -32700, message: "Parse error"}})
        }
        if (message === null || typeof message !== "object" || Array.isArray(message)) {
            return respond(response, 400, {jsonrpc: "2.0", id: null, error: {code: -32600, message: "Invalid request"}})
        }
        if (message.id === undefined) {
            if (message.method === "notifications/cancelled" && message.params?.requestId !== undefined) {
                const pending = Array.from(studios.get(hash)?.pending.values() ?? [])
                const calls = pending.filter(call => call.requestId === message.params.requestId)
                if (calls.length === 1) {calls[0].cancel("The agent cancelled the call.")}
            }
            return respond(response, 202)
        }
        const abandon = new AbortController()
        response.on("close", () => {if (!response.writableFinished) {abandon.abort()}})
        try {
            respond(response, 200, {jsonrpc: "2.0", id: message.id, result: await handleRpc(hash, message, abandon.signal)})
        } catch (error) {
            respond(response, 200, {jsonrpc: "2.0", id: message.id, error: {code: error.code ?? -32603, message: String(error.message ?? error)}})
        }
    }
    const server = http.createServer((request, response) => {
        const path = (request.url ?? "/").split("?")[0]
        if (path === McpPath) {
            handleMcp(request, response).catch(() => respond(response, 500))
            return
        }
        respond(response, 404, {error: "Not found"})
    })
    server.on("upgrade", (request, socket, head) => {
        const path = (request.url ?? "/").split("?")[0]
        if (path !== StudioPath || !origins.includes(request.headers.origin)) {
            socket.write("HTTP/1.1 403 Forbidden\r\n\r\n")
            socket.destroy()
            return
        }
        wss.handleUpgrade(request, socket, head, ws => wss.emit("connection", ws, request))
    })
    return {
        listen: () => new Promise(resolve => server.listen(port, host, () => resolve(server.address().port))),
        close: () => new Promise(resolve => {
            studios.forEach(studio => closeStudio(studio, 1001, "Server shutdown"))
            studios.clear()
            wss.close()
            server.close(() => resolve())
            server.closeAllConnections()
        })
    }
}
