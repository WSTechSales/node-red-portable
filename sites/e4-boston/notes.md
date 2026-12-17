# E4 Boston — Site Notes

- Control flow refactored from v14 following `docs/style-guide.md` v4 and `sites/e4-boston/features.md` (F1–F90).
- NHD endpoint aliases are no longer env vars. They are set on the endpoints in NetworkHD Console, follow the convention `IN<n>...` (input, TX hostname), `OUT<n>...` (output, RX hostname), `USB<n>...` (USB endpoint; TX, RX or TRX), and are discovered by the NHD tab with `config get name` (on connect, 0.5 s after deploy and every 5 min). The room tab refers to endpoints by number only. Tab env vars: `NHD_IP`, `NHD_INPUTS` (`2`), `NHD_OUTPUTS` (`2`) on `NHD-CTL-PROv2 Control`; `APO_IP` on `APO-VX20-UCv2 Control`; `KODI_URL`, `MEDIA_500_PATH`, `MEDIA_CONTROL_PATH` on `Kodi Control`; and `DEBUG_RAW` (`bool`, default `false`) on all three device tabs, which gates that tab's `<PREFIX> raw replies` debug through a `DEBUG_RAW enabled?` switch (the debug node itself is active).
- **E4 endpoint numbers** (aliases as they must be set on the NetworkHD endpoints; see the hardware checklist): `IN1` = `IN1-PRESENT` (NHD-510-TX presenter laptop), `IN2` = `IN2-COLLAB` (NHD-500-TXv2, APO HDMI out), `OUT1` = `OUT1-MAIN` (NHD-500-RXv2 main display), `OUT2` = `OUT2-COLLAB` (NHD-500-RXv2 into the APO), `USB1` = `USB1-Camera` (NHD-USB-TRX at the APO; **currently still named `CameraUSB` on the hardware**, see checklist item 6).
- `global.nhd` holds `endpoints` (`{inputs:{"1":"IN1-PRESENT",...}, outputs, usb}`), `ids` (lowercase alias → `in1` / `out1` / `usb1`), `problems` (plain-text list), and the parsed state by number (`routes.out1 = "in1"`, `routes.usb1`, `displayPower.out1`, `inputPort.in1`, `endpointsOnline`). Discovery problems and unknown endpoint numbers show on the one always-active debug node `NHD problems` (red status on the NHD tab).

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
| NHD | `config get name` | `NetworkHD_API_v6.7.pdf` Sec 13.2 | Discovery (on connect, 0.5 s after deploy, every 5 min): one `<hostname>'s alias is <alias\|null>` line per saved endpoint, including offline ones |
| NHD | `matrix set <in alias> <out alias>` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Numbered route (`msg.input`, `msg.output`). E4: IN1 -> OUT1 (Presentation / Wake), IN2 -> OUT1 (Collaboration / APO), IN1 -> OUT2 (Collaboration) |
| NHD | `matrix set null <out alias>` | `NetworkHD_API_v6.7.pdf` Sec 6.1 | Numbered clear (`msg.output`). E4: OUT1 (Sleep), OUT2 (Sleep / APO) |
| NHD | `matrix usb set <in alias> <usb alias>` | `NetworkHD_API_v6.7.pdf` Sec 6.4 | Numbered USB route (`msg.usb`, `msg.input`). E4: `matrix usb set IN1-PRESENT USB1-Camera` (NHD-USB-TRX endpoint pairing noted in `docs/style-guide.md` quirks) |
| NHD | `config set device cec onetouchplay <out alias>` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display on (Wake / APO), `msg.output`; parser sets `nhd.displayPower.out<n> = "on"` |
| NHD | `config set device cec standby <out alias>` | `NetworkHD_API_v6.7.pdf` Sec 8.1 | Display off (Sleep), `msg.output`; parser sets `nhd.displayPower.out<n> = "standby"` |
| NHD | `config set device info video_source_switch=hdmi\|usb-c <in alias>` | `NetworkHD_API_v6.7.pdf` Sec 7.1 | Lowercase `=` syntax per `docs/style-guide.md` quirks; no query cmd; NHD tab test injects (`msg.input`, `msg.source`) |
| NHD | `matrix video get <all output aliases>` | `NetworkHD_API_v6.7.pdf` Sec 13.3 | Startup/30 s poll; E4: `matrix video get OUT1-MAIN OUT2-COLLAB`; not sent while no output is discovered |
| NHD | `matrix usb get <all USB aliases>` | `NetworkHD_API_v6.7.pdf` Sec 13.3 | Startup/30 s poll; E4: `matrix usb get USB1-Camera`; not sent while no USB endpoint is discovered |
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

