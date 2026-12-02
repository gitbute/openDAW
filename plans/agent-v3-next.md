# Agent v3-next: openDAW 1.1 (upstream next-release) and the render stall

Two read-only analyses from 2026-11-30, done while `agent/v3-next` (merge of `upstream/next-release`) was
being built. Upstream `main` moved 461 commits past our base (`9be7212ee`) on 2026-11-30; `next-release`
contains all of it (467 commits ahead of agent/v3), so merging next-release covers main too.

## 1. Render stall after openDAW.addSample (brostep run): root cause

Evidence: `.playwright-mcp/console-2026-11-27T07-06-25-217Z.log` lines 136-137:
`[OPFS] read 'samples/v2/97e15495-.../audio.wav' runs for 5.0s at 'create sync access handle'`, then
`has no answer from the worker after 10.0s`, never answered until the page reload ~10 min later.

Ranked causes:
1. OPFS `createSyncAccessHandle` never settled (Chrome under load) and nothing in the chain has a timeout
   (high confidence). `lib/fusion/src/opfs/OpfsWorker.ts#resolveFile` awaits it unbounded; the stuck loader
   stays in `GlobalSampleLoaderManager.#loaders/#pending`, so every later render (listen, script mixdown,
   probe) waits on it in `OfflineEngineRenderer.waitForLoading` (polls forever) / offline-worker `step`.
   Upstream fixes exactly this in 9d6c7f9ab (10 s open timeout, 3 retries; in main and next-release).
   Possible trigger besides load: OpfsWorker locks per exact path, so the ledger's folder deletes
   (`discardUnused` after run_script -> `Opfs.delete("samples/v2/<uuid>")`) and `StorageUsage.refresh` can
   overlap sample reads.
2. Late loader never settles (certain from code, unclear if it fired): `GlobalSampleLoaderManager.#load`
   pending branch only completes a second loader if the cache was filled; if the first load failed, the
   second stays "progress" forever. Reachable via `register().terminate` evicting at refcount <= 1 while
   `#pending` stays. Still present in next-release.
3. No time bounds on agent tools: listen, headless `renderMixdown` (no AbortSignal; leaks its worker and
   project after the 120 s script timeout kills the script worker) and run_script post-steps.
4. The finite slow renders (231 s / 142 s) are not explained by the log; likely CPU (many stems x WebCLAP
   chains, doubled by the dynamics bypass render), re-reading evicted chops, leaked mixdown workers.

Fix (round 4, on top of the merge):
- a. 9d6c7f9ab arrives with the merge (verify).
- b. `#load` pending branch: if the cache is still empty when the pending promise settles, `#load(loader)` again.
- c. `waitForLoading` / render frames race the AbortSignal; `AgentRenderer.render` and headless
  `renderMixdown` get a deadline signal with a clear message; abort the mixdown and terminate its project when
  the script worker times out (`AgentScriptWorkerClient.terminate`).
- d. Optional: OpfsWorker folder delete locks by prefix.
Tests: `GlobalSampleLoaderManager.storage.test.ts` (register, getOrCreate A, terminate, getOrCreate B: B must
settle as error; today it hangs), upstream's OpfsWorker timeout tests, `AgentRenderer.test.ts` with a never
resolving engine and fake timers, `ScriptApply`/`AgentScriptRunner` host fixtures with a hanging renderMixdown.
Note: next-release's `OfflineEngineRenderer` drops `profileScripts`, `recordBroadcasts`, `scriptLoad`,
`recordedBroadcasts`, `renderFrames`, `onDeviceMessage`, which `AgentRenderer.offlineEngine` and `ScriptMixdown`
use; next-release's "while-used" sample retention re-reads OPFS more often, so (b)-(d) matter more after it.

## 2. What the agent should use from openDAW 1.1 (ranked, size S/M/L)

1. openDrum on Playfield pads (S). `Instruments.OpenDrum{Kick,Snare,Clap,Tom,Rim,Hat,Shaker,Cymbal,Bell,Perc}`,
   `Playfield.addPad(key, props, {note, gain, pan, exclude, ...})`. Kick: tune 30-120 Hz, pitch, sweep, decay,
   drive, rumble/length/duck/bright (the kick rumble and tuning wishes). Catalogue, manual pages, tags and the
   openDrum 808/909 presets come automatically. To do: DeviceProbe part `pad`, inspect_project lists pads,
   instructions line (tunable synthesized drums, tune against the key, exclude = hat choke). Unsure: pad
   instrument as sideChain source.
