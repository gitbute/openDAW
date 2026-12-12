# Agent v3 over MCP: our toolset through upstream's Connect Agent

**Status (2026-12-12):** steps 1 to 3 built (`agent/AgentMcp.ts`, `AgentConnection`, both relays, the `mcp`
instructions), steps 0, 4 and the acceptance test open. Decided: the hosted relay, run by our own dev server (not
upstream's live.opendaw.studio for now), so everyone on the LAN connects an agent to their own tab with one URL.

The self-hosted dev server (`SELF_HOSTED`, certs present) starts `packages/server/agent-relay` on 127.0.0.1:8791 next
to the room server and proxies `/agent/` to it (the origin is set to the relay's dev origin, `xfwd` keeps the client
addresses for the rate limit). The studio then uses `wss://<page host>/agent/studio`, and the Connect Agent dialog
shows `https://<page host>/agent/mcp` with the tab's own token. In development the relay allows 64 MB messages and
10 min per call (clips, long renders). An MCP client trusts the dev certificate with `NODE_EXTRA_CA_CERTS` pointing to
the mkcert root (`mkcert -CAROOT`/rootCA.pem, never the key). Tested over 10.0.0.185:8080 with a fake studio:
token, instructions, tool list, and a result with text, image and audio blocks.

Built differently from the plan below:
- No task dialog: upstream's `begin_task`/`end_task` are not sent and our calls open no modal, as in the panel. The
  user keeps working while the agent works, `run_script` refuses an apply when the project changed meanwhile, every
  applied script is its own undo step, and the agent is stopped in its client.
- `AgentToolboxes.create` takes a project getter, so `AgentMcp` builds the toolboxes once and they always use the
  open project; without one a call answers "No project is open in the studio".
- To test, register the relay from this checkout, not the published package (it still has text-only results):
  `claude mcp add opendaw-local -- node <checkout>/scripts/mcp/relay.mjs`.

## Why

Our agent runs only inside the studio panel today:

- Codex needs a local `codex app-server` on the user's machine (`ws://127.0.0.1:4500`).
- Claude runs only inside the studio dev server (`claudeAgentPlugin` in `vite.config.ts`).

Neither works on the production site. Upstream (andremichelle/openDAW, `next-release`) already solved the transport with
MCP: "Connect an AI Agent" (#553, merged 2026-11-17, already on our branch, unchanged upstream since). Any MCP client
(Claude Code, Codex CLI, Cursor) attaches to the open studio. But upstream only exposes five scripting tools with
text results, as an editing helper.

The idea: keep upstream's transport as it is, but send **our** toolset over it instead of theirs. The tools, their
files and the panel stay as they are. MCP becomes a second door to the same tools.

This also gives multiplayer for free: every Live Room participant connects their own agent to their own tab with their
own token. Its edits go through that tab into the room like any user edit.

## How upstream works today (unchanged by this plan)

```
MCP client (Claude Code, Codex CLI, ...)
   │  MCP: stdio (local relay) or Streamable HTTP + Bearer token (hosted relay)
   ▼
relay ── scripts/mcp/relay.mjs (npx @opendaw/mcp-relay, ws://127.0.0.1:8790)
      └─ packages/server/agent-relay/relay.js (live.opendaw.studio/agent/, behind yjs-server)
   │  WebSocket: {id, kind: "tool", name, arguments}  →  {type: "tool-result", id, text, isError}
   ▼
studio tab ── packages/app/studio/src/script/AgentConnection.ts
   ├─ on connect sends {type: "agent", instructions, tools}  (AgentTexts.ts)
   ├─ #callTool(name, args): get_api, run_script, get_context, begin_task, end_task
   └─ AgentTask: a modal dialog (title, time, calls, Cancel) and one EditingCheckpoint = one undo step
```

- Tokens (hosted relay): one studio per token, 30 days, SHA-256 hashed, rate limited. The local relay accepts one studio.
- Hosted relay limits: 1 MB per agent request, 4 MB per studio WebSocket message, 60 s per call, 8 pending calls per
  token. The local relay has no call timeout.
- Results are text only, the wire has no field for images or audio.

## What changes

### 1. Studio: deliver our tools instead of upstream's

`AgentConnection` stays upstream's file. It gets a few lines that delegate to a new file of ours,
`packages/app/studio/src/agent/AgentMcp.ts` (namespace `AgentMcp`), so upstream merges stay painless.

- **On connect** send our tools instead of `AgentTexts.Tools`: every tool of `AgentToolboxes.create(service, project)`
  as `{name, description, inputSchema}`, and our instructions (`AgentToolboxes.developerInstructions`) instead of
  `AgentTexts.Instructions`. Tool names stay as they are (`listen`, `hear`, `inspect_project`, ...), no namespace prefix.
- **`#callTool`**: unknown to upstream's switch, the call goes to `AgentMcp.call(name, args)`. That finds the tool in
  our toolboxes and runs it through an `AgentToolQueue`, exactly as the Codex and Claude sessions do: one call after
  another, `concurrent` tools at once.
- **Upstream's tools** are not sent. Their code stays, so nothing in upstream's files has to be deleted.
- **No task wrapper**: upstream's task dialog is modal and blocks the studio while the agent works. Our calls skip it;
  every tool action is its own undo step, as in the panel.
- **The project**: our toolboxes need the open `Project`. `AgentMcp` builds them for the project in
  `service.optProject` (as upstream's `AgentConnection` reads it), again when another project opens, and answers
  "no project open" while there is none.
- **Instructions**: `agentInstructions(backend)` has a Codex and a Claude variant that differ only in the SUBAGENTS
  section (Codex `wait_agent`/`followup_task`, Claude `Agent`/`SendMessage`). Over MCP the client is unknown: we add
  a third variant without client-specific subagent tool names ("if you can start subagents, give each one part and
  the units it owns").

### 2. Wire: content instead of text

Today a result is `{text, isError}`. It becomes `{content, isError}`, with `content` being what our tools already return
(`AgentToolContent`: `inputText`, `inputImage` with a data URL, `inputAudio` with a data URL).

Both relays map it to MCP content blocks, a few lines each:

| our content | MCP block |
|---|---|
| `{type: "inputText", text}` | `{type: "text", text}` |
| `{type: "inputImage", imageUrl: "data:image/png;base64,…"}` | `{type: "image", data, mimeType: "image/png"}` |
| `{type: "inputAudio", audioUrl: "data:audio/wav;base64,…"}` | `{type: "audio", data, mimeType: "audio/wav"}` |

The relays keep accepting `{text}` from an older studio, so a studio and a relay of different versions still work.

### 3. Relay: the local one

We use the local relay (`scripts/mcp/relay.mjs`, `npx -y @opendaw/mcp-relay`). It has no call timeout and the `ws`
default message cap (100 MB), so clips (about 6 MB for 90 s) and long renders pass. The hosted relay
(`live.opendaw.studio/agent/`) runs on upstream's server with a 4 MB message cap and 60 s per call; we do not use it,
and it would carry our clips over upstream's bandwidth. It only gets the content mapping of step 2 so the wire stays
the same for both.

### 4. Tool texts that fit any client

- The Codex code-cell wording ("call `audio(line)` / `image(line)` on the `data:` lines", `AudioClip.CodeCell`,
  `CodeCellImages.ts`, the images paragraph in `AgentInstructions.ts`) only applies to Codex's code cells. Over MCP
  the image and audio arrive as content blocks. `AgentMcp` sends the descriptions without that wording.
- `hear` and listen's `hear` option: the panel hides them from models without audio input (`requires`,
  `requiresFor`). Over MCP the relay does not know the model, so `AgentMcp` sends the full schema and the
  description says: "Only if you can hear audio input (for example GPT-6.3 Astra); otherwise use listen's
  measurements." A model that calls it anyway wastes one render, nothing breaks.

## What stays as it is

- All tool files under `packages/app/studio/src/agent/`.
- The panel (`CodexAgentPanel`, `CodexAgentController`) with both backends, conversation history, steering, images
  and audio attachments.
- Upstream's relays, tokens, Connect Agent dialog, task dialog and manual page, except for the content mapping (step 2).

## What we give up over MCP (accepted)

- **The audio budget**: it lives in `CodexSession` per conversation. Over MCP there is none. A conversation that goes
  past about 23 minutes of audio gets a "combined audio input is too large" error from the API and the user starts a
  new one.
- **The panel's view of the conversation**: with an outside agent the conversation lives in that client. The studio
  shows nothing while it works.
- **Parallel subagents stay parallel.** Their thinking, research and the `concurrent` tools (`inspect_project`,
  `inspect_notes`, the catalogue) run at once. Only the tools that change or render the one project in the tab
  (`run_script`, `listen`, `hear`, `probe`) take turns, a few seconds each, as they already do in the panel: a
  render reads the whole project, and another agent's script in the middle of it makes it hear a half-changed mix
  (seen in the v3 runs: one subagent's temporary solo and mute polluted the others' renders, `plans/agent-v3.md`);
  renders in one tab share the CPU anyway, and scripts share one runner.
- **Codex as an MCP client** also gets Codex's own agent tools; Claude Code gets `Agent`, `SendMessage` and its task
  list. Both come from the client, not from us.

## Steps

0. **Probe (decides `hear` over MCP).** A local MCP server with one tool that returns an `audio` block (a 2 s
   220 Hz sine as WAV) and one that returns an `image` block. Ask Codex CLI on GPT-6.3 Astra and Claude Code to
   describe them. Expected: Claude Code sees the image. Unknown: whether Codex passes the audio to the model. If it
   does not, `hear` is not sent over MCP and only the panel hears.
1. Wire and relays: `{content, isError}` in both relays with the mapping above, `{text}` still accepted. Relay tests.
2. `AgentMcp.ts`: tool list, instructions without client-specific parts, `call` through `AgentToolQueue`, the project
   per open project. `AgentConnection` delegates to it (a few lines). Tests with a fake socket: the tool list holds
   our tools and none of upstream's, a `listen` call returns text and an image block, an unknown tool fails.
3. Tool texts: descriptions without the code-cell wording for MCP, the `hear` description line.
4. Manual page `connect-ai-agent.md`: what the agent can do now (produce, listen, hear on models that can).

## Acceptance test

1. Studio open, Connect Agent with the local relay, `claude mcp add opendaw-local -- npx -y @opendaw/mcp-relay`
   (or the copied command). Claude Code lists our tools (`inspect_project`, `listen`, `probe`, ...) and none of
   upstream's (`get_api`, `run_script` of the scripting API, `begin_task`, `end_task`).
2. Claude Code: "inspect the project and show me the spectrum of the bass". It calls `inspect_project` and `listen`,
   gets the image and describes it. No dialog opens, the studio stays usable.
3. Codex CLI on GPT-6.3 Astra with the same server: `hear` on 8 bars returns audio and Astra describes it (only if
   step 0 says Codex passes MCP audio through).
4. Live Room with two members, each with their own agent: both agents edit, both tabs show both edits.
5. The panel works as before with Codex and Claude.

## Open questions

1. Step 0: does Codex as an MCP client pass `audio` content to the model?
2. Later, if this goes upstream: step 1 (content on the wire) is a small PR of its own, and the toolset switch needs
   André's agreement (upstream's agent is deliberately an editing helper that does not compose).