`tools/validate_flow.py --panel` reports `0` errors and `0` warnings (`APO Poll Now` is wired from `Camera Expect → confirm` Output 2 `Timed out`, and all embedded `hold-press`, `expect-confirm` `1.0.0` and `watchdog` `1.1.0` subflows pass drift verification).

## v4 Refactoring Summary (from v14)

- Embedded `components/hold-press.json`, `components/expect-confirm.json`, and `components/watchdog.json` (`1.0.0`) inside `flows/e4-boston.json`.
- Replaced all 4 legacy multi-node hold/repeat button timing sets (`BTN1-6` APO, `BTN2-5` Volume Up, `BTN2-6` Volume Down, `BTN2-7` Manual/Preset 1, and Kodi `Select`) with `Hold-press` instances; removed all flow context (`flow.*Press`, `flow.homeFeedbackHeld`, `flow.cameraFeedbackHeld`).
- Replaced feedback hold triggers on Home and Camera with one `Expect → confirm` instance each (`8000` ms default, Wake `15000` ms, APO reboot `80000` ms via `msg.delay`), fed from `To expect/confirm state` and routing `Timed out` Output 2 to `-> NHD Poll Now` / `-> APO Poll Now`.
- Added 60 s `Watchdog` instances in each device's connection group (`NHD`, `APO`, `Kodi`), with socket disconnect filters on connection status nodes and offline fan-out dropping inactive buttons on offline devices to `"1"`.
- Kodi file paths (`MEDIA_500_PATH`, `MEDIA_CONTROL_PATH`) are tab env vars with zero literal leftovers in commands, switches, or JSONata. Endpoint aliases first moved into room-tab env vars, and were then replaced by NHD discovery (below).
- Split the five longest status JSONata expressions (`Home: Presentation Mode status`, `Home: Collaboration Mode status`, `Home: APO status`, `Home: Power status`, `Camera: Manual status`) into named derivation and formatting steps.
- Disabled the 13 original `debug` nodes (`active: false`; the one added later, `NHD problems`, is always active), added complete `Link contract` sections to every tab's `info` text, and fixed truncated node/topic names (`Collaboration Mode TP`, `KODI: Play 500`, `KODI: Play Control`).
- Applied Ryan's 14:20 fixes: added `Clear WS session` (`delete msg._session`) before `Pace (10 msg/s)` on Kodi (F41), added `Left NORMAL?` -> `Reset apo.preset` feeding `Only real changes` on APO (F61), tracked `nhd.displayPower.<rx>` from CEC mirrors (`F16`), and updated `Room awake?` (`BTN1-5`) to require both `nhd.displayPower.out1 = "on"` AND `nhd.routes.out1 != "null"`.
- Earlier streamlining carried forward: resolved all 3 group overlaps, removed unused global `websocket-client`, removed duplicate APO groups on `AV Room Control`, removed duplicate Wake/Sleep link outs, enabled 3 s startup feedback refresh (`onceDelay: "3"`).

## NHD discovery and numbered endpoints (2026-12-16)

