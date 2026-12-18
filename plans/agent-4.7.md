# Agent v4.7 — Sound discovery and rapid auditioning

**Proposal for discussion.** The starting point is [v4.6](agent-v4.6.md) on `agent/v4`, integrated in `7fab95a41` and `1a7d1e304`. Run the ordinary client first. Decide on product changes after hearing the result.

## What we learned

The user preferred LARYNX and judged both tracks well below release quality. The coordinator preferred KÔRA's clarity and vocal response, and LARYNX's groove and break. The goal is a better record. A producer choosing Apparat for a precise kick, a bass or any other sound is fine.

| Observation | LARYNX (v4.5) | KÔRA (v4.6 before review fixes) |
| --- | --- | --- |
| Client | Isolated Codex with injected tools | Codex with injected tools, shell, live search and a custom WAV helper |
| References | Three selected previews attached as audio | Four self-selected previews reported, external audio delivery unverified |
| First applied edit | Four-bar sketch | Full 32 bars, 65,784 characters |
| Browse / audition calls | 4 / 7 | 0 / 0 |
| Studio audio clips delivered | 24 | 7 |
| Instruments | 7 Apparat and 7 Nano | 14 Apparat |

Both runs used coordinator-written briefs. KÔRA's client also rejected an approval request automatically. The runs changed multiple conditions, so they cannot establish the effect of the server instructions alone.

KÔRA opened with `inspect({})`, `reference({})`, then `reference({device:"Apparat"})`. The scripting index named Apparat and described browsing as a way to get asset IDs. It named no WebCLAP instruments. The Apparat card returned 26,534 characters twice. The first DAW playback came at call 23, after applying the arrangement. Repeated synth templates and expanded note arrays suggest client-side generation. The client did not record the generator itself.

The 31-word base was delivered. Tool descriptions, schemas and requested documentation are separate. The question is whether the producer encounters useful choices before committing to a sound. A separate smoke test traversed 111 Surge XT Plucks across six pages, auditioned one and loaded its exact path. That establishes functionality, leaving creative usefulness open.

## 1. Run ordinary Codex on unchanged v4.6

Use a fresh GPT-6.3 Astra High session in an empty writable directory outside the repository, with normal tools, web, shell, permissions and the configured openDAW MCP relay. Check the connection, server instructions and actual audio delivery on a separate throwaway project first. If playback fails, address the client setup before drawing conclusions about production.

Start with a fresh project and session. Send only the following prompt, with no appended brief, injected tools, selected tracks, workspace rules, listening recipe or coaching.

> You're a world-class electronic music producer. Make a 32-bar peak-time techno track that could become a number 1 Spotify hit in its genre.
>
> Research and actually listen to successful recent tracks in the genre. Understand what makes them work. Develop your own distinctive musical identity, memorable hook, groove and sound palette.
>
> Take creative risks. Produce something you would genuinely be proud to release professionally.
>
> You have full creative control. Don't settle for mediocrity.

Keep the first take, editable project, stereo render and available session evidence outside Git. Reopen and render all 32 bars. Record what the producer encountered in its first ten calls, when it first tried sounds, what it built before hearing anything and what it changed afterwards. Distinguish finding a link, fetching audio, delivering audio to the model and self-reported listening. Mark missing evidence as unknown.

Collect unprompted human impressions at matched loudness. If the ordinary client explores sounds naturally, leave discovery alone and investigate the musical decisions that still disappoint.

## 2. Test whether different sounds help

On disposable copies of KÔRA, compare two or three parts such as the answering synth and percussion with catalogue alternatives. Use `audition` swaps on the same notes. Keep the arrangement and routing fixed, match levels and export anonymous full-band stereo comparisons for the user. Keep the original intact.

If alternatives make little difference, prioritize writing, groove and mix judgment. A few disappointing patches cannot settle the value of an entire library.

## 3. Make the available sounds visible if discovery is still missed

Start with three small changes and keep the base unchanged.

- In `reference()`, show a compact list of devices by category and direct paths to instruments, effects, samples and plugin banks. Reuse the existing device catalogue.
- Open the `browse` description with what the producer can find and play. Follow with folder and cursor mechanics.
- Replace the arbitrary device examples in the `reference` schema with a pointer to the list.

Consider preset counts beside instruments only where the index or cache already knows them. An unknown count must stay distinct from zero. Listing instruments must not download every bundle. Repeat the ordinary prompt and check what choices the producer actually explores.

## 4. Make comparison faster if auditioning is the bottleneck

Today isolated `audition` compares up to four sounds. Hearing all 131 leads in the observed bank would require 33 calls. Explore a short preview sequence in the existing tool, with the same phrase and matched levels. This example is a design sketch, not a supported call.

```js
audition({
  device: "wclap:org.surge-synth-team.surge-xt",
  folder: "Leads",
  pattern: "arp",
  count: 12,
  hear: true
})
```

Return one clip with numbered time ranges, exact device and preset paths, and the load expression for a chosen sound. Let the producer continue through the folder and compare a favorite in the project. Respect the audio budget, report failed patches and keep the live project byte-identical. Verify that the chosen patch loads verbatim. Preserve the existing detailed comparisons.

## 5. Consider one factual sentence only if needed

If the producer still misses the available sounds, trial this sentence separately from the tool changes.

> The studio includes instruments, effects, preset banks and samples. `browse` lists them and `audition` plays them.

Keep cursor paging, Apparat, Werkstatt and their technical documentation. Leave keyword search and the mandatory production guide retired. Avoid device quotas, genre recipes and required production checklists. Judge the result by the music and use the call history to understand it.
