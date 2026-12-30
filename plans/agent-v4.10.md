# Agent 4.10 · Producer baseline

[4.9](agent-v4.9.md) fixed library access and routing. UNDERTOW and FORKTONGUE still chose the same lead and a similar rhythm. Both proposed balance changes in FORKTONGUE raised the lead and lowered the bass. The unchanged mix was available, but the producer never isolated that decision.

## Keep the surface stable

- Keep the eight solo tools, their input schemas, one writer and the existing comparison and undo behavior. The old documentation and audition calls remain unlisted for older clients.
- Keep production guidance in [AgentInstructions.ts](../packages/app/studio/src/agent/AgentInstructions.ts). The 324 words cover research, contrasting musical ideas, removal tests, bass audibility, routing and checking the final balance. The scripting example uses a placeholder for a previewed sound. It previously named one plugin and preset.
- Studio and the offline manifest test now build the tool list through [AgentToolboxes.create](../packages/app/studio/src/agent/AgentToolboxes.ts). Regenerate both relay snapshots after a deliberate change with `npm run test -w @opendaw/app-studio -- src/agent/AgentManifest.test.ts -u`. Review both diffs. Ship matching Studio and relay versions together.

## Checks

Studio type checking, 1,098 active Studio tests and 21 relay tests passed. Studio skipped 53 tests. After final wording edits, the focused manifest, session and script tests and both relay suites passed again. The two packaged manifests match byte for byte.

In a disposable Chrome project exercise all eight tools. Check the live manifest, grouped bass routing, a filtered return, sidechain, pair analysis and effect measurement. Compare the same bass fader at ±2 dB against the original. Expect three audio clips and no live edit. Apply a separate EQ bypass candidate and undo it. The original project checksum must return.

## Next music trial

Use the unchanged brief in a fresh client. Look for competing musical ideas over one backing, a comparison isolating the foreground level, and a stem check after the last balance change. Judge the stereo result against FORKTONGUE at matched loudness. The software checks alone cannot establish musical improvement.
