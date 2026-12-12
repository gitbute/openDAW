import {describe, expect, it} from "vitest"
import {CodexConversationSnapshot} from "@/codex/CodexConversationSnapshot"
import type {CodexConversationEntry} from "@/codex/CodexAgentController"

describe("CodexConversationSnapshot backends", () => {
    const entries: ReadonlyArray<CodexConversationEntry> = [{type: "user", id: "user-1", text: "Hi"}]
    it("reads a v1 thread id as the Codex thread", () => {
        const decoded = CodexConversationSnapshot.decode(JSON.stringify({version: 1, threadId: "codex-1", entries})).unwrap()
        expect(CodexConversationSnapshot.threadsOf(decoded)).toEqual({codex: "codex-1"})
        expect(CodexConversationSnapshot.lastBackendOf(decoded)).toBe("codex")
    })
    it("stores a thread per backend and the last backend, keeping threadId for older readers", () => {
        const snapshot = CodexConversationSnapshot.create("codex-1", entries, false, {codex: "codex-1", claude: "claude-1"}, "claude")
        const json = JSON.parse(CodexConversationSnapshot.encode(snapshot))
        expect(json).toMatchObject({version: 1, threadId: "codex-1", threads: {claude: "claude-1"}, lastBackend: "claude"})
        const decoded = CodexConversationSnapshot.decode(JSON.stringify(json)).unwrap()
        expect(CodexConversationSnapshot.threadsOf(decoded)).toEqual({codex: "codex-1", claude: "claude-1"})
        expect(CodexConversationSnapshot.lastBackendOf(decoded)).toBe("claude")
    })
    it("keeps a Claude-only conversation", () => {
        const snapshot = CodexConversationSnapshot.create(null, entries, false, {claude: "claude-1"}, "claude")
        const decoded = CodexConversationSnapshot.decode(CodexConversationSnapshot.encode(snapshot)).unwrap()
        expect(decoded.threadId).toBeNull()
        expect(CodexConversationSnapshot.threadsOf(decoded)).toEqual({claude: "claude-1"})
    })
})

describe("CodexConversationSnapshot", () => {
    it("settles running entries, drops image data and round-trips through JSON", () => {
        const entries: ReadonlyArray<CodexConversationEntry> = [
            {type: "user", id: "user-1", text: "Hi"},
            {type: "assistant", itemId: "a", turnId: "t", text: "Streaming", complete: false},
            {type: "activity", itemId: "x", turnId: "t", kind: "dynamicToolCall", label: "Listening", status: "running",
                item: {type: "dynamicToolCall", id: "x", contentItems: [{type: "inputImage", imageUrl: "data:image/png;base64,AAAA"}],
                    arguments: {code: "y".repeat(10000)}}}
        ]
        const snapshot = CodexConversationSnapshot.create("thread-1", entries)
        const decoded = CodexConversationSnapshot.decode(CodexConversationSnapshot.encode(snapshot)).unwrap()
        expect(decoded).toEqual(snapshot)
        expect(decoded.threadId).toBe("thread-1")
        const [, assistant, activity] = decoded.entries
        expect(assistant).toMatchObject({complete: true})
        expect(activity).toMatchObject({status: "failed", error: "Interrupted",
            item: {contentItems: [{type: "inputText", text: "[image]"}]}})
        expect(JSON.stringify(activity).length).toBeLessThan(CodexConversationSnapshot.MaxText + 500)
    })

    it("keeps heard audio out of the snapshot", () => {
        const audioUrl = `data:audio/wav;base64,${"A".repeat(4000)}`
        const snapshot = CodexConversationSnapshot.create("thread-1", [
            {type: "activity", itemId: "h", turnId: "t", kind: "dynamicToolCall", label: "Hearing", status: "completed",
                item: {type: "dynamicToolCall", id: "h", contentItems: [{type: "inputText", text: "{}"}, {type: "inputAudio", audioUrl}]}}
        ])
        const [activity] = snapshot.entries
        expect(activity).toMatchObject({item: {contentItems: [{type: "inputText", text: "{}"}, {type: "inputText", text: "[audio]"}]}})
        expect(JSON.stringify(snapshot)).not.toContain("data:audio")
    })

    it("caps the number of entries with a trimmed notice", () => {
        const entries: Array<CodexConversationEntry> = Array.from({length: CodexConversationSnapshot.MaxEntries + 10},
            (_, index) => ({type: "user", id: `user-${index}`, text: `${index}`}))
        const {entries: kept} = CodexConversationSnapshot.create(null, entries)
        expect(kept).toHaveLength(CodexConversationSnapshot.MaxEntries)
        expect(kept[0]).toEqual({type: "notice", id: "notice-trimmed", text: CodexConversationSnapshot.TrimmedNotice})
        expect(kept.at(-1)).toMatchObject({id: `user-${CodexConversationSnapshot.MaxEntries + 9}`})
    })

    it("keeps pasted user images and rejects malformed image lists", () => {
        const image = `data:image/png;base64,${"A".repeat(400)}`
        const snapshot = CodexConversationSnapshot.create(null, [{type: "user", id: "user-1", text: "", images: [image]}])
        expect(CodexConversationSnapshot.decode(CodexConversationSnapshot.encode(snapshot)).unwrap().entries)
            .toEqual([{type: "user", id: "user-1", text: "", images: [image]}])
        const decoded = CodexConversationSnapshot.decode(JSON.stringify({version: 1,
            entries: [{type: "user", id: "u", text: "", images: [5]}]})).unwrap()
        expect(decoded.entries).toEqual([])
    })

    it("keeps the labels of attached audio files and rejects malformed ones", () => {
        const entry: CodexConversationEntry = {type: "user", id: "user-1", text: "like this", audio: ["song.mp3 · 1:35"]}
        const snapshot = CodexConversationSnapshot.create(null, [entry])
        expect(CodexConversationSnapshot.decode(CodexConversationSnapshot.encode(snapshot)).unwrap().entries).toEqual([entry])
        const decoded = CodexConversationSnapshot.decode(JSON.stringify({version: 1,
            entries: [{type: "user", id: "u", text: "", audio: [1]}]})).unwrap()
        expect(decoded.entries).toEqual([])
    })

    it("rejects foreign data and skips malformed entries", () => {
        expect(CodexConversationSnapshot.decode("nope").isEmpty()).toBe(true)
        expect(CodexConversationSnapshot.decode(JSON.stringify({version: 99, entries: []})).isEmpty()).toBe(true)
        const decoded = CodexConversationSnapshot.decode(JSON.stringify({version: 1, threadId: 5,
            entries: [{type: "user", id: "u", text: "ok"}, {type: "user", text: "no id"}, {type: "bogus"}]})).unwrap()
        expect(decoded).toEqual({threadId: null, entries: [{type: "user", id: "u", text: "ok"}], forkPending: false})
    })
})