- The NHD tab discovers aliases with `config get name`, validates them against the `IN<n>` / `OUT<n>` / `USB<n>` convention and `NHD_INPUTS` / `NHD_OUTPUTS`, and stores `global.nhd.endpoints`, `ids` and `problems`. Problems: count differs from the declared size, gap in the numbering, duplicate number, TX/RX mismatch, `null` or unrecognised alias (listed by hostname), and (at command time) an endpoint number with no alias.
- One generic group (`NHD Commands (by number)`) replaced the per-route NHD nodes: `NHD: Route input → output`, `Clear output`, `USB n → input`, `Display on output`, `Display standby output`, `Video source switch input`. The room tab sends `msg.input` / `msg.output` / `msg.usb` only. Same device commands on the wire for E4's aliases; `CameraUSB` becomes `USB1-Camera`.
- Replies that carry aliases are stored by number, so `global.nhd.routes.out1 = "in1"` and the Home feedback / `Room awake?` read numbers.
- Unknown endpoint: nothing is sent, `no alias for IN<n>` is added to `global.nhd.problems`, the node status of `NHD problems` turns red, and the panel button stays inactive (its `Expect → confirm` times out).
- `sim set` (runtime) lets tests rewrite the simulator's saved aliases; `test.sh` seeds the E4 aliases before deploy and covers discovery, each problem type, the unknown endpoint and an alias rename.

## Open Items

