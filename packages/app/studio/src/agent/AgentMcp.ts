import {Exec, Option, Optional, Terminable} from "@opendaw/lib-std"
import type {AgentTool, AgentToolContent, ToolProgress} from "@/agent/AgentTool"
import {AgentSession} from "./AgentSession"
import type {StudioService} from "@/service/StudioService"
import {AgentToolboxes} from "@/agent/AgentToolboxes"
import {agentInstructions, manifestVersion} from "./AgentInstructions"
import {PluginScriptLoader} from "@opendaw/studio-scripting"
import {StudioScriptHost} from "@/script/StudioScriptHost"
import {CatalogToolbox} from "./catalog/CatalogToolbox"
import {AgentScriptStudio} from "./script/AgentScriptStudio"
import {AgentRoom} from "@/agent/AgentRoom"

export class AgentMcp {
    static failure(text: string): AgentMcp.Result {return {content: [{type: "inputText", text}], isError: true}}

    readonly #service: StudioService

    #session: Option<AgentSession> = Option.None
    #room: Option<AgentRoom> = Option.None

    constructor(service: StudioService) {this.#service = service}

    observeRoom(changed: Exec): Terminable {return this.#service.chatService.subscribe(changed)}

    reset(reason: string): void {this.#session.ifSome(session => session.reset(reason))}

    async agent(): Promise<AgentMcp.Agent> {
        CatalogToolbox.warmup()
        await PluginScriptLoader.install(StudioScriptHost.stockScripts())
        const chat = this.#chat()
        return {version: manifestVersion, instructions: agentInstructions, tools: this.#sessionOf().list(chat)}
    }

    async call(name: string, args: unknown, outer?: AbortSignal, progress?: ToolProgress): Promise<AgentMcp.Result> {
        const result = await this.#sessionOf().call(name, args, this.#chat(), outer, progress)
        if (outer?.aborted || this.#service.chatService.isEmpty()) {return {content: result.content, isError: !result.ok}}
        const content = this.#roomOf().digest()
            .mapOr(text => [...result.content, {type: "inputText" as const, text}], result.content)
        return {content, isError: !result.ok}
    }

    #chat(): Optional<AgentTool> {return this.#service.chatService.nonEmpty() ? this.#roomOf().chat : undefined}

    // created on first use: the service is still being constructed when it creates this
    #roomOf(): AgentRoom {
        if (this.#room.isEmpty()) {this.#room = Option.wrap(new AgentRoom(this.#service))}
        return this.#room.unwrap("room")
    }

    #sessionOf(): AgentSession {
        if (this.#session.isEmpty()) {
            const service = this.#service
            const sandbox = {host: StudioScriptHost.createHeadless(service), env: () => service, supportsImages: () => true}
            const toolbox = AgentToolboxes.create(
                () => service.optProject.unwrap("No project is open in the studio, ask the user to open one"),
                AgentScriptStudio.createRunner(service), sandbox, CatalogToolbox.create(service))
            this.#session = Option.wrap(new AgentSession(toolbox))
            const current = {project: service.optProject.unwrapOrNull()}
            service.projectProfileService.subscribe(() => {
                const project = service.optProject.unwrapOrNull()
                if (current.project === project) {return}
                current.project = project
                this.reset("The open project changed")
            })
        }
        return this.#session.unwrap("session")
    }
}

export namespace AgentMcp {
    export type Tool = {
        readonly name: string
        readonly description: string
        readonly inputSchema: Readonly<Record<string, unknown>>
    }
    export type Result = {readonly content: ReadonlyArray<AgentToolContent>, readonly isError: boolean}
    export type Agent = {readonly version: string, readonly instructions: string, readonly tools: ReadonlyArray<Tool>}
}
