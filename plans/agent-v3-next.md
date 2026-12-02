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

## Round 4A status (branch `agent/v3-round4a`, 2026-12-01)

1. Late sample loader (section 1, cause 2): fixed. `GlobalSampleLoaderManager.#load` pending branch loads the loader
   again when the cache is still empty after the pending load settled (failed, or evicted). Test
   `GlobalSampleLoaderManager.storage.test.ts` (register, getOrCreate A, terminate, getOrCreate B: A errors, B
   loads); it timed out before the fix.
2. Bounded renders (cause 3): fixed. `OfflineEngineRenderer.waitForLoading(abortSignal)`, `renderFrames`, the
   section render and `render` race every await (loading poll, play, step) against the signal. New
   `agent/listen/RenderDeadline`: 60 s + 6x the audio length, then "render did not finish within N s: a sample or
   plugin did not load; ..." and the engine's signal aborts. Used by `AgentRenderer.render` (listen, audition 'sound',
   probe, each render copy) and the headless `renderMixdown` (`script/ScriptMixdowns`, which also terminates the
   throwaway project). `AgentScriptWorkerClient` takes an `onStop` hook run when it stops the worker (timeout,
   dispose); `AgentScriptStudio` aborts the running mixdowns there. Tests: `AgentRenderer.test.ts` (never resolving
   engine + fake timers, caller abort), `ScriptMixdowns.test.ts`, `AgentScriptWorkerClient.test.ts` (fake Worker).
   Not covered: run_script post-steps (settlePlugins is already bounded), OpfsWorker folder locks (d).
3. Euclid: (a) `EuclidEffect.grooveOf/setGroove(pattern, groove)` like Surgeon (test in `Grooves.test.ts`).
   (b) inspect_notes includes the generated hits (`agent/inspect/EuclidHits.ts`), computed from lanes and rhythms the
   way device-euclid's `collect` places them (current pattern, mute/solo, bursts, fade, gate, length period, the
   engine's chance hash ported with BigInt and checked against Rust values, the pattern's groove warp). Chosen over
   an offline MIDI render: no such path exists, the computation is short and exact. A remark line names the pattern
   and says when pattern automation or MIDI effects after Euclid are not followed. Without regions on a unit with
   Euclid the default span is the project length. Tests in `Inspect.test.ts`. (c) `EuclidLane.chance` doc: a
   fraction 0-1, unlike a note's chance in percent; no semantic change.
4. `openDAW.add` result: it already returned the instrument with a typed `.audioUnit`; the gap was an id held in a
   `string` (a loop over ids), which fell to the `AnyDevice` overload. New overloads: `add(id: string, project)` gives
   `AnyInstrument`, `add(id: string, unit)` gives an effect. The doc says plainly that add returns the device, not a
   unit, with a loop example. Existing callers (`(await add(...)).audioUnit`) unchanged. Tests: `MonacoTypes.test.ts`
   (loop type-checks; `.instrument` on the result is a type error naming AnyInstrument), `Additions.test.ts`.
5. Playfield pad as sidechain source: `SideChainSource` includes `PlayfieldPad` (pads are labelled outputs of the
   Playfield and the cell box accepts sidechain pointers, so only the type was missing); documented with the
   kick-pad example. Tests: `Devices.test.ts` (compressor and Werkstatt @sidechain on a pad), `MonacoTypes.test.ts`.
6. Surge XT "FX Chain Bypass = All FX": not a bypass and not set by us. Surge reports value 0.005 for the default
   step "All FX" (every effect plays; "All FX Off" is the bypass), the preset's real value; our run_script card listed
   it as changed because 0.005 != 0. Fixed in `WclapPlugins.changed`: a stepped value on its default's step is not
   changed (test in `WclapPlugins.test.ts`). inspect_project calls `changed` without steps and still shows it as
   `FX Chain Bypass=0.005` (no text).
7. "reading 'groups'": reproduced from the trace (16:34:48, `for (const id of [3 VCSL preset ids]) { const u = await
   openDAW.add(id as any, project) as any; u.instrument.groups ... }`): `u` is the Sampler, `u.instrument` undefined.
   The presets load fine; the cause is item 4 (now typed, so the same code without casts fails at type-check with
   "Property 'instrument' does not exist on type 'AnyInstrument'"). Test in `Additions.test.ts` (three Sampler
   presets from string ids, groups and zones read through the instrument, unit through `.audioUnit`).

