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
- Later merges into agent/v3 (all local, nothing pushed):
  - `agent/v3-catalog2`: whole catalogue (stock, 47 cloud + 5 community WebCLAPs, 22 community scripts) in the
    prompt palette, async loading before the first turn; balanced sound-source order; browse any-word query;
    Claude probe retry on cold start; "Working…" status.
  - `agent/v3-wclap`: WebCLAP value text, kinds/steps, ids and paths, `device.ready()` in one script,
    `loadPreset`, WebCLAP in probe and listen 'sound', OpenRB facts (via a main-thread plugin inspector).
  - `agent/v3-tools`: all-or-nothing run_script with rollback, listen `detail`, dynamics/GR metering
    (Compressor, Maximizer), pitch confidence, scale-mask docs, per-turn cost.
  - `agent/v3-feedback`: relate + overlay (generic), pitch.tail, loudnessDiagnosis, swap A/B in the mix,
    reference compare, fields, DSP Soft Clipper, WebCLAP card search, findAudioEffect, userCode, notices.
  - `agent/v3-round2`: typed compact openDAW.add, setText range errors, stepped value lists, script sidechains,
    swap on the unit's own loudness, unknown-path warnings, WebCLAP in inspect_project, api_reference members.
  - `514efeee9`: fix for round 2's type-checker regression (see lofi run).
- Live runs in the real panel with Claude: psytrance (32 bars + full track), melodic techno (8 bars, WebCLAPs),
  hardstyle drop, lofi (see the run sections below). Codex was not re-tested live after the merge.

## Where we stopped (2026-11-26, end of day)

- agent/v3 head after this file's last commit; all work branches merged; worktrees under `.claude/worktrees/`
  can be deleted. Next work: "Next round (3)" below.
- Dev server: start it in its own window so it survives agent sessions:
  `Start-Process pwsh -ArgumentList '-NoExit','-Command','npm run dev' -WorkingDirectory packages/app/studio`.
  After merging library changes, rebuild libs first:
  `npx turbo build --filter='!@opendaw/app-studio' --filter='!@opendaw/lab' --filter='!@opendaw/manual' --filter='!@opendaw/studio-matchering'`
  (revert churn in `packages/studio/sdk/src/version.ts` and `crates/studio-boxes/src/registry.rs`).
- Certificates: the mkcert root CA is installed in the Windows trust store and `certs/localhost*.pem` were
  regenerated (old ones as `*.pem.old`). WebCLAP pages need the trusted certificate (service worker).
- Browser storage: projects live in OPFS per origin (`https://localhost:8080`); the v2 projects were already gone
  (storage empty before 2026-11-26), not recoverable. Agent tracks could be rebuilt by replaying run_script calls
  from `~/.codex/sessions` (Codex) or the Claude JSONL traces.
- Trace tools: `node scripts/agent/trace-errors.mjs <ISO start>` (errors grouped) and
  `node scripts/agent/trace-profile.mjs <ISO start> [ISO end]` (time, result size, timeline per call).
- Test flow used: new project, Agent tab, Claude, one style prompt, follow-ups, then the feedback prompt
  ("…give us honest, concrete feedback as the agent who actually used it… rank your top 5 wishes. don't change
  the project for this answer."), then both trace scripts.

## Running Claude

Build the package once before the dev server (vite.config loads its build): `npm run build` in
`packages/studio/claude` (or the turbo lib build), then `npm run dev` in `packages/app/studio` and pick Claude
on the panel's backend chip. Uses the machine's Claude Code login, else `ANTHROPIC_API_KEY`.

## Open issues (Claude backend)

- WebFetch: was not offered on the first runs; worked in later runs (206 calls in the hardstyle session).
  Reddit, web.archive.org and some forums are blocked for the fetchers.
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

## Live run 2026-11-26 (2): 8-bar festival hardstyle drop (Claude, Opus 5.5 high)

Merged state adds agent/v3-feedback (relate + overlay, pitch.tail, loudnessDiagnosis, swap A/B in the mix,
reference compare, fields, DSP Soft Clipper, WebCLAP card search, findAudioEffect, userCode, @label/solo notices).
Prompt: "Create an exceptionally polished 8-bar festival hardstyle drop, inspired by the commercial rave energy of
Harris & Ford." + use Surge XT from factory presets, kick tail pitch in key, no low-end smear (gaps and phase per
beat), compare two lead candidates inside the mix, master loud and clean with true-peak safety, say what limits
loudness. Session about $8.7, ~17 min. Trace usage (approximate, includes tail of the psy session): ready() 56,
setText 35, loadPreset 26, relate 13, swap 11, overlay 5, fields 24, Soft Clipper 13, findAudioEffect 8,
userCode 4, device_reference search 0, tool errors 34. WebFetch worked this time (206 calls).

### Agent feedback

