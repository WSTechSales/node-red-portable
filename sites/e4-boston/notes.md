# E4 Boston — Site Notes

Streamlined rebuild of `sites/e4-boston/source/E4 Boston v14.json` following `docs/style-guide.md` and `sites/e4-boston/features.md` (F1–F85).

## Devices

| Device / Tab | Prefix | Tab env var | Placeholder | Port / Protocol | API document |
| --- | --- | --- | --- | --- | --- |
| NetworkHD NHD-CTL-PROv2 (`NHD-CTL-PROv2 Control`) | `NHD` | `NHD_IP` | `NHD-IP-NOT-SET` | TCP 23 (Telnet) | `api/NetworkHD_API_v6.7.pdf` |
| APO-VX20-UCv2 Video Bar (`APO-VX20-UCv2 Control`) | `APO` | `APO_IP` | `APO-IP-NOT-SET` | TCP 23 (Telnet) | `api/APO-VX20-UC_v2_API_1.1.pdf` |
| Kodi Media Player (`Kodi Control`) | `KODI` | `KODI_URL` | `ws://DEVICE-IP-NOT-SET:9090/jsonrpc` | TCP 9090 (WebSocket JSON-RPC) | External Kodi JSON-RPC WebSocket API (no PDF in `api/`) |

## Panels

- Touch panel `tpId: "1"` (`sites/e4-boston/panels/e4-boston.json`), 23 paths (`buttonType: "Button"`, `eventType: "push_release"`).
- Home (`BTN1-1`..`BTN1-6`) and Camera/Volume (`BTN2-1`..`BTN2-7`) live on `AV Room Control`. Feedback lights `BTN1-1`, `BTN1-2`, `BTN1-5`, `BTN1-6` (statuses `1`, `2`) and `BTN2-1`..`BTN2-4` (`1`, `2`) and `BTN2-7` (`1`, `2`, `3`).
- Kodi controls (`Up`, `Down`, `Left`, `Right`, `Select`, `Context`, `Back`, `OSD`, `500`, `Control`) live on `Kodi Control`.

## Commands

