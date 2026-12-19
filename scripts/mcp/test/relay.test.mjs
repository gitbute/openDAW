import {it} from "node:test"
import assert from "node:assert/strict"
import {spawn} from "node:child_process"
import {once} from "node:events"
import {createInterface} from "node:readline"
import {fileURLToPath} from "node:url"
import {join} from "node:path"
import {mkdtempSync, readFileSync, unlinkSync, rmdirSync, writeFileSync} from "node:fs"
import {tmpdir} from "node:os"
import {WebSocket} from "ws"

const packaged = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8"))

const launch = async context => {
    const directory = mkdtempSync(join(tmpdir(), "opendaw-mcp-"))
    const file = join(directory, "instructions")
    writeFileSync(file, "Old room, call get_studio_docs")
    const relay = spawn(process.execPath, [fileURLToPath(new URL("../relay.mjs", import.meta.url))], {
        env: {...process.env, OPENDAW_MCP_PORT: "0", OPENDAW_MCP_INSTRUCTIONS: file}, windowsHide: true
    })
    context.after(() => {
        relay.stdin.end()
        unlinkSync(file)
        rmdirSync(directory)
    })
    const errors = createInterface({input: relay.stderr})
    const [listening] = await once(errors, "line")
    const url = listening.match(/ws:\/\/\S+/)[0]
    const output = createInterface({input: relay.stdout})[Symbol.asyncIterator]()
    const next = async () => JSON.parse((await output.next()).value)
    const send = (id, method, params = {}) => relay.stdin.write(JSON.stringify({jsonrpc: "2.0", id, method, params}) + "\n")
    const connect = async (tools, version) => {
        const socket = new WebSocket(url)
        await once(socket, "open")
        socket.send(JSON.stringify({type: "agent", instructions: "Use edit_project", tools, version}))
        return socket
    }
    return {connect, send, next, file}
}

it("starts with the packaged solo tools, then relists a live room and forgets it on disconnect", {timeout: 15000}, async context => {
    const {send, next, connect, file} = await launch(context)
    send(1, "initialize", {protocolVersion: "2025-06-18"})
    const {result} = await next()
    assert.equal(result.instructions, packaged.instructions)
    assert.equal(result.serverInfo.version, packaged.version)
    send(2, "tools/list")
    const solo = (await next()).result.tools
    assert.deepEqual(solo, packaged.tools)
    assert.equal(solo.length, 8)
    assert.ok(!solo.some(({name}) => ["chat", "get_studio_docs", "reference"].includes(name)))
    send(3, "tools/call", {name: "inspect_project"})
    assert.match((await next()).result.content[0].text, /No studio connected/)
    const room = [...solo, {name: "chat", description: "Shared room", inputSchema: {type: "object"}}]
    const socket = await connect(room, packaged.version)
    assert.equal((await next()).method, "notifications/tools/list_changed")
    send(4, "tools/list")
    assert.deepEqual((await next()).result.tools, room)
    socket.close()
    assert.equal((await next()).method, "notifications/tools/list_changed")
    send(5, "tools/list")
    assert.deepEqual((await next()).result.tools, solo)
    assert.equal(readFileSync(file, "utf8"), "Old room, call get_studio_docs")
})

it("blocks incompatible calls before forwarding a change", {timeout: 15000}, async context => {
    const {send, next, connect} = await launch(context)
    const socket = await connect(packaged.tools, "old")
    socket.on("message", () => assert.fail("Forwarded incompatible edit"))
    send(1, "initialize", {protocolVersion: "2025-06-18"})
    assert.match((await next()).result.instructions, /reconnect Studio/)
    send(2, "tools/call", {name: "edit_project", arguments: {apply: true}})
    const {result} = await next()
    assert.equal(result.isError, true)
    assert.match(result.content[0].text, /reconnect Studio/)
    socket.close()
})

it("forwards schemas, aliases and media and replaces the tool list on reconnect", {timeout: 15000}, async context => {
    const {send, next, connect} = await launch(context)
    const tools = [{name: "preview_sounds", description: "Preview", inputSchema: {
        type: "object", properties: {audio: {type: "boolean", description: "Include clip"}}
    }}]
    const socket = await connect(tools)
    send(1, "initialize", {protocolVersion: "2025-06-18"})
    assert.equal((await next()).result.instructions, "Use edit_project")
    send(2, "tools/list")
    assert.deepEqual((await next()).result.tools, tools)
    for (const name of ["preview_sounds", "audition", "get_studio_docs", "reference"]) {
        const args = name === "audition" ? {hear: true} : {audio: true}
        send(3, "tools/call", {name, arguments: args})
        const [data] = await once(socket, "message")
        const call = JSON.parse(String(data))
        assert.equal(call.name, name)
        assert.deepEqual(call.arguments, args)
        socket.send(JSON.stringify({type: "tool-result", id: call.id, content: [
            {type: "inputText", text: "result"}, {type: "inputAudio", audioUrl: "data:audio/wav;base64,YWJj"}
        ]}))
        assert.deepEqual((await next()).result.content, [
            {type: "text", text: "result"}, {type: "audio", data: "YWJj", mimeType: "audio/wav"}
        ])
    }
    socket.close()
    assert.equal((await next()).method, "notifications/tools/list_changed")
    const shared = [...tools, {name: "chat", description: "Send", inputSchema: {type: "object"}}]
    const replacement = await connect(shared)
    assert.equal((await next()).method, "notifications/tools/list_changed")
    send(4, "tools/list")
    assert.deepEqual((await next()).result.tools, shared)
    replacement.close()
})
