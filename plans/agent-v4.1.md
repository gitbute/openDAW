# MCP debugging during production tests

Keep a call ID across HTTP, the Studio socket and tool execution. A timed-out client alone cannot distinguish a frozen tab from a queued job or an expensive render. Record progress without an extra MCP tool or extra context on successful calls.

## Reading a trace

The development relay appends one JSON object per event to `packages/server/agent-relay/data/calls.jsonl`. The directory is ignored by Git. Follow the file with `Get-Content packages/server/agent-relay/data/calls.jsonl -Tail 30 -Wait`. Match events by relay PID and call ID. Timestamps are UTC and ms is elapsed time from the relay request. Numeric RPC IDs help match clients but can repeat. The standalone stdio relay writes timings to stderr.

- A request without received means Studio has not acknowledged delivery. Check the connection and whether the tab still has an older build.
- Received without running points to dispatch or queueing. Hidden indicates browser visibility.
- Edit reports compile, execute, apply and committed where applicable. Check for a committed edit before retrying.
- Project analysis and hearing mark render and rendered. A later stall points to post-processing or response delivery.
- Check terminal events for errors, timeouts, abandonment and disconnections. A successful browse can still report an unavailable source.

The local journal includes tool names, reference topics or browse kinds, and short error summaries. It does not store request bodies, script results, chat, images or audio. Treat error text as private. The journal persists across restarts. Production HTTP deployments do not write it.

## Changes and acceptance

Use IPv4 loopback for the local MCP endpoint to avoid the Windows IPv6 connection delay. Preserve LAN URLs. Share only in-flight sample scans and release them on success, timeout or failure. Provide an MCP example in the guide and show the API lookup syntax in tool descriptions.

1. Simulate a silent Studio after a running event. Verify the timeout names the last stage and the journal omits the script and token.
2. In a clean Studio tab run the guide, stock devices, house kick, bass, pluck, clap and hat lookups concurrently. Verify the guide and all catalogs respond.
3. Use the first chapter's example in a dry run and an applied edit. Check for finite loudness and an audio attachment. Verify the edit and render stages in the journal.
4. Start a fresh producer session after refreshing Studio. Use only MCP for DAW work. If a stall recurs, capture the call ID and last stage before restarting.