Prompt lines recommended (AgentInstructions not edited):
- "openDAW.add(id, project) returns the instrument, not a unit: its unit is `.audioUnit` (also for ids in a list)."
- "A Playfield pad is a sidechain source: `compressor.sideChain = kickPad` ducks under the kick only."
- "Euclid: `setGroove(pattern, groove)` per pattern; lane chance is 0-1 (note chance 0-100); inspect_notes shows its hits."
- "A render that does not finish in 60 s + 6x its length fails with 'render did not finish': a sample or plugin did
  not load; check inspect_project, render fewer bars/stems, or ask the user to reload."
## 4. Round 4B status: listen density, the removal test, a smaller listen definition (branch agent/v3-round4b)

Built (measurements, genre-neutral, all heuristic; code in `agent/analysis/MixDensity.ts`):
- `analysis.density` in every project answer ('fields' ['density']; 'summary' gives lines, 'full' structured rows per
  bar). Computed from the stems listen already renders (no extra render): one pair-packed STFT (2048, hop 1024) of
  the mid of mix and stems for band and 1-6 kHz power per frame, the onsets AudioMetrics already found, and one 4096
  FFT per onset (at most 96 per stem) for a dominant-peak pitch and its prominence. Cost about 2 s for 15 stems x 32 s.
  Buses and aux returns (stems other rendered stems feed) are left out (`busesLeftOut`).
- Without at least two leaf stems density is `{note}` (omit 'stems' or pass fewer bars); with a stem list it carries
  "over the rendered stems only". Chosen over rendering stems for density: listen already renders all stems by
  default within the stem budget (480 stem-seconds), so only explicit stem lists or very long ranges miss them.
- Per stem `parts`: perc (unpitched, or transient >= 8 dB/100 ms without a melody), pad (pitched, < 2 onsets/bar),
  melodic (>= 3 distinct pitches changing on >= 25% of onsets), pitched; plus the median pitch.
- Per bar (spans of 2/4 bars past 16 bars): active stems (within 30 dB of the mix), elements (stems within two
  octaves on a >= 70% equal 16th-grid rhythm fuse; all percussion counts as one, two past 3 rhythms), foreground
  (melodic elements from C3 up within 6 dB of the loudest in 1-6 kHz per beat, upper median over the beats), band
  crowding (non-percussive stems within 10 dB of the band's loudest per beat and at most 40 dB under the mix;
  sub, low, 250-500, 0.5-1k, 1-2k, 2-4k, 4-8k, air), onsets per beat (active stems), same subdivision grid (3+ stems).
- Range readings: collisions (busy pitched pairs, >= 4 onsets/bar, within an octave, 16th synchrony < 0.5),
  doublings (synchrony >= 0.7 within 6 dB, redundant), turnTaking of the top two foreground parts (beat-envelope
  correlation, overlap share, leadRests), entries/exits per 8 bars and the longest unchanged run.
- Flags: 6+ elements; 3+ foreground parts, or 2 when their overlap is above 0.5; 3+ stems at once in 1-2, 2-4 or
  4-8 kHz; collisions; redundant doublings; 8+ bars without entries or exits.
- `swap` variation `{label, mute: true}` (any unit): a copy with the unit muted, its AuxSendBoxes deleted and its
  AudioSinkDevices disabled (sends are pre-mute in the engine, so mute alone would keep them); sidechains it drives
  keep ducking (they tap the instrument before the mute). Matched on mix loudness (`mixGainToMatchDb`, views drawn
  matched), reported with the usual fields plus `density` (overall, flags) and `densityDelta` against current.
- Skipped from the research list: pitch contour similarity for doublings (rhythm plus register stands in), per
  4-bar change counts (per 8 bars plus the longest unchanged run say the same).

Example (synthetic 8-bar drop of the 2026-12-01 kind: kit, bass, lead, guitar, mallet, chops; chords enter at bar 5):
```
line: bars 1-8: up to 7 elements (4 foreground: Lead, Guitar, Mallet, Chops); 2-4 kHz: Lead, Guitar, Mallet, Chops;
      collisions: Guitar x Lead, Mallet x Lead, Mallet x Guitar, Chops x Guitar, Chops x Mallet; 1 entry or exit, longest unchanged 4 bars
rows: bars 1-4: 7 stems, 6 elements (4 foreground: Lead, Guitar, Mallet, Chops); 2-4 kHz: Lead, Guitar, Mallet, Chops; 13.5 onsets/beat; same 1/16 grid: Hat, Guitar, Mallet
      bars 5-8: 8 stems, 7 elements (4 foreground: ...); 2-4 kHz: ...; 13.8 onsets/beat; same 1/16 grid: Hat, Guitar, Mallet; in: Chords
parts: Kick perc, Hat perc, Bass melodic F2, Lead melodic F7, Guitar melodic E7, Mallet melodic F7, Chops melodic E7, Chords pad G5
turnTaking: Lead, Guitar: correlation -0.03, overlap 1, leadRests 0
flags: 6-7 elements in bars 1-8; 4 foreground parts at once in bars 1-8 (Lead, Guitar, Mallet, Chops);
       2-4 kHz: 4 stems at once in bars 1-8 (...); Guitar x Lead collide: same register, different rhythm (bars 1-8); ...
swap mute Guitar, densityDelta: activeMean -1, elementsMean -1, foregroundMean -1, onsetsPerBeat -2, collisions -3
```