- The sample `.wtp` (`sample-design/E4-Boston/E4Boston.wtp`) is stale (ESC/Media/USR layout; the manifest has BTN1-3/BTN1-4/Context). Redesign the panel, then import it with `runtime/nr panel import` once the real panel layout is final; until then E4 keeps its hand-written manifest (flow-first).
- Confirm all items in the Hardware checklist for Ryan below on the physical E4 Boston rack (`NHD_IP`, `APO_IP`, `KODI_URL` configured in tab env vars before import/deploy).
- Consider moving the manual test `Show global.*` / device `Poll Now` injects or enabling selected debug nodes temporarily during commissioning (for raw replies set the tab's `DEBUG_RAW` to `true`), then disabling them and setting every `DEBUG_RAW` back to `false` before handoff.

## Hardware checklist for Ryan

1. **APO 2.5 s pacing + reboot window:** Deploy the flow with real `APO_IP`, let a 30 s poll run, and press `BTN2-1`..`BTN2-4` and hold `BTN2-5`/`BTN2-6` (`Volume Up`/`Down`) right while polling is active to confirm `Poll pace 2.5s` and `Pace (1 msg/s)` execute every step without dropped replies. Then hold `BTN1-6` (`APO`) for >= 600 ms (`APO with Reboot`), start a stopwatch when `REBOOT` sends, and time how long `APO-VX20-UCv2` takes to reconnect and respond cleanly to `SET SW GUIDE OUT1` + `SET SHOWOSD GUIDE ON` + `SET BYOD_EN ON`; adjust `Wait 60s for the bar to reboot` and `APO hold delay 80s` (`msg.delay`) if boot time exceeds 60 s. Also check whether `Wake` (`15000` ms timeout on `Expect Wake` / `Expect camera: Wake`) feels right or can drop to `8000` ms now that Wake no longer reboots the bar.
2. **Kodi media paths on the real player:** Confirm `/var/home/ryan/Videos/500.mp4` (`MEDIA_500_PATH`) and `/var/home/ryan/Videos/Control.mp4` (`MEDIA_CONTROL_PATH`) exist on the Kodi machine and *Settings > Services > Control* allows WebSocket access on `:9090`. Tap `500` and `Control` on the Kodi touch panel page and verify both files start playing cleanly (updating `MEDIA_500_PATH` / `MEDIA_CONTROL_PATH` in `Kodi Control` tab properties if paths differ).
3. **Watchdog (unplug one device):** Let polling run for at least 5 s and check in the editor that `NHD Watchdog`, `APO Watchdog`, and `KODI Watchdog` show green `online`. Unplug the Ethernet cable from one device (or stop its service without closing TCP cleanly so half-open silence occurs), wait up to 60 s, and confirm `<prefix>.online` changes to `false` and that device's touch panel buttons drop to inactive status `"1"`. Plug the cable back in and verify the next poll response flips `<prefix>.online` back to `true` and restores the panel button states. Then test a short drop: pull the cable for about 5 s and plug it back in. `<prefix>.online` must go `false` and return to `true` on the next reply (well under 60 s), not stay `false` (Watchdog `1.1.0` socket-lost fix).
4. **Hold-press feel (`600` ms threshold and `1` s volume repeat):** On the touch panel, tap (< 600 ms) `BTN1-6` (`APO`), `BTN2-7` (`Manual`), and Kodi `Select`, then hold each (>= 600 ms) to trigger `APO with Reboot`, `Preset 1`, and `Context`; confirm 600 ms separates intentional taps from holds comfortably. Hold `BTN2-5` (`Volume Up`) and `BTN2-6` (`Volume Down`) for ~4 s and confirm steady 1 s volume steps that stop immediately on release, then hold continuously past 10 s and confirm stepping stops automatically at `MAX_MS = 10000`.
5. **14:20 fixes (`F41`, `F61`, and `Room awake?`):**
   - **F41 (Kodi poll after notification):** Start playback on Kodi (via panel or remote) so `Player.OnPlay` fires, then inspect `global.kodi` (or the `KODI global state` debug) to confirm `kodi.player`, `kodi.volume`, and `kodi.muted` update immediately rather than waiting for the 30 s timer.
   - **F61 (APO preset after leaving NORMAL):** Hold `BTN2-7` (`Preset 1`, lights `"3"`), tap `BTN2-3` (`Gallery`, lights `"2"`), tap `BTN2-7` (`Manual`, lights `"2"`), then hold `BTN2-7` again (`Preset 1`) and confirm `BTN2-7` lights status `"3"` cleanly without needing another preset first.
   - **Room awake? (`BTN1-5`):** Put the room to `Sleep` (`BTN1-4`, confirms TV turns off via CEC `standby`), tap `BTN1-5` and confirm `Wake` runs (TV powers on via CEC `onetouchplay` and `IN1-PRESENT` routes to `OUT1-MAIN`), then tap `BTN1-5` again and confirm `Sleep` runs (both `nhd.displayPower.out1 = "on"` and `nhd.routes.out1 != "null"` held). Finally test after redeploying Node-RED while a source is already routed (`displayPower` unknown) or with the TV manually off: verify `BTN1-5` safely runs `Wake` first (`onetouchplay`) instead of turning the room off.
6. **NHD alias naming and discovery (new):**
   - **Rename `CameraUSB` to `USB1-<name>` in NetworkHD Console** (for example `USB1-Camera`). Until it is renamed, discovery lists the NHD-USB-TRX as `unrecognised alias CameraUSB`, `matrix usb set` and `matrix usb get` are not sent, and Presentation / Collaboration mode only report `no alias for USB1` on `NHD problems`. Confirm the other four aliases match the convention (`IN1-PRESENT`, `IN2-COLLAB`, `OUT1-MAIN`, `OUT2-COLLAB`; any text after `IN<n>-` / `OUT<n>-` is fine).
   - **Verify discovery against the real controller:** send `config get name` (Telnet console or the `Discover` inject on the NHD tab) and compare the lines with the simulator's format (`<hostname>'s alias is <alias|null>`, API 6.7 sec. 13.2; the real unit may print `’` instead of `'`, which the parser accepts). Check that offline endpoints are listed too, that the hostnames contain `-TX-`, `-RX-` or `-TRX-` (an `IN<n>` on an RX hostname, or `OUT<n>` on a TX hostname, is reported as a mismatch), and that `global.nhd.endpoints` / `global.nhd.problems` look right (`Show global.nhd` inject). `NHD problems` must show green `endpoints ok`.
   - **Set the size env vars:** `NHD_INPUTS` and `NHD_OUTPUTS` on `NHD-CTL-PROv2 Control` are `2` and `2` for E4. If a spare TX/RX is added later, raise them and name it `IN3-...` / `OUT3-...`.
   - **Rename test:** rename one alias in NetworkHD Console, wait up to 5 minutes (or reconnect / fire `Discover`), and confirm commands use the new alias and the room modes still work.
