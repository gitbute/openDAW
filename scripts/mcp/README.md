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

3. Start a new client session. In Codex, check `/mcp` for `opendaw-local`. A solo project exposes eight tools. A shared room also exposes `chat`. Call `inspect` to confirm the connected project.

The studio sends its current tools on connection. The relay can reuse the last studio instructions at startup. If instructions are stale, reconnect the studio and start a fresh client session. Only one studio can connect to a local relay at a time. `OPENDAW_MCP_PORT` changes the relay's listening port. The studio also offers a hosted connection under **Connect Agent**.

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

To check delivery, call `hear` on a short audible range with a different imported sample as `reference`. Confirm that the client receives the text and plays **both** WAV clips in order, project first. Request a plot with `analyze` and `views:["spectrum"]` and check that the image appears. Relay logs count blocks sent. They cannot confirm that the client decoded them or that the model received them.

Clips are 16-bit mono WAV at 24 kHz. They omit stereo width and frequencies above about 11 kHz. For text-only analysis, call `analyze` without `views`. For text-only previews, omit `views` and leave `hear` false in `audition`.
