# Hosted openDAW MCP relay

Deploy `manifest.json` alongside `relay.js`. The manifest ships with the release and describes the eight solo tools and their workflow. Start the service with `npm start`. Keep `data/` private and persistent for token hashes and expiration times.

In Studio, choose **Connect Agent** and use **Copy Command** to register the hosted connection with your MCP client. Start a fresh session and call `inspect_project` to verify the active project.

With a valid token, a client can initialize and list tools while Studio is offline. Calls require a live connection. The live Studio supplies the current tool list, including `chat` only in a shared room. After joining or leaving a room, request the tool list again or restart clients that cache it. The hosted HTTP relay does not send tool-list notifications.

If the Studio and relay report different manifest versions, update them together, reconnect Studio and restart the client. Older Studios without a manifest version retain their original tool list while connected. Credentials stay valid across service restarts. Old room instructions and tool lists are discarded when loading token records.
