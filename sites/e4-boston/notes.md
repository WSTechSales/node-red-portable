# E4 Boston — Site Notes

- Control flow refactored from v14 following `docs/style-guide.md` v4 and `sites/e4-boston/features.md` (F1–F85).
- Endpoint aliases (`IN1_PRESENT`, `IN2_COLLAB`, `OUT1_MAIN`, `OUT2_COLLAB`, `CAMERA_USB` on `AV Room Control`) and Kodi media paths (`MEDIA_500_PATH`, `MEDIA_CONTROL_PATH` on `Kodi Control`) live in tab env vars alongside `NHD_IP`, `APO_IP`, and `KODI_URL` (`Kodi Control`).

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
| NHD | `matrix set ${IN1_PRESENT} ${OUT1_MAIN}` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Presentation / Wake; defaults `IN1-PRESENT OUT1-MAIN`) |
| NHD | `matrix set ${IN2_COLLAB} ${OUT1_MAIN}` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Collaboration / APO; defaults `IN2-COLLAB OUT1-MAIN`) |
| NHD | `matrix set ${IN1_PRESENT} ${OUT2_COLLAB}` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Video route (Collaboration; defaults `IN1-PRESENT OUT2-COLLAB`) |
| NHD | `matrix set null ${OUT1_MAIN}` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Clear OUT1-MAIN (Sleep) |
| NHD | `matrix set null ${OUT2_COLLAB}` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Clear OUT2-COLLAB (Sleep / APO) |
| NHD | `matrix usb set ${IN1_PRESENT} ${CAMERA_USB}` | `NetworkHD_API_v6.7.pdf` Sec 6.4 | NHD-USB-TRX endpoint pairing noted in `docs/style-guide.md` quirks (defaults `IN1-PRESENT CameraUSB`) |
| NHD | `config set device cec onetouchplay ${OUT1_MAIN}` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display on (Wake / APO); parser sets `nhd.displayPower.<rx> = "on"` |
| NHD | `config set device cec standby ${OUT1_MAIN}` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display off (Sleep); parser sets `nhd.displayPower.<rx> = "standby"` |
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
| KODI | `Player.Open` (`{"item":{"file":$env("MEDIA_500_PATH")}}` / `MEDIA_CONTROL_PATH`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Direct media file playback (`id: 1`, defaults `/var/home/ryan/Videos/500.mp4`, `Control.mp4`) |
| KODI | `GUI.ShowNotification` (`{"title":"Node-RED","message":"Hello from WyreStorm"}`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Test notification inject (`id: 1`) |
| KODI | `Player.GetActivePlayers` | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Startup/30 s poll + re-poll on playback event (`id: "poll_players"`) |
| KODI | `Application.GetProperties` (`{"properties":["volume","muted"]}`) | Kodi JSON-RPC WebSocket API (`:9090/jsonrpc`) | Startup/30 s poll + re-poll on playback event (`id: "poll_app"`) |

## Validator Status

`tools/validate_flow.py --panel` reports `0` errors and `0` warnings (`APO Poll Now` is wired from `Camera Expect → confirm` Output 2 `Timed out`, and all embedded `hold-press`, `expect-confirm`, and `watchdog` `1.0.0` subflows pass drift verification).

## v4 Refactoring Summary (from v14)

- Embedded `components/hold-press.json`, `components/expect-confirm.json`, and `components/watchdog.json` (`1.0.0`) inside `flows/e4-boston.json`.
- Replaced all 4 legacy multi-node hold/repeat button timing sets (`BTN1-6` APO, `BTN2-5` Volume Up, `BTN2-6` Volume Down, `BTN2-7` Manual/Preset 1, and Kodi `Select`) with `Hold-press` instances; removed all flow context (`flow.*Press`, `flow.homeFeedbackHeld`, `flow.cameraFeedbackHeld`).
- Replaced feedback hold triggers on Home and Camera with one `Expect → confirm` instance each (`8000` ms default, Wake `15000` ms, APO reboot `80000` ms via `msg.delay`), fed from `To expect/confirm state` and routing `Timed out` Output 2 to `-> NHD Poll Now` / `-> APO Poll Now`.
- Added 60 s `Watchdog` instances in each device's connection group (`NHD`, `APO`, `Kodi`), with socket disconnect filters on connection status nodes and offline fan-out dropping inactive buttons on offline devices to `"1"`.
- Moved endpoint aliases (`IN1_PRESENT`, `IN2_COLLAB`, `OUT1_MAIN`, `OUT2_COLLAB`, `CAMERA_USB`) and Kodi file paths (`MEDIA_500_PATH`, `MEDIA_CONTROL_PATH`) into tab env vars with zero literal leftovers in commands, switches, or JSONata.
- Split the five longest status JSONata expressions (`Home: Presentation Mode status`, `Home: Collaboration Mode status`, `Home: APO status`, `Home: Power status`, `Camera: Manual status`) into named derivation and formatting steps.
- Disabled all 13 `debug` nodes (`active: false`), added complete `Link contract` sections to every tab's `info` text, and fixed truncated node/topic names (`Collaboration Mode TP`, `KODI: Play 500`, `KODI: Play Control`).
- Applied Ryan's 14:20 fixes: added `Clear WS session` (`delete msg._session`) before `Pace (10 msg/s)` on Kodi (F41), added `Left NORMAL?` -> `Reset apo.preset` feeding `Only real changes` on APO (F61), tracked `nhd.displayPower.<rx>` from CEC mirrors (`F16`), and updated `Room awake?` (`BTN1-5`) to require both `nhd.displayPower[OUT1_MAIN] = "on"` AND `nhd.routes[OUT1_MAIN] != "null"`.
- Earlier streamlining carried forward: resolved all 3 group overlaps, removed unused global `websocket-client`, removed duplicate APO groups on `AV Room Control`, removed duplicate Wake/Sleep link outs, enabled 3 s startup feedback refresh (`onceDelay: "3"`).

## Open Items

- Confirm all items in the Hardware checklist for Ryan below on the physical E4 Boston rack (`NHD_IP`, `APO_IP`, `KODI_URL` configured in tab env vars before import/deploy).
- Consider moving the manual test `Show global.*` / device `Poll Now` injects or enabling selected debug nodes temporarily during commissioning, then disabling all debug nodes before handoff.

## Hardware checklist for Ryan

1. **APO 2.5 s pacing + reboot window:** Deploy the flow with real `APO_IP`, let a 30 s poll run, and press `BTN2-1`..`BTN2-4` and hold `BTN2-5`/`BTN2-6` (`Volume Up`/`Down`) right while polling is active to confirm `Poll pace 2.5s` and `Pace (1 msg/s)` execute every step without dropped replies. Then hold `BTN1-6` (`APO`) for >= 600 ms (`APO with Reboot`), start a stopwatch when `REBOOT` sends, and time how long `APO-VX20-UCv2` takes to reconnect and respond cleanly to `SET SW GUIDE OUT1` + `SET SHOWOSD GUIDE ON` + `SET BYOD_EN ON`; adjust `Wait 60s for the bar to reboot` and `APO hold delay 80s` (`msg.delay`) if boot time exceeds 60 s. Also check whether `Wake` (`15000` ms timeout on `Expect Wake` / `Expect camera: Wake`) feels right or can drop to `8000` ms now that Wake no longer reboots the bar.
2. **Kodi media paths on the real player:** Confirm `/var/home/ryan/Videos/500.mp4` (`MEDIA_500_PATH`) and `/var/home/ryan/Videos/Control.mp4` (`MEDIA_CONTROL_PATH`) exist on the Kodi machine and *Settings > Services > Control* allows WebSocket access on `:9090`. Tap `500` and `Control` on the Kodi touch panel page and verify both files start playing cleanly (updating `MEDIA_500_PATH` / `MEDIA_CONTROL_PATH` in `Kodi Control` tab properties if paths differ).
3. **Watchdog (unplug one device):** Let polling run for at least 5 s and check in the editor that `NHD Watchdog`, `APO Watchdog`, and `KODI Watchdog` show green `online`. Unplug the Ethernet cable from one device (or stop its service without closing TCP cleanly so half-open silence occurs), wait up to 60 s, and confirm `<prefix>.online` changes to `false` and that device's touch panel buttons drop to inactive status `"1"`. Plug the cable back in and verify the next poll response flips `<prefix>.online` back to `true` and restores the panel button states.
4. **Hold-press feel (`600` ms threshold and `1` s volume repeat):** On the touch panel, tap (< 600 ms) `BTN1-6` (`APO`), `BTN2-7` (`Manual`), and Kodi `Select`, then hold each (>= 600 ms) to trigger `APO with Reboot`, `Preset 1`, and `Context`; confirm 600 ms separates intentional taps from holds comfortably. Hold `BTN2-5` (`Volume Up`) and `BTN2-6` (`Volume Down`) for ~4 s and confirm steady 1 s volume steps that stop immediately on release, then hold continuously past 10 s and confirm stepping stops automatically at `MAX_MS = 10000`.
5. **14:20 fixes (`F41`, `F61`, and `Room awake?`):**
   - **F41 (Kodi poll after notification):** Start playback on Kodi (via panel or remote) so `Player.OnPlay` fires, then inspect `global.kodi` (or the `KODI global state` debug) to confirm `kodi.player`, `kodi.volume`, and `kodi.muted` update immediately rather than waiting for the 30 s timer.
   - **F61 (APO preset after leaving NORMAL):** Hold `BTN2-7` (`Preset 1`, lights `"3"`), tap `BTN2-3` (`Gallery`, lights `"2"`), tap `BTN2-7` (`Manual`, lights `"2"`), then hold `BTN2-7` again (`Preset 1`) and confirm `BTN2-7` lights status `"3"` cleanly without needing another preset first.
   - **Room awake? (`BTN1-5`):** Put the room to `Sleep` (`BTN1-4`, confirms TV turns off via CEC `standby`), tap `BTN1-5` and confirm `Wake` runs (TV powers on via CEC `onetouchplay` and `IN1-PRESENT` routes to `OUT1-MAIN`), then tap `BTN1-5` again and confirm `Sleep` runs (both `nhd.displayPower.out1-main = "on"` and `nhd.routes.out1-main != "null"` held). Finally test after redeploying Node-RED while a source is already routed (`displayPower` unknown) or with the TV manually off: verify `BTN1-5` safely runs `Wake` first (`onetouchplay`) instead of turning the room off.
