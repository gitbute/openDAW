# @opendaw/mcp-relay

The local relay connects an MCP client to the live project in [openDAW](https://opendaw.studio). The client starts the relay over standard I/O. The studio connects to it at `ws://127.0.0.1:8790`. Tool results, including requested audio and images, go to the client.

## Connect

1. Open the project, choose **openDAW → Connect Agent → Local Relay** and click **Connect**. The studio retries while waiting for the relay.
2. Register the relay once for your client. For [Codex CLI](https://developers.openai.com/codex/mcp), run

   ```sh
   codex mcp add opendaw-local -- npx -y @opendaw/mcp-relay
   ```

   For Claude Code, run

   ```sh
   claude mcp add -s user opendaw-local -- npx -y @opendaw/mcp-relay
   ```

3. Start a new client session. In Codex, check `/mcp` for `opendaw-local`. A solo project exposes eight tools. A shared room also exposes `chat`. Call `inspect_project` to confirm the connected project.

Both relays ship the solo workflow and tool definitions. A client can initialize and list tools before Studio connects. Calls need the live project. When switching rooms, refresh the client’s tool list or restart the session if it caches tools. The local relay signals tool-list changes automatically. The hosted relay returns the current list on request. If the Studio and relay report different manifest versions, update both, reconnect Studio and restart the client.

Only one Studio can connect to a local relay at a time. `OPENDAW_MCP_PORT` changes the relay's listening port. The Studio also offers a hosted connection under **Connect Agent**.

## odPlugs

Use `browse_library({kind:"instrument",source:"odplug"})` or select `audio-effect` or `midi-effect`. The list combines installed devices and community listings. Install a missing plugin in the Studio device browser first. Browse again to get its playable sound. The agent uses the plugin's schema fields and leaves installation and plugin script extensions to Studio.

For an installed instrument with a bank, pass its exact ID to `browse_library({kind:"preset",device:id})`. Use a returned folder with `preview_sounds({bank:{device:id,folder},pattern:"quarters"})`. Pass a candidate's sound to `openDAW.addSound` or compare it on an existing track. Use `browse_library({controls:[id]})` for paths and `inspect_project({focus,controls:[path]})` for current values. In an edit, `await openDAW.add(id, unit)` inserts an installed effect.

## Compare and keep a change

1. Find a track ID with `inspect_project`. Use `browse_library` to find a device and its exact preset paths. Read the selected device’s controls in the library and use `inspect_project` with `focus` to check actual values. The `edit_project` description includes the scripting example.
2. Try patches on one phrase with `preview_sounds`. Pass up to three returned sounds and the track ID to `compare_project_changes` for up to eight bars, numbered from 1 with both ends included. You can also compare scripts. The current mix and alternatives are measured on copies.
3. Keep the original by doing nothing. To keep an eligible change, send `edit_project` its `candidateId`, `apply:true` and a fresh `editId`. Review any listed losses before accepting them. A candidate expires and becomes invalid on disconnect or project switch. Repeat the comparison if it goes stale.
4. Check the result with `analyze_mix` or listen with `render_audio_clip`. Use `test_effect` for calibrated signals.

Only `edit_project` with `apply:true` changes the project. Each applied edit is one undo step. Reuse the same edit ID and arguments for an identical retry after a lost response. A direct script dry run with `apply:false` reserves no candidate. Old tool names including `audition` still work for existing callers and stay out of the advertised list. Review any client permission rules that depend on tool names.

## Client workspace

For a session confined to the DAW, start the client in an empty working directory outside the source tree. Give it the brief and access to the openDAW tools. Configure any requested external research, reference playback or feedback separately in the client. Keep temporary downloads in the working directory. The DAW's `reference` audio argument accepts an imported sample ID. It cannot fetch a URL or read a client file path.

## Media in Codex

A tool result can contain text, multiple audio clips and images. In a Codex execution cell with `text`, `audio` and `image` helpers, forward each block in order. The loop below takes the MCP call result as `result`.

```js
for (const block of result.content) {
    if (block.type === "text") text(block.text)
    if (block.type === "audio") audio(block)
    if (block.type === "image") image(block)
}
```

To check delivery, call `render_audio_clip` on a short audible range with a different imported sample as `reference`. Confirm that the client receives the text and plays **both** WAV clips in order, project first. Request a plot with `analyze_mix` and `views:["spectrum"]` and check that the image appears. Relay logs count blocks sent. They cannot confirm that the client decoded them or that the model received them.

Clips are 16-bit mono WAV at 24 kHz. They omit stereo width and frequencies above about 11 kHz. For text-only results, omit `views` in `analyze_mix` and leave `audio` false in `preview_sounds` and `compare_project_changes`. Omit optional plots too.
