# Agent v3: hear (the model listens to real audio)

## Why

GPT-6.3 Astra accepts audio input natively (Responses API `input_audio`; speech, music and background sound).
The installed Codex (`codex-cli 0.177.3`) already carries it: `model/list` reports
`gpt-6.3-astra` with `inputModalities: ["text", "image", "audio"]` (all other models: text and image), and a
dynamic tool reply may contain `{type: "inputAudio", audioUrl: "data:audio/wav;base64,..."}`.
Until now the agent judged music only through numbers (`listen`) and pictures (views).

API limits (OpenAI audio guide): 20 min per clip, 50 MiB per inline data URL, **64 MiB of decoded audio per
request across the whole conversation** (earlier turns and tool results included; `audio_too_large` otherwise).
About 600 context tokens per minute of audio, billed as 1,200 input tokens per minute.

## Spike (2026-12-12)

An 8-bar 150 BPM dubstep loop. A minimal `hear` tool rendered the mix to a 48 kHz 16-bit WAV (12.8 s, 3.2 MB) and
returned it as `inputAudio`. In the Codex rollout all four calls reached the model as `input_audio` (12.5 MiB in
total). Asked blind, Astra named the genre, half-time feel, timbre and riff structure; once pushed it judged the
sound design harshly and correctly, rebuilt the bass, and checked each revision by ear. User verdict: a huge step up.

Pitfall seen while gathering feedback: a fork of the same thread on `gpt-6.2-sol` got the earlier audio replaced
by an "omitted" note and concluded it had never heard anything. Audio is meaningful only for the model that
receives it.

## What the model hears (measured 2026-12-12, user turns through the Codex app-server)

| Test | Result |
|---|---|
| 75 min of 24 kbps Opus (10.9 MiB of files) | rejected: "The combined audio input is too large" (badRequest, before inference) |
| 15 min, 16 kHz mono / 48 kHz stereo source | both accepted |
| 22 min / 25 min / 30 min | accepted / rejected / rejected |
| 500 Hz tone left, right, both | "I can't tell the left and right channels apart" |
| 3 kHz, 14 kHz, 9 kHz, silence | 3 kHz; 14 kHz heard as silence; 9 kHz "faint ~7 kHz" |
| A4 then E5 sine (Ogg Opus) | "D5, A5": interval right, absolute pitch a fourth off |

So the API decodes every input to about 24 kHz mono, 16-bit (64 MiB = 23.3 min), whatever the file's
format, rate or channels. The limit counts that decoded duration: compression (Opus) would not let the model hear
more, so it is not built. Instead the clips are sent as what the model hears anyway, 24 kHz mono 16-bit WAV
(48 KB/s, a quarter of 48 kHz stereo: smaller messages and session files), and the budget counts seconds:
20 of the about 23 minutes per conversation. The tools tell the model what it cannot hear (stereo, air above about
11 kHz, absolute pitch), so it checks those with `listen` and `inspect_notes`.

## Astra's feedback on the tool (asked in an ephemeral fork of the spike thread)

- By ear: timbre, rhythm and phrasing very good; balance and harshness useful; pitch and key limited on distorted
  sounds; stereo and sub uncertain. Still needs `listen` for LUFS, peaks, spectrum, dynamics, masking.
- Code cell: the result is one string (JSON line, then `data:audio` lines); say in the description to call
  `audio(line)` and never `text()` on the whole result.
- Wants, by priority: loudness-matched A/B; audio from sandbox audition (`sound`) and `swap` variations;
  several stems together; the mix without a unit; reference comparison; beat-level ranges; mono fold-down;
  pre-roll so compressors, delays and reverbs are settled; lower sample rate for cheap checks.
- Budget: report used and remaining with every result, never truncate or downsample silently.
- Instructions: hear = feel and perceived sound, listen = measurements, images = locating problems; keep what was
  heard apart from what was measured.

## Design (part 1, this change)

- `AgentTool.requires?: ReadonlyArray<CodexInputModality>`: the inputs a tool's results need.
  `CodexContentGate.fits`, `missing` and `unfitMessage` check them against a model's `inputModalities`.
