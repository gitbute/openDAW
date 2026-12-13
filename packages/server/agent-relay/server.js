import {createWriteStream, mkdirSync} from "node:fs"
import {createRelay} from "./relay.js"

const isDev = process.env.NODE_ENV !== "production"
mkdirSync("data", {recursive: true})
const journal = isDev ? createWriteStream("data/calls.jsonl", {flags: "a"}) : null
journal?.on("error", error => console.error("MCP journal unavailable", error))
const record = event => {
    if (journal?.writable) {journal.write(JSON.stringify({at: new Date().toISOString(), pid: process.pid, ...event}) + "\n")}
}
const relay = createRelay({
    trace: record,
    host: process.env.HOST ?? "127.0.0.1",
    port: Number(process.env.PORT ?? 8790),
    tokenFile: "data/tokens.json",
    origins: isDev
        ? ["https://localhost:8080", "https://localhost:8081", "https://localhost:8082", "https://localhost:8083",
            "https://localhost:8084", "https://localhost:8085", "https://localhost:8086", "https://localhost:8087",
            "https://localhost:8088", "https://localhost:8089"]
        : ["https://opendaw.studio", "https://dev.opendaw.studio"],
    // a dev server on the LAN carries audio clips and long renders
    ...(isDev ? {maxMessage: 64 * 1024 * 1024} : {}),
    log: message => isDev ? record({phase: message}) : console.log(message)
})
relay.listen().then(port => console.log(`agent relay on ${process.env.HOST ?? "127.0.0.1"}:${port} (${isDev ? "development" : "production"})`))
