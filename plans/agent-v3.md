# Agent v3

Branch `agent/v3` = `agent/v2` + upstream `main` (merge `ac5f874f6`, fixes `c4e6ce3bc`). Work branches
`agent/v3-<stream>` merge into `agent/v3` locally. Nothing is pushed.

## Goal

1. The agent can use everything upstream main brought: the device browser's catalogue (stock devices, presets,
   soundfonts, WebCLAP plugins, community scripts), WebCLAP parameters, key/chord tracks and keyAt/chordAt in
   script devices, grooves, NoteFilter, ScaleMatrix, the extended Arpeggio, Korpus.
2. Claude (Claude Agent SDK) as a second backend next to Codex, switchable in the same Agent panel.

Scope is deliberately small. Refactors wait until both work.

## Stream C: catalogue + scripting (`agent/v3-catalog`)

- `browse` searches upstream's catalogue (`ui/browse/DeviceCatalog.ts`: `entriesFor`, presets with tags,
  `SpotlightCreate.wclaps()`, `CommunityAPI.get().scripts()`, `DeviceCatalog.loadSoundfonts()`) plus samples.
  It filters by kind, source, tags and text, and returns stable ids: `stock:<Key>`, `preset:<uuid>`,
  `soundfont:<uuid>`, `sample:<uuid>`, `wclap:<clapId>`, `community:<slug>`.
- `openDAW.add(id, target)` in scripts goes through a host call, the same pattern as `fetchPreset`/`applyPreset`.
  The host resolves the id: a WebCLAP bundle is stored and returned as `opfs:` url + clapId, a community device
  script's source is fetched, a preset is fetched. The script then creates the box in its project copy.
  Targets: new instrument unit, insert into a unit's audio or MIDI chain.
- WebCLAP devices in the scripting API: find them, list/read/set parameters by label, automate with `addValueTrack`.
  Parameters exist only once the engine has loaded the plugin, so after a commit `run_script` waits (bounded)
  for new WebCLAPs to be ready and returns their parameter cards.
- `device_reference` accepts ids, returning a WebCLAP card (catalogue description, features and, once loaded,
  parameters) or a community script card. It indexes the new manual pages and the new script-device docs
  (`ui/devices/script-entry-points.ts`, `script-views-prompt.txt`, the starter prompts: keyAt/chordAt,
  @sidechain, @latency).
- Korpus in the scripting API, if cheap.

## Stream B: Claude backend (`agent/v3-claude`)

- A Vite plugin in the studio dev server hosts `@anthropic-ai/claude-agent-sdk`: a WebSocket on `/claude-agent`,
  one `query()` per thread in streaming-input mode, our tools as an in-process MCP server whose handlers relay
  each call to the tab. Built-in tools are off except web search/fetch and subagents. Auth comes from the
  machine's Claude Code login, with `ANTHROPIC_API_KEY` as fallback.
- In the browser, a `ClaudeSession` implements the existing session interface the controller uses
  (`codex/CodexAgentController.ts` `CodexAgentSession`). It maps Claude messages to the existing events and
  converts tool content at the boundary.
- The panel gets a Codex/Claude switch. Each backend keeps its own thread per project. On a switch, the first
  message to the other backend carries a short transcript digest.

## Me

This file, the prompt updates (new capabilities; per-backend image hint and subagent wording), integration
and a live smoke test.

## Status

- Stream C merged (`19a9d2709`): catalogue-wide `browse`, `openDAW.add`, WebCLAP devices + parameters in scripts,
  Korpus, `device_reference` for `wclap:`/`community:`/`manual:` ids, script-device docs (keyAt/chordAt, @sidechain).
- Stream B merged: `@opendaw/studio-claude` (Vite plugin on `/claude-agent`, `ClaudeSession`), backend chip in the
  panel, per-backend threads, handoff digest, cost line. Smoke with a fake tab passed (Haiku, inspect_project).
- Prompt: catalogue, openDAW.add, WebCLAP params, manual topics, key/chord tracks; per-backend image and subagent
  wording (`agentInstructions(backend)`).
- Not yet done: a live run in the real panel (Codex regression + Claude full turn).

## Running Claude

Build the package once before the dev server (vite.config loads its build): `npm run build` in
`packages/studio/claude` (or the turbo lib build), then `npm run dev` in `packages/app/studio` and pick Claude
on the panel's backend chip. Uses the machine's Claude Code login, else `ANTHROPIC_API_KEY`.

## Open issues (Claude backend)

- WebFetch is never offered by the installed Claude Code; research can search but not open pages.
- The user's Claude Code plugins/skills still load into agent sessions despite `settingSources: []` (hooks could
  run); find the SDK option to exclude them.
- Switching backend disconnects the previous session (threads are kept).
- Same-machine, same-origin connections only.
- Resume depends on Claude's history files under `~/.claude/projects/…opendaw-claude-agent`.
- WebCLAP parameter cards before placement need the engine in the sandbox (skipped).

## Deferred

`agent-core` package extraction and renames, transcript storage v2, mastering/matchering for the agent,
listen sections/AudioBounce, CPU load percentiles, read-only tool timeout, Windows build cleanup
(matchering `sh ./build-wasm.sh`; the nightly rejects `-Cpanic=immediate-abort`).

## Known after the merge

- Upstream removed `CodeEditorExample`, the editor example lists, `PresetBrowser` and `BrowseScope.Presets`.
  The agent keeps its own examples in `agent/catalog/examples/` (`catalog/ScriptExamples.ts`).
- `core-wasm` `tsc --noEmit` errors only in upstream files (tests, `BufferUnderrunDetector`, `BrowserAudioInput`).
- app/studio: upstream's `WclapZoomMemory.test.ts` fails under Node 26 jsdom (localStorage).
