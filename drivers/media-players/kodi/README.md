# Kodi Control Driver

Back to [Control drivers](../../README.md) and [README](../../../README.md).

- **Category:** `media-players`
- **Flow:** `kodi.json` (`Driver version: 1.0.0`, node-ID prefix `drv_kodi_`)
- **Transport:** WebSocket `:9090` (`ws://<ip>:9090/jsonrpc`, JSON-RPC 2.0)
- **API document:** External Kodi JSON-RPC WebSocket API
- **Simulator profile:** `kodi`
- **Embedded components:** `Watchdog` (`components/watchdog.json`)

## Environment Variables

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `KODI_URL` | `str` | `ws://DEVICE-IP-NOT-SET:9090/jsonrpc` | Full Kodi WebSocket URL |
| `MEDIA_TEST_PATH` | `str` | `/path/to/video.mp4` | Fallback file path for `Play Test File` / `KODI: Open File` |
| `DEBUG_RAW` | `bool` | `false` | Enable raw WebSocket frame logging on `KODI raw replies` |

In Kodi, enable remote control under *Settings > Services > Control*.

## Link Contract

- **Link in `KODI WebSocket`:** `msg.payload` = JSON-RPC request object or string (paced at `10 msg/s`; `msg._session` is cleared before sending).
- **Link in `KODI: Open File`:** `msg.file` = media path string (falls back to `MEDIA_TEST_PATH`).
- **Link in `KODI Poll Now`:** sends `Player.GetActivePlayers` and `Application.GetProperties` (`volume`, `muted`); also triggered automatically on `Player.OnPlay|Resume|Pause|Stop` notifications.
- **Link out `-> KODI State Changed`:** emits `{ topic, payload }` on `kodi.online`, `kodi.player`, `kodi.playback`, `kodi.volume`, `kodi.muted`.

## Multiple Units

To control a second Kodi player in the same Site flow, import a copy with fresh node IDs and rename the `KODI` prefix (`KODI2_URL`, `global.kodi2`, and all `KODI ...` link names).

## Testing

```bash
python3 tools/validate_flow.py --driver drivers/media-players/kodi/kodi.json
just driver-test kodi
```