- Codex fixes dynamic tools at `thread/start`, but the model can change on every turn. So:
  - `CodexSession.startThread` offers only the tools the starting model fits (`CodexDynamicTools.toolsFor`;
    all tools while the model list is unknown).
  - A call to a tool the *active* model does not fit fails before it runs, with a message that tells the model
    to continue without it.
  - The Claude backend (text and image) never offers tools that require audio.
- `CodexAudioBudget` (one per session, counted per thread): seconds of every `inputAudio` that is sent (from the
  WAV header; other formats estimated at 128 kbps). Each audio result gets a
  `[audio budget: X of 20.0 min heard ..., Y min left]` line. Audio that would exceed the limit is dropped with a
  note that says why and what to do. (Part 1 counted 60 MiB of bytes; the measurements replaced that.)
- `hear` (`agent/listen/HearTool.ts`, `requires: ["audio"]`): `bars` (default: the arrangement), `stems` (unit
  labels summed, each with its effects and sends, without the master's devices; flags a unit that also reaches
  another requested one). 24 kHz mono 16-bit WAV from `AudioClip`, at most 60 s per call (8 bars at 128 BPM =
  15 s = 720 KB). Reports bars, seconds, tail, bpm, LUFS and true peak (of the stereo render), format and notes. The description carries the
  usage guidance and the code-cell `audio(line)` instruction, so only models that get the tool read it.
- Conversation snapshots store `[audio]` instead of the data URL.

## Next parts (separate PRs)

2. Audio from `listen` `sound` (sandbox audition) and `swap` (built): `listen({..., hear: true})` attaches one
   clip per variation from the same loudness-matched render the views draw (a swap variation matched on the unit's
   stem, a mute on the mix; the gain is in the answer, `audio` is the clip index), at most 90 s of audio per call.
   `hear` is a property only audio models see: `AgentTool.requiresFor` hides input properties from models without
   the input (`CodexContentGate.schemaFor`, used for Codex threads and the Claude backend), so the listen
   definition for other models stays as it was.
3. `hear` options (built): `without` (the mix without units, `MixVariations.buildWithout`, not with `stems`),
   `beats: {start, length}` in quarter notes inside `bars`, `preRoll` (default 1 bar rendered before the range and
   cut off), `reference` + `referenceAt` (an imported sample cut to the clip's length, both clips loudness-matched to
   the quieter one, gains in `clips`). `mono` was dropped: the model hears mono anyway.
4. Audio files in the chat (built): drop (or paste) audio files on the composer while the selected model accepts
   audio. `CodexAudioInput` decodes them in the browser (`OfflineAudioContext` at 24 kHz), keeps the first 3 min,
   at most 4 files, and encodes them with `AudioClip`. They go out as `{type: "audio", url}` user input
   (`CodexTurnAttachments.audio` on `startTurn` and `steerTurn`), after the text, which gets a note naming the
   files in order. `CodexSession` refuses audio for a model without audio input and charges it to the thread's
   budget (`chargeInput`), refusing what would exceed it; the Claude backend refuses audio. The conversation keeps
   only the labels ("song.mp3 · 1:35"), not the audio. A model without audio input gets a dialog naming the
   models that can listen.
5. Format and budget (measured above): 24 kHz mono WAV from `AudioClip` (downmix, windowed-sinc resampler),
   a budget in seconds read from the WAV header, the hearing limits in the descriptions. Opus is not needed.

## Known limits

- A resumed thread starts its budget at 0 although its history may already hold audio; Codex replays it.
- Audio the user attaches is charged when it is sent, also if the turn then fails.

## Acceptance test

1. Dev server with the Codex app-server, model GPT-6.3 Astra, new conversation: `hear` is in the tool list
   (trace `thread/start`), a call returns audio plus the budget line, and the model describes the clip.
2. New conversation on GPT-6.2 Sol: `hear` is not offered.
3. Start on Astra, switch to Sol for a turn, ask for `hear`: the call fails with the "needs audio input" message
   and renders nothing.
4. Claude backend: `hear` is not offered.
5. Astra: drop a WAV on the composer: a chip with name and length appears, the hint mentions audio; send it:
   the model describes the file (checked 2026-12-12 with a 2 s 220 Hz sine: "a steady, pure sine-wave tone at a
   constant pitch and volume for two seconds"). On Sol, a drop opens the "This model cannot listen" dialog.