Worked well: Surge XT add/ready/loadPreset/setText in one script; text values ("130 ms", "Concave", "LP 24 dB");
octave hints in 'sound' (Anthemish 1/2, Sub 1 play an octave low); relate + overlay = best tool of the session
(per-beat gap, overlap count, shared dB; overlay shows kick, gap, bass swell at a glance); pitch.tail (F#1 +6 cents,
sweep ignored); loudnessDiagnosis answered "what limits loudness"; true-peak warning caught a miss; fields; script load.

Clumsy / failed:
- openDAW.add of a WebCLAP dumps every parameter into the run_script result: 5 Surge instances -> 66k chars,
  truncated, couldn't see whether it applied. Want a compact summary by default.
- setText silently wraps out-of-range values ("26 dB" drive -> -24 dB, layer near-silent at -64 LUFS). Clamp and
  report, or throw.
- param.text is null until await ready(), no error.
- Surge card truncated ("375 more" params, "581 more" presets); stepped options (Waveshaper Type, Filter Type) list only "Off".
- Presets carry hidden settings (Scream Lead: 1.1 kHz LP + two delays). Want a one-line preset summary on load
  (active FX, filter types/cutoffs, octave, unison).
- Unknown parameter paths silently ignored in listen ("A Play Mode" vs "A Common/A Play Mode").
- Automating WebCLAP params needs setText -> read .value -> write normalized. Want automation by text/native value.
- swap loudness-matches the whole mix, not the swapped unit (lead stems -6.6 / -18.2 / -23.5 LUFS -> meaningless);
  swap returned no timbre descriptors although requested.
- No API to set a Werkstatt/Apparat @sidechain source (SidechainBox created, nothing can point it at a track) ->
  fell back to grid-locked volume shaping (fails for rolls).
- run_script typechecker misses std lib pieces (RegExp.test, Object.getPrototypeOf).
- StereoTool stereo control not level-compensated (0.8 -> leads bus -14 dB), card doesn't warn.
- ZL Limiter not metered: dynamics/diagnosis only see Compressor and Maximizer.
- Planned overlaps (kick fills) pollute relate's "worst" list; can't exclude bars.
- inspect_project shows WebCLAP instruments only as "Wclap" (want plugin name, preset, changed params).

Missing information: per-beat phase consistency of bass vs kick; per-hit kick tail pitch in the project checked
against the chord track; hardstyle samples (kicks, screech FX, risers, chants); a reference track.

Top 5 wishes:
1. Sidechain routing for script devices from the API (ducking keyed to the kick, follows rolls and fills).
2. swap and 'sound' matched on the unit's own loudness, with descriptors; swap effect/bus settings too.
3. Project-level tuning check: per-hit kick tail pitch and bass pitch vs key/chord per position; per-beat phase
   metric; ignore-ranges in relate.
4. WebCLAP ergonomics: compact add() output, range errors from setText, full option lists for stepped params,
   preset content summary on load, automation by text/native value, plugin name + preset in inspect_project.
5. Mastering visibility: GR metering for WebCLAP limiters in the diagnosis, an output ceiling on the Maximizer,
   short-term loudness target check; hardstyle one-shots and a reference track.

### Trace analysis (hardstyle session, from 21:08)

Script: `node scripts/agent/trace-errors.mjs <ISO start time>` (reads
`~/.claude/projects/*opendaw-claude-agent*/**/*.jsonl`, groups tool calls and errors). Results:

| Tool | Calls | Real errors |
|---|---|---|
| run_script | 64 | ~9 (dry runs with `applied:false` are not errors) |
| listen | 55 | 0 |
| device_reference | 19 | 0 |
| api_reference | 30 | 1 |
| WebFetch / WebSearch | 103 / 74 | 13 (reddit, web.archive.org, SSL: blocked sites) |

Findings:
1. Type-checker lacks standard library pieces: `RegExp.test` (3x), `Object.getPrototypeOf`,
   `Object.getOwnPropertyNames` (2x). The script TS config needs the full ES lib.
2. The agent explores objects by reflection (key lists of kick/unit/delay/project, prototype chains) because
   api_reference/types don't answer "what can this object do" quickly. It writes `openDAW.add(...) as any`
   everywhere: the return type doesn't help it.
3. About 8 scripts only dump Surge parameters because the card is truncated and `device_reference` `search` was
   never used. One produced a 66,099-character result that exceeded the SDK's tool-result limit (saved to a file
   the agent couldn't read).
4. Sidechain for script devices missing: `Property 'sideChain' does not exist on type 'WerkstattEffect'`,
   `api_reference("ScriptSidechain")` not found.
5. `param.text` reads `null` before `ready()`, no error.
6. One agent typo (`scr`), harmless.
Good: listen 55 calls, 0 errors; relate, overlay, pitch.tail, swap, fields stable.

## Next round (planned, one agent, tight scope)

1. Complete standard library for the run_script type-checker (RegExp, Object reflection, etc.).
2. `openDAW.add` returns a typed device per id kind (no `as any`), and a compact result instead of the
   full parameter dump (counts + how to search).