2. Sampler + VCSL / community presets (S-M). Sampler `addZone/addGroup/addModulation/filter/envelopes/lfos`;
   VCSL presets (upright piano, organs, mallets, harps, kits) via browse `preset:` should work unchanged.
   To do: show author/license/download size in browse items (upright piano 132 MB), Sampler card part,
   instructions for sampled instruments. Optional M: `add("soundfont:...")` into the Sampler; multisampling
   our own Apparat designs (render notes, addSample, addZone).
3. Note chance, repeats and groups + `project.seed` (S-M). `repeatLength`, `velocityFade`, `group`,
   `groupEvents(events, "play-all" | "play-one")`, `NoteGroup.chance/mode`. Blind spot: InspectNotes shows none
   of chance/playCount/groups today. Add `note-editor` manual topic.
4. Guitar (S-M): strums the chord track (mode 0) or plays notes (mode 1), patterns, tuning, body, groove.
   listen 'sound' sandbox has no chord track: document mode 1 / swap, or copy key/chord tracks into the sandbox.
5. Mid/Side Split (S): script key `MidSideSplit`, browser/manual key `MidSideComposite`: map in
   `CatalogKnowledge.ManualUrls` and `CatalogSources.BrowserKeys`, DeviceProbe part.
6. Euclid (S): `MIDIEffects.Euclid` lanes/rhythms; DeviceProbe part, one instructions line.
7. Small API additions (S): `ValueTrack.steps` (stepped automation; add `automation` manual topic),
   `AudioContent.gain` up to +24 dB, composite entry `send`, Random modulator bias/focus, Corrode, Surgeon
   (check its card stays compact), chord track up to 7 notes (add `maj13`, `m13`, `m(add9)` spelling to
   `ChordShapes.ts`). `encodePreset` needs a host route (M, optional).
8. User focus like upstream's `get_context` (S tool / M per-turn): userEditingManager audioUnit + timeline,
   `project.selection.selected()`, engine position, loop area. New `agent/inspect/InspectFocus.ts` or a focus
   block in inspect_project; rule "this / the selected / the open -> read focus first". Per-turn one-line focus
   in `CodexAgentController.send` covers both backends.
9. `project.findByUuid` (S): untyped; needs typed overload or focus returning API type names.
10. Script dialogs (S, needed to compile): `ScriptHostProtocol.showDialog`; headless host and DeviceProbe's
   DetachedHost reject with "agent scripts cannot show dialogs, pass values directly".

API overlaps: no upstream equivalent for our `openDAW.add`, `findAudioEffect`, `findInstrumentUnit`, script
sidechains, `userCode`, `setText`, `ready()`, `loadPreset`, `applyPreset`, `loadTubularVoice`, `ChordShapeName`,
Wclap types. Real conflict: upstream's `UnsupportedInstrument` (`"WebCLAP" | "Korpus" | "Noop"`),
`UnsupportedAudioEffect` (`"WebCLAP" | "Modular" | "Unknown"`), `UnsupportedMIDIEffect` in the Any* unions vs
our full Wclap/Korpus types: keep ours for WebCLAP/Korpus, theirs only for Modular/Noop/Unknown, fix the
guide. Keep our `addSample(data, name, bpm?)`.

## 3. Live run 2026-12-01: 16-bar melodic / afro house drop (Claude, Opus 5.5 high), on v3-next 15d9a3aef

Prompt (by the coordinator, in hindsight a bad musical test): 16-bar peak-time melodic/afro house drop at 124 bpm,
plus an explicit list of 1.1 features to try "wherever it fits" (openDrum pads, Euclid, Sampler VCSL, Guitar on
the chord track, note chance/repeats/groups, Corrode, Mid/Side Split) and a resample with addSample.

Result: 143+ calls, ~20 min, $7.18, -9.0 LUFS / -1.2 dBTP, 2 real errors. Every 1.1 feature works from scripts.
Render stall fixed in practice: listen with the resampled chop stems 31 s (brostep: 231 s); slowest render 47 s
(swap with three guitar variants).

User verdict: "overwhelmingly overloaded, nobody would listen to this, way too much going on, like a student
layering as many frequencies as possible". Correct: ~15 voices playing almost all 16 bars: openDrum kit (kick,
clap, rim, 2 hats), a second Playfield via Euclid (shaker, bell, 2 toms, clave), congas, bass, lead hook, Balafon
doubling the hook, Guitar 16th soukous, pad, resampled hook chops (bars 9-16), reverse swell. Lead, Balafon,
Guitar and chops all sit in 2-5 kHz at the same time. The final report reads as a feature checklist, no core idea.

