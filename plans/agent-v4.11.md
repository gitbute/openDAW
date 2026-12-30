# Agent v4.11 · odPlugs

Merge upstream next-release at `ebe67a511` into `agent/v4`. Keep the eight solo MCP tools, the fork’s edit receipts and recorded candidates, and upstream’s plugin installation boundary. Ship the same manifest with both relays.

## Design

- Discover installed instruments and effects under `source:"odplug"`. Deduplicate community listings by manifest ID and keep installed devices available when the community index fails. Installation stays in Studio. Older projects retain access to hidden WebCLAP builds.
- Pass `odplug:<manifest id>` through browsing, isolated previews, scripted adds and replacements, project comparisons and inspection. Resolve a native preset by its complete group and name. Send the selected preset and its keep list to the worker, then apply parameter overrides.
- Use the existing schema facade for controls in the agent. Keep optional third-party script extensions out of the agent worker. Bind a compared change to the loaded modules for the project and proposed instruments so a package change invalidates it.

## Acceptance

Check the merged engine, scripting and Studio packages, both relay manifests and the Rust suite. Cover hidden builds, offline listing, folder navigation, parameter overrides and preserving note tracks and effects on replacement. In an isolated Chrome project, install Helm through Studio, preview two bank patches, apply one and read back the attack. Compare another on the same track, check live bytes, commit by ID, render and undo. Preview Ro Mono 303 through DUX and check that a retained effect survives the instrument swap. Reload Helm after a second comparison and verify that committing the old candidate fails without modifying the project.