Listen definition diet (sent every turn): before this round 6.9k description + 13.1k schema; with density and mute
8.1k + 13.6k; now 3.2k + 10.7k (13.9k). The params rules and the -Infinity note appear once (sound.params), the
effect device text once; the per-option how-to lives only in the schema, the description keeps what to use when and
what the answer means; the descriptor glossary and the relations/reference legends come in the answer as `legend`
when it carries those readings; the code-cell image hint is gone (Codex instructions explain it). Probe unchanged.

Open: calibrate the thresholds on real stems (the melodic house project, a sparse techno loop, a ballad); the perc vs
melodic split relies on a dominant-peak pitch, so congas or tuned toms can read as melodic.

## 5. Re-test 2026-12-02: neutral prompt, after round 4 (prompt rewrite, density, mute swap, 4A fixes)

Prompt: "make a 16-bar melodic house drop at 124 bpm. release quality, something people would actually want to
dance to." (no feature list). Claude, Opus 5.5 high, agent/v3 28d4b75ef.

Result: ~16 min, 192 calls, $7.83, -10.4 LUFS / -1.2 dBTP, ~4 real errors (2x TS "condition always true",
1 listen option enum, 1 inspect_project before the Lead unit existed). Renders 5.7-13 s; slowest call a swap
with mute variations on the pad, 91 s.
- It stated a core idea ("a rolling, hummable pluck hook over an off-beat bass and a pumping kick; everything
  else supports the hook") and named references itself (Lane 8, Ben Boehmer).
- Melodic parts: pluck hook, pad (cut below 180 Hz, kept out of the hook's register), bass (off-beats, off the
  kick), one lead that only enters in bars 10-15 in the pluck's gaps. Drums from library samples, congas
  answering the pluck in bars 1-8.
- Arrangement by entries and exits: bars 9-16 drop the congas, bring in ride, open hat and lead, pad opens;
  fills where kick and bass drop out on beat 4 of bars 8 and 16.
- It used density (12 requests) and the removal test: congas and an extra pad voice cluttered bars 9-16 and
  were cut there. It noticed the conga copying the pluck's 3-3-2 rhythm and rewrote it to answer in the gaps.
- Its own limitation: bars 10-16 still stack six elements.
- Final report now starts with the core idea instead of a feature checklist.

## 6. Avicii test 2026-12-02, after loosening the limits (e24bac277)

User feedback on section 5: "why does he write 'the busiest bars still stack six elements'... did we put limits?
he can research as long as he wants... sounds a little better but quite flat, not an Avicii banger". Cause: the
round 4 prompt had a fixed "three or four elements, five rarely works" (pop/rock rule of thumb), density flags
"to fix", a research stop rule, and no "full-energy" goal; plus the melodic house prompt led to Lane 8 /
Ben Boehmer references, which are deep and restrained by design. Fix (e24bac277): part budget and layering from
the genre research, a fused layered sound counts as one element and may be as big as the genre makes it,
density flags are questions compared with the references, no research cap, full energy plus the genre's
loudness and impact back in SCOPE; subagent research reports element counts and loudness of releases.
Lost: the melodic house project was not saved before the server restart (tab reloaded). Save before restarts.

Prompt: "make a 16-bar progressive house festival drop in the style of Avicii: a huge euphoric hook, big energy,
a real banger, release quality." Saved as project "avicii-agent-v3".
Result: ~13 min, 162 calls, $6.72, -7.9 LUFS / -1.1 dBTP, 1 real error (listen option enum). 128 BPM, C#m,
C#m-A-E-B. Research: MusicRadar "Get the sound of Avicii's Levels", Syntorial Levels lead recipe, Ableton blog
on the Levels chords, NI progressive house guide. Core idea: a syncopated supersaw hook (Surge XT built from
scratch: 7 detuned saws, octave saw, pulse; dotted-1/8 ping-pong + plate), piano from bar 9 as the hook
harmonized an octave below (fuses with it; first version collided and the mute test showed it added nothing),
pumping supersaw chord bus, offbeat bass with its own sidechain, layered claps/snare, crashes, reverse swells,
snare roll and kick drop in bar 16, noise riser. Master: EQ, glue, oversampled soft clipper, true-peak limiter.
Found: Vaporisateur's noise generator produced no sound (riser done as an Apparat noise script): check.