| Device | Exact command / request | API document & section | Notes |
| --- | --- | --- | --- |
| NHD | `matrix set IN1-PRESENT OUT1-MAIN` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Presentation / Wake) |
| NHD | `matrix set IN2-COLLAB OUT1-MAIN` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Collaboration / APO) |
| NHD | `matrix set IN1-PRESENT OUT2-COLLAB` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Collaboration) |
| NHD | `matrix set null OUT1-MAIN` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Clear OUT1-MAIN (Sleep) |
| NHD | `matrix set null OUT2-COLLAB` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Clear OUT2-COLLAB (Sleep / APO) |
| NHD | `matrix usb set IN1-PRESENT CameraUSB` | `NetworkHD_API_v6.7.pdf` Sec 6.4 | NHD-USB-TRX endpoint pairing noted in `docs/style-guide.md` quirks |
| NHD | `config set device cec onetouchplay OUT1-MAIN` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display on (Wake / APO) |
| NHD | `config set device cec standby OUT1-MAIN` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display off (Sleep) |
| NHD | `config set device info video_source_switch=hdmi IN1-PRESENT` | `NetworkHD_API_v6.7.pdf` Sec 7.1 | Lowercase `=` syntax per `docs/style-guide.md` quirks; no query cmd |
| NHD | `config set device info video_source_switch=usb-c IN1-PRESENT` | `NetworkHD_API_v6.7.pdf` Sec 7.1 | Lowercase `=` syntax per `docs/style-guide.md` quirks |
| NHD | `matrix video get OUT1-MAIN OUT2-COLLAB` | `NetworkHD_API_v6.7.pdf` Sec 13.3 | Startup/30 s poll |
| NHD | `matrix usb get CameraUSB` | `NetworkHD_API_v6.7.pdf` Sec 13.3 | Startup/30 s poll |
| NHD | `config get devicelist` | `NetworkHD_API_v6.7.pdf` Sec 13.1 | Startup/30 s poll |
| APO | `SET CAMERA_MODE NORMAL\|AUTO_FRAMING\|SPEAKER_TRACKING\|PRESENTER_TRACKING\|INDIVIDUALS_GALLERY` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 6.1 | Camera framing mode |
| APO | `GET CAMERA_MODE` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 6.2 | Startup/30 s poll |
| APO | `SET CAMERA_PRESET_LOAD 1`..`4` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 6.11 | Chained after `SET CAMERA_MODE NORMAL` |
| APO | `SET AUDOUT_VOLUME INC\|DEC` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.5 | Volume step; BTN2-5/6 repeat 1 s while held (10 s cap) |
| APO | `GET AUDOUT_VOLUME` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.6 | Startup/30 s poll |
| APO | `SET AUDOUT_TYPE SPEAKER\|HDMI_PRIORITY\|ALL` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.3 | Audio output routing (device tab injects) |
| APO | `GET AUDOUT_TYPE` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.4 | Startup/30 s poll |
| APO | `SET MIC_SRC LOCAL\|EXTEND\|AUTO` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.1 | Mic source (device tab injects) |
| APO | `GET MIC_SRC` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 5.2 | Startup/30 s poll |
| APO | `SET BYOD_EN ON\|OFF` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 4.13 | Wireless casting toggle |
| APO | `GET BYOD_EN` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 4.14 | Startup/30 s poll |
| APO | `SET SHOWOSD GUIDE ON\|OFF` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 1.10 | Guide screen OSD toggle |
| APO | `GET SHOWOSD GUIDE` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 1.11 | Startup/30 s poll |
| APO | `REBOOT` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 1.4 | BTN1-6 hold (waits 60 s before APO mode cmds) |
| APO | `GET STANDBY` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 3.6 | Startup/30 s poll; `OFF` reply maps to `ON` (`docs/style-guide.md` quirks) |
| APO | `GET VIDIN_SIG ALL` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 2.5 | Startup/30 s poll |
| APO | `GET VIDOUT_CONNECT ALL` | `APO-VX20-UC_v2_API_1.1.pdf` Sec 2.7 | Startup/30 s poll |
| APO | `SET SW GUIDE OUT1` | Undocumented in `APO-VX20-UC_v2_API_1.1.pdf` (`docs/style-guide.md` quirks) | Tested on real bar; selects internal Guide screen for OUT1 |
| APO | `SET SW IN1 OUT1` | Undocumented in `APO-VX20-UC_v2_API_1.1.pdf` (`docs/style-guide.md` quirks) | Selects IN1 for OUT1 in Collaboration mode |
| APO | `GET SW OUT1` | Undocumented in `APO-VX20-UC_v2_API_1.1.pdf` (`docs/style-guide.md` quirks) | Startup/30 s poll |
| KODI | `Input.Up`, `Input.Down`, `Input.Left`, `Input.Right`, `Input.Select`, `Input.ContextMenu`, `Input.Back`, `Input.ShowOSD` | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | UI navigation & menu commands (`id: 1`) |
| KODI | `Player.Open` (`{"item":{"file":"/var/home/ryan/Videos/500.mp4"}}`, `Control.mp4`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Direct media file playback (`id: 1`) |
| KODI | `GUI.ShowNotification` (`{"title":"Node-RED","message":"Hello from WyreStorm"}`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Test notification inject (`id: 1`) |
| KODI | `Player.GetActivePlayers` | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Startup/30 s poll + re-poll on playback event (`id: "poll_players"`) |
| KODI | `Application.GetProperties` (`{"properties":["volume","muted"]}`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Startup/30 s poll + re-poll on playback event (`id: "poll_app"`) |

## Validator Warnings

`tools/validate_flow.py` reports 0 errors and 1 expected warning:

- `WARN [APO-VX20-UCv2 Control] APO Poll Now (6f747091a51e3b1e): link in is not referenced by any link out/call` — Every device tab follows `docs/style-guide.md` by including a `<PREFIX> Poll Now` `link in` node inside `<PREFIX> Polling (re-sync)` for external re-sync triggers, even though APO has no unsolicited change notifications wired back to re-poll it (unlike NHD and Kodi). Kept intentionally per style guide.

## Streamlining Summary (from v14)

- Fixed all 3 group overlaps (`NHD`: `Camera USB (CameraUSB)`, `OUT1-MAIN Display Power (CEC)`, `Route to OUT2-COLLAB`; `Kodi`: `Test Notification`, `Play Media File`) with >=30 px gaps.
- Removed unused global `websocket-client` config node (`ef52382f8d69a31a`).
- Removed the 3 duplicate APO command groups (`Camera Mode (APO)`, `Speaker Volume (APO)`, `Camera Preset (APO)`, 24 nodes) from `AV Room Control` and wired BTN2 link outs to 8 `e4_`-prefixed `link in` nodes inside `APO-VX20-UCv2 Control`.
- Removed duplicate `Mode: Wake` / `Mode: Sleep` link-out nodes in `Touch Panel: Home (BTN1)` and wired `Room awake?` directly to the main mode link outs.
- Removed unused `APO State Changed (Home feedback)` link in and trimmed `Mode or power changed?` to `^nhd\.routes\.(out1-main|out2-collab)$`, matching what the Home button expressions actually read.
- Simplified the 4 non-Manual camera status JSONata expressions to check `expectCamera` / `global.apo.cameraMode` directly without the redundant `PRESET1` branch.
- Enabled 3 s deploy startup recompute (`once: true`, `onceDelay: "3"`) on `Refresh Home feedback` and `Refresh camera feedback` per `docs/style-guide.md`.
- Standardized `ui command` node labels (`Collaboration Mode TP`, Kodi navigation/menu `... TP`) and distinct Kodi media play node labels (`KODI: Play 500`, `KODI: Play Control`), and updated stale comments on `AV Room Control`.

## Open Items (Confirm on Real Hardware)

- Verify APO pacing (`Pace (1 msg/s)` and `Poll pace 2.5s`) and `REBOOT` 60 s recovery window (`Wait 60s for the bar to reboot`, 80 s feedback hold) on physical `APO-VX20-UCv2`.
- Verify Wake feedback hold (`15000` ms) on real hardware and whether Ryan prefers reducing it to `8000` ms now that Wake no longer reboots the bar.
- Confirm whether `Room awake?` (`BTN1-5`) and Home feedback should remain NHD-route-only (`global.nhd.routes.out1-main`) or re-introduce `global.apo.power`.
- Confirm real Kodi instance hosts `/var/home/ryan/Videos/500.mp4` and `Control.mp4` and responds cleanly over `:9090/jsonrpc`.

## Known v14 Defects Kept in the Rebuild (found by `test.sh`; decision for Ryan)

- **Kodi `Poll Now` after a notification is silently dropped (F41).** `Player.On*` notifications reach `Route by keyword` with `msg._session` set by the `websocket in` node; the Poll Now commands inherit it, and `websocket out` then calls `reply()` instead of `broadcast()`, which only works for server-mode listeners. The periodic 30 s poll (no `_session`) works. Fix: delete `msg._session` before `KODI: Player.GetActivePlayers`. Not applied because v14 behaves the same.
- **Same preset number is swallowed after leaving NORMAL (F61).** `Store apo.cameraMode` resets `global.apo.preset` to `"none"` outside the `Only real changes` filter, so after Gallery -> Normal the device reply `CAMERA_PRESET_LOAD 1` is filtered as unchanged and BTN2-7 shows Manual (2) instead of Preset 1 (3) until a different preset is reported. Same in v14.
