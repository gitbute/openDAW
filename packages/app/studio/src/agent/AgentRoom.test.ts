import {describe, expect, it} from "vitest"
import {DefaultObservableValue, MutableObservableOption, Nullable} from "@opendaw/lib-std"
import {Doc} from "yjs"
import type {RoomAwareness} from "@/service/RoomAwareness"
import {ChatService} from "@/chat/ChatService"
import {AgentRoom} from "./AgentRoom"

describe("AgentRoom", () => {
    it("keeps agent and human identities distinct, consumes updates once and rejects invalid sends", async () => {
        const doc = new Doc()
        const chatService = new MutableObservableOption<ChatService>()
        const roomAwareness = new DefaultObservableValue<Nullable<RoomAwareness>>(null)
        const room = new AgentRoom({chatService, roomAwareness})
        expect((await room.chat.execute({text: "offline"})).ok).toBe(false)
        const chat = new ChatService(doc, "producer", "#fff")
        chatService.wrap(chat)
        expect((await room.chat.execute({text: "  "})).ok).toBe(false)
        expect((await room.chat.execute({text: "a".repeat(301)})).ok).toBe(false)
        expect((await room.chat.execute({text: "bass"})).ok).toBe(true)
        chat.sendMessage("drums")
        expect(chat.messages().map(message => message.name)).toEqual(["agent", "producer"])
        const digest = room.digest().unwrap("digest")
        expect(digest).toContain("[producer] drums")
        expect(digest).not.toContain("bass")
        expect(room.digest().isEmpty()).toBe(true)
        chat.terminate()
        doc.destroy()
    })
})
