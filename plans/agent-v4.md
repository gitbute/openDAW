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

## Live acceptance still pending

1. Start the updated server and connect a fresh Studio tab. Use a disposable project. Check tool discovery, inspect notes, add one instrument and a bar of notes via run_script, listen to a sound and a one-bar mix, and undo the edit in one step.
2. On the shared 280-bar project, render one bar with loudness only. Record the elapsed time, returned error, browser console and relay timings. The original blocking resource remains unconfirmed.
3. Use an unavailable sample in a test room. Check the error names the resource, a subsequent return 42 works and a peer joining later can provide the sample.
4. Cancel queued and running calls, change projects during a script and verify that no late edits land. Check long mixes in smaller sections and confirm partial failures leave the next request usable.
