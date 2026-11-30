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

Upstream MCP (#553), for reference: relay `scripts/mcp/relay.mjs` (stdio MCP, studio joins on
ws://127.0.0.1:8790 or the hosted relay), text-only tools `get_api {part}`, `run_script {code}` (JS),
`begin_task {title}` / `end_task` (one undo step via `editing.checkpoint()`, 120 s idle), `get_context`.
Borrow: the focus rule, "dialogs wait for a person, pass values directly". Skip their "do not compose" rules.
Optional later (M-L): route unknown relay tools to our toolbox (relay is text only, no images).
