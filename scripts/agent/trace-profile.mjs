import {readdirSync, readFileSync, statSync} from "node:fs"
import {join} from "node:path"
import {homedir} from "node:os"

const since = new Date(process.argv[2]).getTime()
const until = process.argv[3] ? new Date(process.argv[3]).getTime() : Infinity
const projects = join(homedir(), ".claude", "projects")
const root = readdirSync(projects).find(name => name.includes("opendaw-claude-agent"))
const files = []
const walk = dir => {
    for (const name of readdirSync(dir)) {
        const path = join(dir, name)
        const stat = statSync(path)
        if (stat.isDirectory()) walk(path)
        else if (name.endsWith(".jsonl") && stat.mtimeMs > since) files.push(path)
    }
}
walk(join(projects, root))
const sizeOf = content => typeof content === "string" ? content.length
    : Array.isArray(content) ? content.reduce((sum, block) => sum + (block.type === "text" ? block.text.length : block.type === "image" ? 1500 : 0), 0) : 0
const calls = new Map()
const done = []
let usage = {input: 0, cacheRead: 0, output: 0}
for (const file of files) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
        if (line.length === 0) continue
        const entry = JSON.parse(line)
        const time = Date.parse(entry.timestamp ?? 0)
        if (time < since || time > until) continue
        const message = entry.message
        if (message?.usage) {
            usage.input += message.usage.input_tokens ?? 0
            usage.cacheRead += message.usage.cache_read_input_tokens ?? 0
            usage.output += message.usage.output_tokens ?? 0
        }
        if (!Array.isArray(message?.content)) continue
        for (const block of message.content) {
            if (block.type === "tool_use") calls.set(block.id, {name: block.name.replace("mcp__daw__", ""), input: block.input, start: time, agent: entry.isSidechain ? "sub" : "main"})
            if (block.type === "tool_result") {
                const call = calls.get(block.tool_use_id)
                if (call) done.push({...call, ms: time - call.start, size: sizeOf(block.content), error: block.is_error === true})
            }
        }
    }
}
const byTool = new Map()
for (const call of done) {
    const stat = byTool.get(call.name) ?? {count: 0, ms: 0, size: 0, maxSize: 0}
    stat.count++
    stat.ms += call.ms
    stat.size += call.size
    stat.maxSize = Math.max(stat.maxSize, call.size)
    byTool.set(call.name, stat)
}
const span = done.length > 0 ? (Math.max(...done.map(call => call.start + call.ms)) - Math.min(...done.map(call => call.start))) / 1000 : 0
console.log(`calls ${done.length}, wall ${Math.round(span)} s, tokens: input ${usage.input}, cache read ${usage.cacheRead}, output ${usage.output}`)
console.log("\ntool             count  total s  avg s   total chars  avg chars  max chars")
for (const [name, stat] of [...byTool].sort((a, b) => b[1].ms - a[1].ms)) {
    console.log(`${name.padEnd(16)} ${String(stat.count).padStart(5)} ${String(Math.round(stat.ms / 1000)).padStart(8)} ${(stat.ms / stat.count / 1000).toFixed(1).padStart(6)} ${String(stat.size).padStart(13)} ${String(Math.round(stat.size / stat.count)).padStart(10)} ${String(stat.maxSize).padStart(10)}`)
}
const describe = call => {
    const input = call.input ?? {}
    if (call.name === "run_script") return `${input.apply === false ? "dry" : "apply"} ${String(input.code ?? "").split("\n").find(text => /\S/.test(text) && !/getProject|^\s*const (B|S|BAR|Q)\b/.test(text))?.trim().slice(0, 70) ?? ""}`
    return JSON.stringify(input).slice(0, 90)
}
console.log("\n=== slowest 8")
for (const call of [...done].sort((a, b) => b.ms - a.ms).slice(0, 8)) console.log(`${(call.ms / 1000).toFixed(0).padStart(4)} s  ${call.name}  ${describe(call)}`)
console.log("\n=== largest results 6")
for (const call of [...done].sort((a, b) => b.size - a.size).slice(0, 6)) console.log(`${String(call.size).padStart(7)} chars  ${call.name}  ${describe(call)}`)
console.log("\n=== timeline (main agent)")
const first = Math.min(...done.map(call => call.start))
for (const call of done.filter(call => call.agent === "main").sort((a, b) => a.start - b.start)) {
    console.log(`${String(Math.round((call.start - first) / 1000)).padStart(5)} s  ${call.name.padEnd(16)} ${(call.ms / 1000).toFixed(0).padStart(4)} s  ${describe(call)}${call.error ? "  [ERROR]" : ""}`)
}