Causes:
1. The test prompt listed seven features: the agent treated it as a checklist and stacked instead of choosing.
2. Instructions push toward more and never toward less: "full-energy section", "build signature sounds as far as
   the idea deserves (layers, ...)", "mix architecture from the start"; restraint is one closing line ("more parts
   are not better music"). Nothing on roles (foreground/background), register slots, contrast, parts entering
   and leaving.
3. Tools measure loudness, peaks and masking, not busyness: every check came back green.

Proposed (round 4):
- Prompt: an ARRANGEMENT section replacing the closing line: state the core idea in one sentence first; a part
  budget per style (e.g. melodic house drop: kick, hats, clap, one perc loop, bass, one hook, one chord layer, FX;
  most parts do not play throughout); one foreground element at a time, the rest background or answering in its
  gaps, no doubling because it is possible; same register + same rhythm -> cut or move one; a removal pass
  before finishing (mute each part, keep it only if its absence is clearly worse); "use X where it fits" means
  instead of something, not on top.
- listen: a density field per bar (active stems, stems sharing a band at the same time, summed onsets per beat).
- swap: a "mute" variation (mix with and without one part, loudness-matched) = the removal test as a tool.
- Re-test with a neutral prompt (style only, no feature list).

Bugs and gaps the agent reported (plus trace):
- Euclid: no groove setting in the script API although the manual has one (used a Zeitgeist after it); its
  generated notes do not show in inspect_notes; lane chance is 0-1, note chance 0-100.
- `openDAW.add("preset:...")` returns the device, not its unit.
- A Playfield pad is not listed as a sidechain source (pointing at the pad's instrument works).
- Surge XT reports "FX Chain Bypass = All FX" after loading presets: check our loadPreset path; Surge may play
  without its own FX.
- Surge presets sound 1-2 octaves off the written note on many presets (preset property; audition 'sound'
  pitch should catch it, mention in instructions).
- `TypeError: Cannot read properties of undefined (reading 'groups')` in a run_script that added several
  `preset:` ids (likely a Sampler/VCSL preset path).
- WebCLAP texts read before `await device.ready()` (agent recovered; error message already says so).

## 4. Prompt rewrite (2026-12-01, on agent/v3)

Based on an audit of what the Claude backend sends (about 70k characters fixed context: instructions 19 %,
palette 35 %, tool definitions 47 %; listen alone 20k) and research (Anthropic context engineering and tool
writing guides, Claude prompting best practices, music agents: LivePilot critics, Libretto texture metrics,
ComposerX/CoComposer; arrangement rules in plans/research-arrangement.md):
- Instructions 13,012 -> 6,125 characters (Claude), 13,392 -> 6,955 (Codex). TOOLS section (5.1k, almost all
  restating tool descriptions) cut to three lines of boundaries; WebCLAP/add workflow, findAudioEffect and
  userCode moved into the run_script description.
- New ARRANGEMENT section (core idea in one sentence, part budget, 3-4 elements, one foreground, roles,
  register and rhythm slots, contrast instead of layers, "where it fits" = instead of, removal test with swap
  mute). SCOPE no longer says "full-energy"; "build signature sounds as far as the idea deserves (layers...)"
  removed. Research gets a stop rule. Final report starts with the core idea.
- Palette: stock entries without "Uses:" lists (brief <= 80 chars), host entries hidden (MIDIOutput, Tape,
  Wclap, WclapMidi), plugin and script lines <= 70 chars, community tags only when there is no description,
  header without the add syntax (now in run_script). Estimated ~24k -> ~12k.
- Codex code-cell image hint removed from probe and inspect_notes (and from listen in round 4B); the Codex
  instructions keep it once. Claude gets no image hint.
- Claude subagents get their role's method (research with stop rule and density facts; sound design: traits,
  candidates, 'sound', 'swap', one role and register; part writing: brief, space for other parts).
- Still open: listen definition dedupe (round 4B), measuring the palette in the browser.

Upstream MCP (#553), for reference: relay `scripts/mcp/relay.mjs` (stdio MCP, studio joins on
ws://127.0.0.1:8790 or the hosted relay), text-only tools `get_api {part}`, `run_script {code}` (JS),
`begin_task {title}` / `end_task` (one undo step via `editing.checkpoint()`, 120 s idle), `get_context`.
Borrow: the focus rule, "dialogs wait for a person, pass values directly". Skip their "do not compose" rules.
Optional later (M-L): route unknown relay tools to our toolbox (relay is text only, no images).
