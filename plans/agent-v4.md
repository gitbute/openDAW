# V4 MCP integration

## Scope and design

The fork had 129 commits since the common ancestor, with 48,319 additions across 391 changed files. The integration brought in 295 commits from upstream/next-release through 664a2e7b9. The AI-assisted review compared the fork inventory, followed the MCP, scripting, plugin and offline render paths, and checked the merged implementation with builds and tests. It did not review every line individually.

* Remove embedded provider sessions, credentials UI, SDK dependencies and the studio-codex package. Keep Studio's music tools and external MCP transports. Keep the unfinished room chat edits outside this merge.
* Use the upstream plugin catalogue, script declarations and loaders. Preserve the fork's WebCLAP, Euclid groove, audition, analysis and scripting features. Keep user plugin execution isolated. Resolve required plugins before applying edits or materializing auditions.
* Forward cancellation from both relays to the tab. Check for cancellation and project switches before applying edits. Bound the script queue even if compilation never finishes. Preserve one transaction per edit.
* Observe offline render resources without expiring peer discovery for the whole room. Fail after eight seconds with no resource progress and report pending names. Allow ten seconds plus the audio duration, capped at 45 seconds per render. The tab has a 50-second call budget. Long jobs may need smaller ranges.
* Use upstream WASM shell builds with a shared Windows launcher. Restrict native device exports to their WASM targets to avoid duplicate symbols when linking tests on Windows.

## Verification

Production build, eight package type checks, Rust tests, 266 scripting tests and 13 hosted relay tests passed. Studio passed 1,023 tests with 53 skipped. On Node 26, set NODE_OPTIONS=--no-experimental-webstorage for the DOM suites. The WASM run had failures during overlapping builds. All 89 tests in the four affected suites passed in an isolated rerun. An isolated stdio relay accepted a call and cancellation in one write, forwarded the cancellation over WebSocket and returned 42 for the next request.

Five stock plugin parity checks reported small floating-point differences on Windows. Twenty DAWproject validations could not launch xmllint. These checks remain open.

This Windows installation has an older Rust nightly and lacks wasm-opt. For the local dev server in PowerShell use the following settings.

```powershell
$env:Path = "C:\Program Files\Git\bin;$env:Path"
$env:OPENDAW_ALLOW_UNOPTIMISED = "1"
$env:DEVICE_PANIC = "abort"
npm run dev:studio
```

## MCP redesign

In the second pass we removed the alternate task and script dispatcher. Studio advertises eight tools. Joining a shared room adds chat and leaving removes it. A client that caches discovery must refresh its tool list after switching versions. The old names are retired.

| Task | Tool |
| --- | --- |
| Project overview, mixer and routing | inspect with optional focus |
| Note grid, event list or piano roll | inspect with unit or units |
| TypeScript dry run or transaction | edit with code and apply |
| Built-in device summaries | browse with kind=device and source=stock |
| Presets, samples, plugins and scripts | browse by kind, source or query |
| API, manuals, production and analysis guides | reference with topic or device |
| Mix and stem measurements, plots and reference comparisons | analyze with fields or detail=full |
| Isolated variations and in-context swaps | audition with sound or swap |
| Listen to a mix or stems with audio input | hear |
| Calibrated effect measurements | probe |

The initial instructions cover musical intent and engineering checks. The production guide describes an iterative workflow with a flexible 16–32 bar checkpoint. Measurements and plots are available without audio input. Only hear and explicit audition requests with hear=true attach audio. A client without audio input must describe the evidence it can actually use.

Each applied edit requires a fresh editId. Repeat the exact same code and ID after a lost response. The last 64 successful receipts belong to the current project instance in this tab. Repeating an ID after undo reports the historical commit. After reload, a project switch or eviction, inspect before deciding whether to reapply. A pending plugin can finish loading after the edit has succeeded.

Project audio calls serialize. Two sandbox calls may run concurrently. Script commits have their own serialized runner. Reads need no render slot. Cancellation releases a slot even when external work is still pending. A late copy is disposed without starting another render. Each catalogue source gets three seconds to supply results. Missing sources are reported and the rest remain usable.

## Acceptance run

An isolated headless Chrome session ran Studio via Vite on loopback and connected to a temporary stdio relay. The fixture used a new browser profile, an empty project and an unavailable cloud catalogue. The smoke test performed the following checks.

1. Discover eight tools, inspect the project and retrieve the production guide.
2. Find the built-in Vaporisateur and its device card. With the soundfont index unavailable, retain the local result and report the missing source. The previous call timed out at 50 seconds. Local-only lookup completed in 5 ms and mixed lookup in about three seconds.
3. Dry-run return 42, create an instrument and a note in one transaction, replay the same ID, inspect the note and undo once. Confirm the instrument is gone.
4. Measure a bar with finite loudness, get a spectrogram and request audio. Confirm the WAV attachment, compare a muted copy, audition an isolated sound with and without audio and probe compressor dynamics.

## Further live checks

* Reconnect a fresh client to the deployed Studio. Test a user-directed musical section and compare it with the references.
* Check room presence changes and message delivery with two real participants. Reproduce the shared 280-bar project stall with one bar and loudness only. The original blocking resource is still unknown.
* Check a late peer providing a sample, cancellation during a real plugin load and a project switch while a script is running.
