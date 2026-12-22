# Recording bench command logs with `synctl watch`

`runtime/nr synctl watch <site> --out FILE` records timestamped Node-RED `/comms` `debug` messages (default: `NHD raw replies`) for ADR 0024 bench passes without editing any committed flow file or polluting Node-RED Project git history.

## What to remember

- **Wait for `{"auth": "ok"}` before subscribing on `/comms`.** In Node-RED 4.0.9 (`@node-red/editor-api/lib/editor/comms.js`), `handleAuthPacket` validates the token asynchronously via Promises while `pendingAuth` is still `true`. Sending `{"subscribe": "debug"}` back-to-back before `{"auth": "ok"}` arrives risks dropping the subscription. In unauthenticated local `editorUrl` mode (`api.token == ""`), skip the `{"auth": ...}` packet and send `{"subscribe": "debug"}` directly.
- **Toggle `DEBUG_RAW` on the live flows, not by deploying from disk.** Reusing `apply_tab_env(live, {"DEBUG_RAW": True}, check_device_addrs=False)` modifies only `DEBUG_RAW` on `type: "tab"` nodes already on the controller, leaving unrelated tabs and env vars alone. When `DEBUG_RAW` is already `"true"` on every tab that defines it, skip both deploy and restore.
- **Back up `pre-watch`, do not commit, and mask signals during restore.** `watch` writes a `pre-watch` backup (without touching `last-deploy.json`) and never calls project `stage`/`commit`, so a watch session leaves zero throwaway commits. Mask `SIGINT`/`SIGTERM` while restoring so a second Ctrl-C cannot strand `DEBUG_RAW: true` on the controller; if restore fails, exit `4` (`EXIT_UNVERIFIED`) with the backup path and `synctl rollback --backup` command.
- **Keep `tools/synctl.py` stdlib-only.** `_CommsClient` uses a small RFC 6455 WebSocket client (`ws://` and `wss://` with self-signed cert allowed, matching `_opener()`) and buffers bytes until a full frame arrives before consuming `self.buf`, preventing mid-frame desync on short poll timeouts.
- **Debug topic format.** Node-RED publishes `{"topic": "debug", "data": {"id", "z", "name", "topic", "msg", ...}}` on `/comms` (single dict or array). Flatten newlines in string payloads so each event stays one line in `--out FILE`.
- **Testing against a scratch container.** Run with a dedicated `NR_CONTAINER` and `NR_PORT`, point `nodeRed.editorUrl` at `http://127.0.0.1:<port>`, and verify both `--duration` and `SIGINT` restore `DEBUG_RAW` back to `"false"`.
