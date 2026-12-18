# WebCLAP catalog and parameter handling

## Design

Use the studio's plugin descriptions for both agent search and reference. Keep the studio's fallback for older catalogs and its description for single-plugin bundles. Preserve playing instructions missing from the catalog, including OpenRB note maps and pattern defaults.

## Plan

Merge upstream next-release. Share feature filtering between the browser and the agent. Use the engine's parameter types and one visibility check for live and inspected parameters. Share the CLAP text conversion calls while preserving the inspector's shorter input limit, trimming and missing-value behavior.

## Acceptance

Search a two-plugin bundle for a term found only in one description. Verify just that plugin matches and its sibling's reference card contains only its own description. Check that panel metadata stays hidden. Run the real plugin conversion and preset tests, agent catalog and listening tests, affected package checks and Rust engine tests.
