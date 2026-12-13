import {spawnSync} from "node:child_process"
import {existsSync} from "node:fs"
import path from "node:path"
import {environmentWithLlvm} from "./llvm.mjs"

const gitShell = path.join(process.env.ProgramFiles ?? "C:/Program Files", "Git", "bin", "sh.exe")
const shell = process.platform === "win32" && existsSync(gitShell) ? gitShell : "sh"
const result = spawnSync(shell, ["./build-wasm.sh"], {env: environmentWithLlvm(), stdio: "inherit"})
if (result.error) throw result.error
process.exitCode = result.status ?? 1
