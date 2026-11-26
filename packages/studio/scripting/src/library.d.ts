// noinspection JSUnusedGlobalSymbols
// The script worker's globals beyond the ES library (compile scripts with lib es2023 next to this file)

interface Console {
    log(...data: unknown[]): void
    info(...data: unknown[]): void
    warn(...data: unknown[]): void
    error(...data: unknown[]): void
    debug(...data: unknown[]): void
    table(data: unknown): void
}

declare const console: Console

type TimerHandler = string | Function

declare function setInterval(handler: TimerHandler, timeout?: number, ...arguments: any[]): number
declare function setTimeout(handler: TimerHandler, timeout?: number, ...arguments: any[]): number
declare function clearInterval(id?: number): void
declare function clearTimeout(id?: number): void
