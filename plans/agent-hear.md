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
- `CodexAudioBudget` (one per session, counted per thread): decoded bytes of every `inputAudio` that is sent.
  Each audio result gets a `[audio budget: X of 60 MiB used ..., Y MiB left]` line. Audio that would exceed the
  limit is dropped with a note that says why and what to do. 60 MiB leaves headroom below the API's 64 MiB for audio
  the user attaches.
- `hear` (`agent/listen/HearTool.ts`, `requires: ["audio"]`): `bars` (default: the arrangement), `stems` (unit
  labels summed, each with its effects and sends, without the master's devices; flags a unit that also reaches
  another requested one). 48 kHz 16-bit stereo WAV, at most 60 s per call (8 bars at 128 BPM = 15 s = 2.9 MB).
  Reports bars, seconds, tail, bpm, format and notes (warnings, silent stems). The description carries the
  usage guidance and the code-cell `audio(line)` instruction, so only models that get the tool read it.
- Conversation snapshots store `[audio]` instead of the data URL.

## Next parts (separate PRs)

2. Audio from `listen` `sound` (sandbox audition) and `swap`: one clip per variation, loudness-matched to
   `current` by default, with the applied gain in the result. Astra's top request: hear a sound before
   committing it.
3. `hear` options: `without` (the mix without units, `MixVariations.buildMuted`), beat-level `from`/`length`,
   `mono`, pre-roll trimmed from the clip, `reference` (an imported sample cut to the same length and
   loudness-matched).
4. Dropped audio files in the chat as user input (`localAudio`), next to images in `CodexImageInput`.
5. A cheaper format once it is known whether the API's 64 MiB counts file bytes or PCM: if file bytes, Opus in
   Ogg via WebCodecs (about 10x smaller).

## Known limits

- A resumed thread starts its budget at 0 although its history may already hold audio; Codex replays it.
- The budget counts only tool results, not audio the user attaches (not possible yet).

## Acceptance test

1. Dev server with the Codex app-server, model GPT-6.3 Astra, new conversation: `hear` is in the tool list
   (trace `thread/start`), a call returns audio plus the budget line, and the model describes the clip.
2. New conversation on GPT-6.2 Sol: `hear` is not offered.
3. Start on Astra, switch to Sol for a turn, ask for `hear`: the call fails with the "needs audio input" message
   and renders nothing.
4. Claude backend: `hear` is not offered.
