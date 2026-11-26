import {readdirSync, readFileSync, statSync} from "node:fs"
import {join} from "node:path"
import {homedir} from "node:os"

const since = new Date(process.argv[2]).getTime()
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
const calls = new Map()
const stats = new Map()
const errors = []
const textOf = content => Array.isArray(content)
    ? content.map(block => block.type === "text" ? block.text : "").join(" ")
    : String(content ?? "")
for (const file of files) {
    for (const line of readFileSync(file, "utf8").split("\n")) {
        if (line.length === 0) continue
        const entry = JSON.parse(line)
        if (Date.parse(entry.timestamp ?? 0) < since) continue
        const content = entry.message?.content
        if (!Array.isArray(content)) continue
        const agent = entry.isSidechain ? "sub" : "main"
        for (const block of content) {
            if (block.type === "tool_use") {
                calls.set(block.id, {name: block.name.replace("mcp__daw__", ""), input: JSON.stringify(block.input), agent})
                const stat = stats.get(block.name) ?? {calls: 0, errors: 0}
                stat.calls++
                stats.set(block.name, stat)
            }
            if (block.type === "tool_result") {
                const call = calls.get(block.tool_use_id)
                const text = textOf(block.content)
                const soft = /"error"\s*:\s*\{|"applied"\s*:\s*false|rolled back|RangeError|TypeError|is not|not found|unknown/i.test(text.slice(0, 3000))
                if (block.is_error === true || (call?.name === "run_script" && soft)) {
                    const name = call?.name ?? "?"
                    const stat = stats.get(`mcp__daw__${name}`) ?? stats.get(name)
                    if (stat) stat.errors++
                    const message = (text.match(/"message"\s*:\s*"([^"]{0,220})/)?.[1] ?? text.slice(0, 220)).replace(/\s+/g, " ")
                    errors.push({name, agent: call?.agent ?? "?", message, input: (call?.input ?? "").slice(0, 160)})
                }
            }
        }
    }
}
console.log(`files ${files.length}`)
for (const [name, stat] of [...stats].sort((a, b) => b[1].calls - a[1].calls)) console.log(`${name.replace("mcp__daw__", "")}: ${stat.calls} calls, ${stat.errors} errors`)
const groups = new Map()
for (const error of errors) {
    const key = `${error.name} | ${error.message.replace(/[0-9.]+/g, "#").slice(0, 120)}`
    const group = groups.get(key) ?? {count: 0, sample: error}
    group.count++
    groups.set(key, group)
}
console.log("\n=== error groups")
for (const [key, group] of [...groups].sort((a, b) => b[1].count - a[1].count)) {
    console.log(`${group.count}x ${key}\n    e.g. [${group.sample.agent}] ${group.sample.message.slice(0, 220)}\n    input: ${group.sample.input}`)
}
