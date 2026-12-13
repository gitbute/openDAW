# Reference listening and sound selection

The first chart test after V4.2 heard its own output but moved on after a stalled reference preview. One slow sample library could also hide the other libraries. The producer needs a way to recover in both cases.

## Design

Keep eight solo tools. Put the decision to pause in the initial instructions, the production guide and the edit description. Let the client handle external media. It can ask for one YouTube link, then request an excerpt or an explicit waiver if that link fails. The studio cannot verify playback of external audio. Keep room for free composition and clients with no audio input.

Scan requested sample providers independently and report which ones time out. Deduplicate cached samples by ID. Search a selected WebCLAP device's full preset names and pass the returned device and preset directly to audition. Mark failed batches as MCP errors when every variation fails, preserving per-variation details and partial results.

## Acceptance

1. Simulate a stalled user library. Stock search skips the slow source, while a general search reports it and returns stock hits. Check retries, cached duplicates and community attribution.
2. Search beyond a device card's preview. In a clean Studio session search for stock kicks and Surge XT leads. Audition a kick and two leads on matching notes with audio and spectrum views. Confirm a missing sample reports an MCP error and the next valid call succeeds.
3. In a fresh audio-capable session give a chart brief. With no playable reference, verify the agent asks for one link and waits before editing. Supply a playable link. Check the transcript for audio, timestamped observations, competing sounds, useful group routing, plots and listening after the last edit. Check the musical result separately.
