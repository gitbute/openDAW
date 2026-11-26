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

## Live run 2026-11-26: full-on psytrance (Claude, Opus 5.5 high)

Merged state: catalogue palette, WebCLAP readability (value text, paths, ready(), presets, WebCLAP in probe/listen),
all-or-nothing run_script, listen detail/dynamics, pitch confidence, per-turn cost. Prompts:
1. "make 32 bars of full-on psytrance at release quality, in the spirit of late-2000s full-on (Vibe Tribe, Sesto
   Sento, Eskimo): punchy club kick, a rolling bass with real movement, driving and energetic. arrange it as a
   16-bar buildup that lands in a 16-bar drop." (~25 min)
2. Follow-up: audition WebCLAP synths (+ presets) against its own sounds for hook, acid and a new drop pad.
3. Feedback (below). 4. "finish as a complete, polished, release-ready track" (running at time of writing).

Observed:
- 145 BPM, F# Phrygian, chords F#m G A Em. Research subagents first, then three background sound-design subagents
  (hook, acid, FX); the main agent wakes up when each background subagent reports (works, turns end meanwhile).
- Run 1 used no WebCLAP unprompted (kick, bass, hook, riser, zaps, atmos all Apparat; drums 909 samples in
  Playfield). With the follow-up it chose OpenRB 303 + OpenRB Distortion (acid), Surge XT (drop pad), ZL Limiter
  (master); the Apparat hook won its audition. Kick and bass stay Apparat (no psy bass synth in the catalogue).
- Rolling bass: KBBB, velocity steps 50/70/100, octave jumps, follows chords, cutoff/env automated across the drop.
- Master about -9 LUFS integrated (-8.6 in the drop), true peak about -0.8 dBTP.
- Session cost about $20.5 after the feedback turn (estimate; Max plan).

### Agent feedback (verbatim essentials)

Worked well:
- listen with stems + dynamics was the most valuable tool: caught the kick-keyed duck on the bass doing -9 dB average,
  89% of the time (why the bass read dark and quiet); per-bar Maximizer GR showed harder threshold = flatter drop, not louder.
- listen 'sound' with loudness-matched variations + spectrum view: fast, decisive for kick and bass.
- Spectrogram + loudness views over 32 bars exposed the build louder than the drop in one image.
- run_script type-check, one undo step per apply, dry runs; change summary confirms scale.
- Apparat + Dsp library: production-quality kick and bass in minutes (Dsp.Voices, Ladder, Shaper as documented).
- Subagents research -> briefs -> three builders worked; reports with measurements and "things to check" were useful.
- inspect_notes across units showed kick/bass/hat interlock clearly.
- WebCLAP add -> ready -> setText worked first time (ZL Limiter "-1.3", "4x"); reading .text back is good design.

Friction:
- `// @label` silently renames the unit: findInstrumentUnit("Kick") returned null right after creating it.
  Don't rename a unit that already has an explicit label, or report it.
- Reading `device.code` returns the whole linked Dsp library (25k chars, truncated) before the user code.
  Want a `device.userCode` getter or strip by default.
- Maximizer: ceiling fixed at 0 dBFS sample peak, not oversampled -> pulled the master 2.4 dB down for true-peak
  safety, losing the loudness it wanted. ZL Limiter (WebCLAP) solved it.
- Per-bar LUFS misled build vs drop (K-weighting ignores sub): want numeric per-bar RMS or low-end-inclusive energy next to LUFS.
- Pitch warnings repeat a long paragraph per stem: say it once per response / short flag.
- Kick tuning never trustworthy (read G#1/A1 at confidence 0.12 for a sweep ending on F#): want "frequency of the
  tail after N ms" for pitched percussion.
- listen summary still large: want a fields filter (only loudness, dynamics, masking).
- Effect typing: unit.audioEffects union forced `as any` for Revamp/Compressor fields and addMarker props; want
  typed `findAudioEffect(unit, "Compressor")`.
- Concurrent subagents left transient solo/mute states that polluted other agents' renders; applies can fail when
  another agent changed the project (handled by re-running).
- WebCLAP: device_reference for Surge XT is mostly noise (hundreds of "FX A1 -#3032550496" placeholder slots,
  truncated) -> parameter search by name/module, hide unnamed slots, expose enum values. No readable presets for
  OB-Xf, Odin2, Helm, Pro54. Many Surge presets play 1-2 octaves low or 12-20 dB quiet -> preset metadata
  (category, octave/level hints) or normalized preview levels. Important controls not exposed as parameters
  (Odin2 filter type and mono mode, Surge accent routing). No CPU figure for plugins (scriptLoad covers scripts only).
- Research: nothing specific on Vibe Tribe / Sesto Sento / Eskimo; Reddit and Gearspace blocked for the fetchers.

Missing information:
- A reference: compare against a real late-2000s full-on master (per-band balance, kick-to-bass ratio, crest, width).
- Which element limits loudness (inferred from stem peaks and crest; the tool could say it).
- **Kick tail vs bass onset: no per-beat overlap reading; had to reason from envelope math.** The core psytrance
  kick/bass relationship can't be measured directly yet (user flagged this as a priority).

Top 5 wishes (ranked by the agent):
1. A/B inside the project mix: listen variations that swap one unit's instrument, preset or parameters in the real
   arrangement render, loudness-matched, with stems (replaces build test unit, copy notes, mute, render, delete).
2. Reference-track comparison: load a reference WAV or a genre target; per-band difference, crest and LUFS gap,
   kick/bass ratio, width per octave vs the mix.
3. Stock mastering loudness chain + diagnosis: oversampled soft clipper with ceiling, true-peak limiter with
   ceiling parameter, and a listen readout of what drives the limiter ("68% of GR triggered by PsyKick transients").
4. WebCLAP discoverability: parameter search, named enums, hidden placeholders, preset categories with
   level/octave metadata, plugin CPU in the load report, per-plugin note on important controls not exposed.
5. Kick/bass tools for psytrance: tail-pitch readout for swept kicks, per-beat kick-tail vs bass-onset overlap,
   low-band phase/sum check; plus psy-specific samples (full-on kicks, zaps, sweeps, noise risers).
Honourable mentions: @label must not rename units, userCode getter, terser pitch warnings, listen fields filter,
typed effect lookup, per-bar RMS next to LUFS.

## Deferred

`agent-core` package extraction and renames, transcript storage v2, mastering/matchering for the agent,
listen sections/AudioBounce, CPU load percentiles, read-only tool timeout, Windows build cleanup
(matchering `sh ./build-wasm.sh`; the nightly rejects `-Cpanic=immediate-abort`).

## Known after the merge

- Upstream removed `CodeEditorExample`, the editor example lists, `PresetBrowser` and `BrowseScope.Presets`.
  The agent keeps its own examples in `agent/catalog/examples/` (`catalog/ScriptExamples.ts`).
- `core-wasm` `tsc --noEmit` errors only in upstream files (tests, `BufferUnderrunDetector`, `BrowserAudioInput`).
- app/studio: upstream's `WclapZoomMemory.test.ts` fails under Node 26 jsdom (localStorage).
