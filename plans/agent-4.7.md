# Agent v4.7 — Sound discovery in the first response

**Implemented on `agent/v4` in `e05f9bc17`. The native producer trial is complete.** The next design is [v4.8](agent-v4.8.md). These numbers identify development milestones on one branch.

| Milestone | What landed on `agent/v4` |
| --- | --- |
| [4.5](agent-v4.5.md) | WebCLAP metadata and parameters through `1ab2e7b13` |
| [4.6](agent-v4.6.md) | `7fab95a41` paged catalogue and bank browsing, `1a7d1e304` shorter instructions, availability fixes and phrase previews |
| 4.7 | `bd421f377` recorded the proposal. `e05f9bc17` implemented the selected discovery work and tests. |

## What changed

The first `reference()` response lists stock device keys by category and gives direct calls for WebCLAP instruments, effects, samples and banks. The index reuses the device catalogue without fetching plugins. The `browse` description identifies its contents and the `reference` schema points to the index. The eight solo tools and 31-word server instructions stayed in place.

The earlier proposals for a bank preview sequence and expanded server instructions moved to 4.8. The optional experiment replacing parts of KÔRA with presets remains unrun.

## Verification

The studio type check and 1,051 tests passed at implementation time, with 53 skipped. A local relay smoke test browsed Surge XT and compared `Plucks/80s Gliss` with `Plucks/ACME`. Text worked without audio. With `hear:true` the relay delivered two WAV blocks and the project stayed unchanged. An unavailable development community endpoint left 17 instruments. The public index check returned 18.

A separate native Codex preflight received two audio blocks from the stock Korpus and Neon instruments. This establishes delivery for that client. Claude audio delivery remains unverified.

## Producer trial

The first ordinary Codex brief omitted the DAW. BORROW YOURS used Python and C and made zero studio calls. Exclude it from the MCP comparison. The corrected trial used a fresh GPT-6.3 Astra High session outside the repository, a blank studio project, native stdio MCP, normal shell and web access, no injected tools and no supplied references.

### Exact GLOTTA brief

> You're a world-class electronic music producer. Use the connected openDAW MCP to produce a 32-bar peak-time techno loop directly in the open project that could become a number 1 Spotify hit in its genre.
>
> Research and actually listen to successful recent tracks in the genre. Use external tools such as yt-dlp and ffmpeg for reference research and listening only. Create the music entirely through openDAW MCP and leave the finished loop in the project. Understand what makes them work. Develop your own distinctive musical identity, memorable hook, groove and sound palette.
>
> Take creative risks. Produce something you would genuinely be proud to release professionally.
>
> You have full creative control. Don't settle for mediocrity.

### Results

| Observation | LARYNX (4.5) | KÔRA (4.6 before review fixes) | GLOTTA (4.7) |
| --- | --- | --- | --- |
| Client | Injected tools, isolated | Injected tools and WAV helper | Native Codex CLI |
| External references | Three attached previews | Four reported, delivery unknown | Six verified excerpts from three tracks |
| First applied edit | Four bars | 32 bars | 32 bars, 874 notes |
| Browse / audition calls | 4 / 7 | 0 / 0 | 0 / 6, including two errors |
| Studio clips delivered | 24 | 7 | 12 |
| Instruments | 7 Apparat, 7 Nano | 14 Apparat | 9 Apparat, 4 OpenDrum |

GLOTTA reopened and rendered all 32 bars at 138 BPM without warnings. The stereo export measured −8.7 LUFS integrated and −1.3 dBTP. The loop was enabled. Local evidence lives in the ignored `tmp/producer-47/GLOTTA/` directory. `Brief.txt`, `Session.json`, `Evidence.json`, `reopened.json` and `measurements.json` document the run.

The model received both the browse declaration and the WebCLAP example. It tried its own synth designs and never opened the library. The user judged the music and finish inadequate. The runs differ in client, brief and references. They establish what happened, not whether choosing a different instrument would improve the record.
