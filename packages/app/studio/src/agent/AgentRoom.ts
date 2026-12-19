import {Arrays, isNull, Nullable, Option, Optional, Terminator} from "@opendaw/lib-std"
import {type AgentTool, AgentToolResult, type JsonObject} from "@/agent/AgentTool"
import type {Transaction} from "yjs"
import type {StudioService} from "@/service/StudioService"
import type {AwarenessUserState, RoomAwareness} from "@/service/RoomAwareness"
import type {ChatMessage} from "@/chat/ChatMessage"

// what the live room said and who edited since the agent's last tool call
export class AgentRoom {
    static readonly Instructions = "Shared room. Results may include collaborator messages and edits. Coordinate unit ownership when authorized. Respect other contributors' work."
    static readonly MaxMessages = 20

    readonly #service: Pick<StudioService, "roomAwareness" | "chatService">
    readonly #room: Terminator
    readonly #editors: Set<string>
    readonly chat: AgentTool

    #seen: number = 0

    constructor(service: Pick<StudioService, "roomAwareness" | "chatService">) {
        this.#service = service
        this.#room = new Terminator()
        this.#editors = new Set<string>()
        this.chat = {
            name: "chat",
            description: `${AgentRoom.Instructions} ` + "Send a short message (max 300 characters) to the live room chat, " +
                "read by the people and agents in the room.",
            inputSchema: {
                type: "object",
                properties: {text: {type: "string", minLength: 1, maxLength: 300}},
                required: ["text"],
                additionalProperties: false
            },
            execute: async (args: JsonObject) => {
                const text = args.text
                if (typeof text !== "string" || text.trim().length === 0 || text.length > 300) {
                    return AgentToolResult.failure("Send 1 to 300 characters")
                }
                return service.chatService.match({
                    none: () => AgentToolResult.failure("The studio is not in a live room."),
                    some: chatService => {
                        chatService.sendMessage(text, this.#agentName())
                        return AgentToolResult.text("sent")
                    }
                })
            }
        }
        service.roomAwareness.catchupAndSubscribe(owner => this.#watch(owner.getValue()))
    }

    digest(): Option<string> {
        const messages = this.#service.chatService.mapOr(chatService => chatService.messages(), Arrays.empty<ChatMessage>())
        const own = this.#agentName()
        const unread = messages.slice(this.#seen).filter(message => message.name !== own).slice(-AgentRoom.MaxMessages)
        this.#seen = messages.length
        const editors = Array.from(this.#editors)
        this.#editors.clear()
        if (unread.length === 0 && editors.length === 0) {return Option.None}
        return Option.wrap([
            "--- live room, since your last call ---",
            ...unread.map(({name, text}) => `[${name}] ${text}`),
            ...(editors.length > 0 ? [`changed the project: ${editors.join(", ")}`] : [])
        ].join("\n"))
    }

    #watch(room: Nullable<RoomAwareness>): void {
        this.#room.terminate()
        this.#editors.clear()
        this.#seen = 0
        if (isNull(room)) {return}
        const {awareness} = room
        const doc = awareness.doc
        const chat = doc.getArray("chat")
        const onTransaction = (transaction: Transaction) => {
            if (transaction.local || Array.from(transaction.changed.keys()).every(type => type === chat)) {return}
            const states = awareness.getStates()
            const before = transaction.beforeState
            const names = Array.from(transaction.afterState)
                .filter(([client, clock]) => client !== doc.clientID && clock !== (before.get(client) ?? 0))
                .map(([client]) => {
                    const user: Optional<AwarenessUserState> = states.get(client)?.user
                    return user?.name ?? "someone"
                })
            // a delete advances no clock, so its author is unknown
            if (names.length === 0) {names.push("someone")}
            names.forEach(name => this.#editors.add(name))
        }
        doc.on("afterTransaction", onTransaction)
        this.#room.own({terminate: () => doc.off("afterTransaction", onTransaction)})
    }

    #agentName(): string {
        const room = this.#service.roomAwareness.getValue()
        return isNull(room) ? "agent" : `${room.name.getValue()}-agent`
    }
}