3. `setText` reports out-of-range values (clamp + notice, or throw) instead of wrapping; `.text` / parameter
   access before `ready()` throws a clear error.
4. Stepped parameters list all values; truncated cards point to `search`.
5. Sidechain source settable from scripts for Werkstatt and Apparat `@sidechain` (SidechainBox -> track/unit).
6. `swap` loudness-matches the swapped unit, not the whole mix; returns the requested descriptors.
7. Unknown parameter paths/labels in listen/swap/sound produce a warning.
8. `inspect_project` shows WebCLAP plugin name, loaded preset and changed parameters.
9. `api_reference` quick "members of X" lookup (properties/methods of a runtime type) to replace reflection.

Status (agent/v3-round2):
1. Done, then REVERTED: Monaco with `lib: ["es2023"]` and a stripped `library.d.ts` broke every live script (Math,
   Array, Number, Error missing in Monaco's worker). `514efeee9` restored `noLib` + our own `library.d.ts` and added
   RegExp test/exec, Object.getPrototypeOf/getOwnPropertyNames/fromEntries, string helpers. Typed-array generics
   are still stripped from the generated declarations.
2. Done. `add` overloads per id (`stock:<Key>` typed, `wclap:` instrument/effect by target, `community:`, `soundfont:`);
   run results carry plugin summaries (counts, up to 10 changed params, search hint), logs capped at 20k chars.
3. Done, as a RangeError (no clamp): out of range, or a number the plugin reads differently in the same unit; nothing
   is set. `.text` and `.parameters` throw until `ready()`/`loadPreset()` in the script.
4. Done, untested on Surge itself (no bundle in tests): inspector steps up to 128 (was 33, Surge's lists were dropped),
   finer sweep for many choices; unsearched cards show 12 steps + the search to see all.
5. Done. `sidechains`, `sidechain(name).source`, `sideChain` (first) on WerkstattEffect and Apparat; cards, inspect
   ("key <- Kick") and api_reference (`ScriptSidechain`).
6. Done. gainToMatchDb matches the unit's own stem to its 'current' loudness (mix numbers stay raw, views scale the
   stem inside the mix); descriptors per variation with fields ['descriptors'] or the unit listed in stems.
7. Done. Unknown paths/labels in sound/swap render without them and warn (with the known paths); two entries setting one
   WebCLAP parameter warn. The trace showed the agent passing both spellings; nothing was silently dropped before
   (it failed the variation).
8. Done. `plugin: {name, clapId, preset, parameters, changed}`; the preset is known only while the plugin holds the
   state the agent's loadPreset produced (fingerprint, this session).
9. Done. `api_reference("members:<Type>")` / `"<Type>.*"`; unions list their alternatives.
Later: GR metering for WebCLAP limiters (measure from audio in/out), Maximizer output ceiling, project-wide tuning
check (per-hit kick tail and bass pitch vs key/chords), per-beat phase metric, relate ignore-ranges, preset content
summary on load, automation by text/native value, StereoTool level warning, hardstyle/psy one-shots, Neural Demux
for references (split a reference track, transcribe its bassline).

## Live run 2026-11-26 (3): 16 bars lofi hip hop (Claude, Opus 5.5 high), after round 2

Regression found and fixed first: round 2 switched Monaco to `lib: ["es2023"]` and emptied `library.d.ts`; Monaco's
worker cannot load those libs, so Math/Array/Number/Error were missing and every script failed (64 type errors).
Fix `514efeee9`: restored `noLib` + our own `library.d.ts`, added RegExp test/exec, RegExpExecArray,
Object.getPrototypeOf/getOwnPropertyNames/fromEntries, String split(RegExp)/match/replace/padStart/padEnd.
Lesson: tests type-check with their own TS host (lib.es2023), not Monaco; a Monaco-level test is missing.

Prompt: "make 16 bars of lofi hip hop: dusty, warm and jazzy, with a lazy swung beat, mellow chords and a bit of
vinyl character. release quality." ~12 min, $4.48. Result: Rhodes (Tubular preset), walking synth bass with
approach notes, vibes melody (8-bar question/answer), 909/library drums with hand-coded swing, two own Werkstatt
devices (vinyl crackle, wow & flutter), drum/music buses, sidechain ducking from a Playfield slot, true-peak
limiter. Tried Signalsmith chorus and TapElectric (dropped: wow not measurable). 0 failed scripts.

Trace (`node scripts/agent/trace-errors.mjs 2026-11-26T23:22:00+01:00`): 70 calls, 3 errors (was ~34 in ~600):
preset renamed the unit to "DL RHODES4" -> listen stem "Rhodes" unknown; `api_reference("members:AuxSend")` not
found (different type name); `output` on `AnyDevice` (union typing).

### Agent feedback (lofi)

Worked well: run_script type-check + changeSummary/notices/plugins; Werkstatt/Apparat + Dsp library (both custom
devices compiled first time; Dsp.random deterministic, Smoother, Svf, Halfband, Lfo); sidechain to a Playfield slot
(`duck.sideChain = drums.instrument.slot(36)`); listen project mode (per-stem LUFS, per-bar GR, loudnessDiagnosis,
swing measured on stems, scriptLoad, stem-budget hint); relate with band in one call; setText echoes resulting
text (caught clamping); typed findAudioEffect(unit, "Compressor").

Friction (by cost):
- `openDAW.add("preset:...", project)` returns AnyDevice (5 type errors on .output/.addAudioEffect/.noteTracks);
  had to use addInstrumentUnit + applyPreset, which silently renamed the unit ("DL RHODES4"). Return the unit for
  instrument presets; keep the label or report the rename in notices.
- TapElectric opaque: texts without units ("Wobble Depth 0.05"), "Saturation" shows "1.0000" at 0, default EQ1
  +17.4 dB at 20 Hz, Drift Depth silently clamped 0.25 -> 0.2. Cards should state units, real ranges, risky defaults.
- listen 'sound' cannot vary effect parameters per variation: two identical renders, no warning.
- probe dropped the base chain when one variation was given.
- No per-device level meter inside a chain (drum bus lost ~4 dB, couldn't find where).
- WebCLAP limiters not metered: loudnessDiagnosis called the glue compressor "the limiter".
- Sample library audition slow: browse lists names only; built a temporary 16-pad Playfield to compare kicks/snares.
  Want 'sound' to accept sample:<id>, or browse to return descriptors (pitch, decay, centroid, peak).
- Pitch octave hint wrong on chords ("plays 2-3 octaves below" on every chord audition): suppress for polyphony.
- Chord track shapes are raw 12-bit masks (computed 1171 for 7b9, 1189 for 9sus by hand): want named shapes.
- `.find(e => e.key === "Werkstatt")` needs as any; findAudioEffect for "Werkstatt"/"Wclap" should return typed devices.
- inspect_notes shows a downbeat 4 ticks early as step 16 of the previous bar.
- device_reference for Werkstatt/Apparat too long (views guide + manual): want a compact mode.
- Tubular presets are a black box (no brightness macro per preset).
Missing information: tonal-balance target for the genre without importing a reference; whether a quiet layer is
noticeable in the mix (vinyl at -43 LUFS under -13 LUFS); wow/flutter depth in cents and rate; no sampled Rhodes,
upright bass or jazz guitar soundfont.

Trace profile (`node scripts/agent/trace-profile.mjs <start> [end]`: time, result size, timeline per call):
- Wall 604 s, tools only ~80 s (listen 4.5 s avg, max 12 s for 16 bars + stems; everything else < 1 s). About 85%
  of the time is model thinking/writing -> speed comes from less context and fewer round trips, not faster tools.
- Context: device_reference Apparat 49k chars + Werkstatt 47k chars (~25k tokens, carried in every later call),
  browse samples limit 200 = 28k, listen avg 8k (max 14k). Tokens: 17.7M cache read, 155k output.
  -> compact mode for script-device cards is the biggest context lever; cap browse defaults.
- Workarounds seen: temporary units AudK/AudS to audition samples (147-217 s); preset rename "DL RHODES4" broke a
  listen and needed a rename back (322-330 s). Only 2 web searches, no subagents for lofi.
- api_reference members: used 8x, no reflection workarounds anymore; sidechain, relate, findAudioEffect, setText
  worked first time.

Top 5 wishes (lofi):
1. Real sampled instruments and audition-friendly samples: multisampled Rhodes/Wurli, felt piano, upright bass,
   nylon/jazz guitar soundfonts, vinyl and room-tone textures; 'sound' playback of sample: ids; descriptors in browse.
2. Gain staging and GR across chains: level in/out per device, GR meters for WebCLAP compressors/limiters.
3. Built-in genre reference curves (lofi, boom bap, ...) for `reference` without an imported track.
4. A characterised tape/vinyl stage (stock device with units: wow/flutter cents, drive dB, head bump, hiss dB) or
   the same on the TapElectric card; wow/flutter depth in cents in the movement descriptors.
5. Groove tooling: named templates (MPC 60 54-66%, Dilla late snare / early kick) per Playfield pad, humanize on regions.

## Next round (3) (one agent, tight scope; done on `agent/v3-round3`, status below)

From the lofi trace and feedback, ordered by value:
1. Context: compact mode for Apparat/Werkstatt device_reference (processor API + Dsp list by default; views
   guide and manual only on request; today 49k + 47k chars), smaller browse default limits (samples limit 200 =
   28k chars). Biggest lever for speed and cost (85% of wall time is model time; 17.7M cache-read tokens).
2. `openDAW.add("preset:...", project)` for instrument presets returns the unit (typed), and presets don't
   silently rename units (keep the label, or report the rename in notices).
3. listen 'sound' accepts `sample:<id>` (audition library samples without temp units) and varies effect
   parameters per variation (warn on identical variations); browse may return basic sample descriptors.
4. probe keeps the base chain when one variation is given.
5. Gain reduction for WebCLAP limiters/compressors measured from audio in/out (dynamics + loudnessDiagnosis);
   optionally level in/out per device in a chain (sandbox prefix renders).
6. Named chord shapes for the chord track ("7b9", "9sus4", ...) next to raw masks.
7. Small: suppress octave hints for polyphonic auditions; inspect_notes shows early notes in their own bar;
   findAudioEffect typed for "Werkstatt"/"Apparat"/"Wclap"; WebCLAP cards flag missing units and risky defaults
   (TapElectric EQ1 +17.4 dB at 20 Hz); api_reference members for send types (AuxSend name).
8. A Monaco-level type-check test (the editor's real compiler options + library.d.ts) so lib regressions are caught.
Bigger topics to decide separately: sampled instruments / soundfonts (Rhodes, felt piano, upright bass, jazz
guitar; licensing), genre reference curves, a characterised tape/vinyl device, groove templates (MPC, Dilla),
Maximizer output ceiling, project-wide tuning/phase checks, Neural Demux for references, Codex re-test after merge.

Status (agent/v3-round3):
1. Done. Script-device cards are compact by default (processor API, entry points, Dsp library, sidechain routing,
   example names, a "more on request" line); `section: "views" | "manual" | "full"` returns the rest. Apparat 49.5k ->
   26.4k chars, Werkstatt 47.1k -> 24.0k, Spielwerk 34.9k -> 11.9k (views 9.3k, manual 14k on request). browse default
   limit 30 -> 20, max 200 -> 100, items drop `kind`/`source` when the request fixes them, samples drop `bpm: 0`
   (300 samples: default 2.7k chars, limit 100 11.8k; was ~28k at limit 200).
2. Done. `add("preset:", project)` is typed `AnyInstrument` (`.audioUnit` is an InstrumentAudioUnit), `add("preset:",
   unit)` an effect. Instrument and rack presets (applyPreset, add) and loadTubularVoice keep a unit's own label (the
   preset's applies only while the unit has its default name). Renames of existing units were already noticed.
3. Done, descriptors not: 'sound' takes `sample:<uuid>` (a Nano, fixedPitch + oneShot), variations take `effects`
   overrides by index (shared `AuditionSpec.mergeEffects` with probe); notes for variations with identical specs and for
   variations that rendered sample-identical audio. browse sample descriptors skipped (needs decoding every sample).
4. Done. probe adds the base chain as 'base' unless a variation equals it ('base' is reserved).
5. Done (per-device chain levels not). WebCLAP effects named like compressors/limiters are metered from audio: one
   extra render with them bypassed, unit output on vs off per 1024-frame window, static gain (90th percentile) removed;
   `dynamics` gets grAvg/grMax/share/perBar + staticGainDb + measuredFrom, loudnessDiagnosis takes a WebCLAP limiter on
   the master. Caveats: upstream metered plugins are bypassed too, post-device nonlinear effects colour the ratio.
6. Done. `ChordEventProps.shape` takes `ChordShapeName` (maj, m, 7, maj7, m7, m7b5, 7b9, 9sus4, m9, 13, ...) or a mask;
   masks documented on `ChordShapeName` (api_reference) and checked against the table by a test.
7. Done. No octave hint for chords (notes sharing a start) or samples; inspect_notes draws onsets on their nearest
   16th (a downbeat 4 ticks early sits in its own bar, "n early" in the off-grid note) and the list marks "(early, bar N)";
   findAudioEffect was already typed for Werkstatt/Wclap, now documented with findInstrumentUnit(label, "Apparat");
   WebCLAP cards list bare-number texts (no unit) and dB boosts/cuts >= 6 dB at the default; `members:AuxSend`
   resolves to `Send` (runtime/studio names map to the API type they contain).
8. Done. `MonacoTypes.test.ts` compiles with the editor's options (now shared in
   `ui/pages/code-editor/EditorCompilerOptions.ts`, used by monaco-setup), noLib, `library.d.ts` and the declarations
   via the same `?raw` imports; covers Math/Array/Number/Error/Map/Set/RegExp/Object reflection/JSON and typed API use.

## Live run 2026-11-27: 8-bar brostep drop (Claude, Opus 5.5 high), after round 3

Prompt: "make an 8-bar modern brostep drop in the style of Skrillex: half-time at 150 bpm, a huge punchy kick and
snare, a clean sub underneath, and several aggressive growling, talking mid basses that trade phrases in call and
response, with lots of movement and resampled-sounding character. the bass sounds are everything here: before you
commit, audition several candidates side by side (plugin presets, your own designs, resampled layers) and keep only
the ones that really bite. release quality, loud and clean."
Run: research subagents, background sound-design subagents (Growl, Talker, Screech = Apparat hard sync + FM, drums),
Surge XT presets (e.g. Polarity-SC-Dark), OTT, swap A/B on Growl/Talker (15-19 s each), resampled chops imported as
samples. Renders stalled; the user answered "finish blind"; the master-chain script then failed (tab reload mid-run).
~31 min, 363 calls, > $15, 50M cache-read tokens, 696k output tokens.

Trace findings (trace-profile / trace-errors from 2026-11-27T08:07+01:00):
1. STALLS (blocking): listen with 9 stems incl. "Chops" 231 s, a 4-stem listen 142 s (avg 9.5 s), run_script for
   the master chain 176 s. Common factor: resampled chops (the agent's own bounces added via openDAW.addSample).
   Suspect: the offline render waits for newly added samples (not delivered to the render worker / slow load).
   Resampling is core for brostep; must be fixed and covered by a test.
2. No tool timeouts: a stuck render blocks the agent for minutes instead of failing with a clear error
   (open issue 12 from v2, still open). Add bounded timeouts with a clear message to listen/run_script/probe.
3. Research dominates time: 156 web calls, ~16 min tool time (more than all renders). Consider a research budget
   in the prompt or subagent definition (e.g. max searches/fetches per angle).
4. device_reference("Apparat") fetched 4x (26k chars each, compact): each subagent loads it itself. Pass the card
   into the subagent brief or cache/shorten further.
5. Library gaps: `String.raw` missing in library.d.ts; api_reference("Dsp.Voices") finds nothing (Dsp blocks not
   indexed as symbols).
6. Good: WebCLAPs (Surge presets, OTT) and swap used for bass auditions; only ~5 real errors in 363 calls.

## Deferred

`agent-core` package extraction and renames, transcript storage v2, mastering/matchering for the agent,
listen sections/AudioBounce, CPU load percentiles, read-only tool timeout, Windows build cleanup
(matchering `sh ./build-wasm.sh`; the nightly rejects `-Cpanic=immediate-abort`).

## Known after the merge

- Upstream removed `CodeEditorExample`, the editor example lists, `PresetBrowser` and `BrowseScope.Presets`.
  The agent keeps its own examples in `agent/catalog/examples/` (`catalog/ScriptExamples.ts`).
- `core-wasm` `tsc --noEmit` errors only in upstream files (tests, `BufferUnderrunDetector`, `BrowserAudioInput`).
- app/studio: upstream's `WclapZoomMemory.test.ts` fails under Node 26 jsdom (localStorage).

## Merge next-release (agent/v3-next)

Branch `agent/v3-next` = `agent/v3` + `upstream/next-release` (openDAW 1.1). Merge `38d0b6aa5` (tip `3c2170b8b`), a second
merge `4ffd25594` for the one commit next-release gained during the work (`082564b1b`, footer UI), then a fix commit.
`upstream/main` moved to `541e73d16` the same day; next-release contains it. The OPFS open timeout + retries
(`9d6c7f9ab`, suspected root cause of the brostep render stalls) is in. Nothing pushed; `agent/v3` untouched.

### Conflicts (25) and resolutions

- `package-lock.json`: upstream's, then `npm install`. `studio-codex`/`studio-claude` now depend on lib-std `^0.0.90`
  (the old `^0.0.89` would not link the workspace package).
- `app/studio/package.json`: upstream's versions plus `@opendaw/studio-claude` and `@opendaw/studio-codex`.
- `server/yjs-server/package.json`, `core-wasm/package.json`: our Windows scripts (`run-with-env.mjs`, `test-rust.mjs`,
  node `clean`) with upstream's test layout (`node --test`, `test` = vitest only, `test:slow`, `*-slow.test.ts`
  excluded). `test-rust.mjs` passes `--lib --bins --tests` like upstream.
- `script/StudioScriptHost.ts` (add/add): one file. `create(service)` returns upstream's `ScriptHost` (worker) and
  serves the code editor and upstream's `AgentConnection`; `protocol(service)` is our host (`ScriptEdits.apply` with
  checksum, `ScriptMixdown` with units/range, `ScriptAssetHost`, addSample bpm) plus upstream's `ScriptFormDialog`;
  `Headless`/`createHeadless` unchanged for run_script, `showDialog` rejects ("agent scripts cannot show dialogs,
  pass values directly"; same in `AgentScriptSession` and `DeviceProbe.DetachedHost`).
- `ui/pages/CodeEditorPage.tsx`: `StudioScriptHost.create(service)`, our `ScriptCompiler`/`ScriptDiagnostics` path.
- `adapters/offline-renderer.ts`, `core/OfflineEngineRenderer.ts`: upstream's `fetchSample` (SampleLoader.stored/frames)
  next to our `profileScripts`, `recordBroadcasts`, `scriptLoad`, `recordedBroadcasts`, public `renderFrames`.
- `core-wasm` `offline-worker.ts` (our `ScriptLoadMeter` as last arg of `instantiateWasmEngine` + upstream's
  `set_sample_float_budget`), `processor.ts` (imports of both), `script-bridge.ts` (both imports; upstream's
  `#deliverSamples`/`resolveFloats` merged cleanly into our metered bridge, no new import closures).
- scripting `ScriptHostProtocol.ts`: our types + upstream's `DialogValue`/`DialogRequest`/`showDialog`;
  `ScriptHostSender` gained `showDialog`; `ScriptWorker` keeps our sender; `ScriptHost` (merged cleanly but listed
  only upstream's methods) relays our `fetchPreset`/`fetchTubularVoice`/`fetchAddition`/`queryWclap` and addSample bpm.
- `ScriptRunner.ts`: upstream's `evaluate()`; our `run()` returns its value (our callers use it).
- `Api.ts`, `ApiImpl.ts`, `ProjectImpl.ts`, `impl/devices/*`: union. Ours: Korpus, Wclap*, `hasInstrument`,
  `ValueTrack.parameterInfo`, `find{Instrument,Aux,Group}Unit`, `parameter`, `add`, `applyPreset`, `findAudioEffect`.
  Theirs: openDrum x10, Sampler, Guitar, Surgeon, Euclid, ChordKeys, Corrode, Mid/Side Split, Playfield pads
  (`addPad`, `PadInstruments`), dialogs, `encodePreset`, `findByUuid`, `ValueTrack.steps`, note chance/repeats/groups.
- `docs/guide/03-project-tree.md`, tests `Fixture`/`Parity`/`Devices`: union.

### Where upstream now covers ours (and who won)

- Opaque devices: upstream added `UnsupportedInstrument` ("WebCLAP" | "Korpus" | "Noop"), `UnsupportedAudioEffect`
  ("WebCLAP" | "Modular" | "Unknown"), `UnsupportedMIDIEffect`. Ours won for WebCLAP and Korpus (full facades
  `Wclap`/`WclapMidi`/`Korpus`); upstream's opaque facades now cover `Noop`, `Modular`, `Unknown` only. Their
  `Unsupported.test.ts` expects our keys; guide 03 says so.
- Script host out of the code editor: both did it; one `StudioScriptHost` (above).
- Return values from scripts: upstream `evaluateScript`/`ScriptResult.toText` (their MCP), ours
  `AgentScriptExecutor` + `ScriptValues` (run_script). Both stay; `ScriptRunner.run` delegates to `evaluate`.
- Mixdown: upstream's `MixdownOptions` has only `sampleRate`; ours (units, from/to, tail, `MixdownRequest`) kept.
- Samples in offline renders: upstream's `fetchSample` path and float budget are in; our render-stall fix waits for
  the next round (coordinator).
- `analysis-dsp` stays deleted (`@opendaw/lib-dsp`).

### Typing change to watch

Upstream made `InstrumentAudioUnit<K>.instrument` a conditional type (`AnyInstrument` for the wide unit), so
`InstrumentAudioUnit<"Nano">` was no longer assignable to `InstrumentAudioUnit`. Resolved in the review fixes below:
`instrument: UnitInstruments[K]` (`UnitInstruments` = `Instruments` + `Noop`) is covariant again; upstream could take it.

### Verification (Windows, Node 26)

- `npm install`; lib build (turbo, without app-studio/lab/manual/matchering): 28/28. `build-wasm.mjs` now builds
  upstream's new device crates (tuner, guitar, chord-keys, euclid, surgeon, opendrum x10, sampler, corrode) and the
  standalone `opendrum-wasm`; dist has 53 plugin modules + `opendrum_wasm.wasm`.
- `tsc --noEmit`: scripting, codex, claude, app/studio clean. core-wasm: 11 errors, all in upstream files
  (`BufferUnderrunDetector`, `BrowserAudioInput`, tests bundle/midi-output/modulation-strip-volume/param-mapping-parity/
  wclap-midi-effect), as before.
- vitest: scripting 23 files / 209 tests pass; studio-codex 35/35; studio-claude 22/22; core-wasm fast suite
  1012 pass, 49 skipped (174 files); app/studio `src/agent` + `src/codex` (incl. `MonacoTypes.test.ts`) 37 files /
  368 tests pass. Full app/studio: 991 pass, 8 fail, 53 skipped; the 8 are `WclapZoomMemory.test.ts` (4, known) and
  upstream's new `stage/StageClient.test.ts` (4), both Node 26 jsdom without `localStorage`.
- lib/dsp: 356 pass, 1 fail: upstream's new `guitar.test.ts` compares against a fixture checked out with CRLF
  (`core.autocrlf=true`); Windows checkout only.
- Rust (`cargo test --workspace --lib --bins --tests`): 1908 pass, 8 ignored without device-nano; device-nano lib,
  `legacy_parity`, `play_modes`: 58 pass. Upstream's new device-nano tests `slot_parity` and `sixteen_bit` do not link
  with MSVC (`LNK2005`: `reset`/`state_size`/`sample_changed` defined by both device-nano and
  device-playfield-sample); Windows only, not ours.
- Test adjustments: `Catalog.test.ts` overview limit 2500 -> 2700 chars (new upstream types); `Declarations.unionOf`
  expands unions with indexed parts (`AnyInstrument = Instruments[keyof Instruments] | UnsupportedInstrument`).
- Not done: live browser test (dev server on 8080 belongs to the user).

### Teach the agent (next round)

- Devices: openDrum Kick/Snare/Clap/Tom/Rim/Hat/Shaker/Cymbal/Bell/Perc (`Api.ts` `OpenDrum*`, crates
  `stock-devices/device-opendrum-*`), Sampler with zones/groups/modulations + Sampler and VCSL presets (`Sampler*`,
  `releases/1.1.md`), Guitar (patterns, strokes, shapes), Surgeon, Euclid (lanes), ChordKeys, Corrode, Mid/Side Split
  (`MidSideSplitEffect.entries` [mid, side]; added to `DeviceProbe` parts), Tuner (no scripting API), Playfield pads
  that play any `PadInstruments` (`Playfield.addPad`). Prompt palette and examples should mention them; browse already
  lists them through upstream's catalogue.
- Scripting API: note `chance`, repeats (`playCount`, `playCurve`, `repeatLength`, `velocityFade`) and `NoteGroup`
  (`NoteEventOwner.groupEvents`), project `seed`, `ValueTrack.steps`, `Project.findByUuid`,
  `InstrumentAudioUnit.encodePreset`, `openDAW.showDialog` (not for agents; headless rejects). inspect_notes and
  inspect_project should show chance, repeats and groups.
- get_context idea from upstream's MCP (`app/studio/src/script/AgentConnection.ts` `#context()`): edited device,
  open region, selection, playhead, loop. A small `inspect_project` focus or a context line per turn would let our
  agent act on "this region"/"the selected device".
- Upstream's MCP stays as written (`scripts/mcp/relay.mjs`, `packages/server/agent-relay`, `AgentConnection.ts`,
  `AgentTask*`, `AgentTexts.ts`, Connect Agent menu); not wired into our panel. Its `begin_task`/`end_task` (one undo
  step per task, modal with elapsed time) is worth comparing with our per-apply undo.
- Also new upstream: MIDI mapping (`MIDIControllerBox`), time selection, community presets, project bundles naming
  their WebCLAPs (`wclap/<id>/meta.json`).
### Review fixes (Codex review of the merge)

- `addLayer`/`layer.setInstrument`/`addPad`/`unit.setInstrument` with "Wclap" throw the `openDAW.add` guidance before
  any graph edit (they created a WebCLAP box without bundle url or clapId and deleted the working instrument).
- `hasInstrument` compares the facade key, so a Noop unit yields false and `findInstrumentUnit(label, "Nano")` null
  (it threw "Unknown instrument box 'NoopInstrumentBox'").
- Typing: `InstrumentAudioUnit<K extends keyof UnitInstruments>` with `instrument: UnitInstruments[K]` replaces the
  conditional type; `findInstrumentUnit` has an unkeyed and a keyed overload; the casts via unknown in
  `findInstrumentUnit` and the `AuditionSandbox` widening are gone. `MonacoTypes.test.ts` checks
  `const unit: InstrumentAudioUnit = project.addInstrumentUnit("Nano")`.
- Presets on an Unknown MIDI effect: the chain comes from `MIDIEffectFacade`, so a MIDI preset replaces the
  placeholder and an audio preset appends to the audio chain.
- `findByUuid(pad.uuid)` returns the `PlayfieldPadImpl`; a preset on a pad instrument returns the new instrument
  without caching a layer facade over the pad, so `playfield.pads` keeps returning the same pad object.
- Tests (each fails without its fix): `WclapDevices.test.ts`, `Unsupported.test.ts` (Noop lookup, unknown MIDI
  effect presets), `Presets.test.ts` (pad identity and uuid), `MonacoTypes.test.ts`.
- Rerun: lib build 28/28; tsc clean for scripting, codex, claude, app/studio; scripting 213/213; app/studio
  `src/agent` + `src/codex` (incl. MonacoTypes) 37 files / 369 tests pass.
- Second review: `findInstrumentUnit(label, key?)` overload for `undefined`/optional keys (wide result);
  `unit.setInstrument` takes `StockInstrumentKey`, so "Wclap" fails at compile time (doc points to `openDAW.add`);
  the API doc names plain `InstrumentAudioUnit` as the wide type (`<keyof Instruments>` excludes Noop: a covariant
  indexed type cannot add Noop only for the full key set); the Wclap guard test asserts instrument identity.
  Rerun: tsc clean (4 packages), scripting 213/213, app/studio agent + codex + Monaco 37 files / 370 tests.