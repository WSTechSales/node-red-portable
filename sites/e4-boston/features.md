# E4 Boston Feature Contract (v4 Refactored)

Source reference: `sites/e4-boston/source/E4 Boston v14.json` (519 entries total).
Current refactored flow: `sites/e4-boston/flows/e4-boston.json` (545 entries total, zero validator errors or warnings). NetworkHD endpoints are discovered from the NHD-CTL (`config get name`, naming convention `IN<n>` / `OUT<n>` / `USB<n>`) and referenced by number; where this contract names E4's aliases (`IN1-PRESENT`, `IN2-COLLAB`, `OUT1-MAIN`, `OUT2-COLLAB`, `USB1-Camera`) they are the values discovered on E4's hardware, not values stored in the flow.

## Flow Node Counts

Current file (`sites/e4-boston/flows/e4-boston.json`, 545 entries):

| Entry / Node type | Count |
| --- | --- |
| `tab` | 4 |
| `subflow` | 3 (`hold-press`, `expect-confirm`, `watchdog` `1.1.0`) |
| `function` (inside subflows only) | 3 |
| `group` | 40 |
| `comment` | 43 |
| `change` | 162 |
| `inject` | 67 |
| `switch` | 22 |
| `link out` | 63 |
| `link in` | 58 |
| `ui command` | 23 |
| `ui feedback` | 9 |
| `debug` (13 disabled, `active: false`; `NHD problems` always active) | 14 |
| `delay` | 5 |
| `subflow:avcomp_hold_press` | 5 |
| `subflow:avcomp_watchdog` | 3 |
| `rbe` | 4 |
| `status` | 3 |
| `subflow:avcomp_expect_confirm` | 2 |
| `split` | 2 |
| `tcp request` | 2 |
| `trigger` | 3 (`Collapse re-sync requests (3s)`, `Collapse discover requests (3s)`, `Wait until the lines stop (0.5s)`) |
| `websocket-client` (tab-scoped on Kodi Control) | 1 |
| `catch` | 1 |
| `json` | 1 |
| `websocket in` | 1 |
| `websocket out` | 1 |

Per tab (including groups; excluding `tab` entries and the 6 `subflow` entries):

- `NHD-CTL-PROv2 Control` (106 total / 99 excluding groups; up from 76 in v14): `change` 32, `comment` 7, `debug` 5, `delay` 1, `group` 7, `inject` 13, `link in` 14, `link out` 12, `rbe` 2, `split` 1, `status` 1, `subflow:avcomp_watchdog` 1, `switch` 6, `tcp request` 1, `trigger` 3.
- `APO-VX20-UCv2 Control` (136 total / 125 excluding groups; up from 123 in v14 / 131 post-streamline): `change` 53, `comment` 11, `debug` 4, `delay` 2, `group` 11, `inject` 23, `link in` 13, `link out` 11, `rbe` 1, `split` 1, `status` 1, `subflow:avcomp_watchdog` 1, `switch` 3, `tcp request` 1.
- `AV Room Control` (197 total / 184 excluding groups; down from 219 in v14): `change` 55, `comment` 16, `delay` 1, `group` 13, `inject` 17, `link in` 26, `link out` 30, `subflow:avcomp_expect_confirm` 2, `subflow:avcomp_hold_press` 4, `switch` 11, `ui command` 13, `ui feedback` 9.
- `Kodi Control` (96 total / 87 excluding groups; unchanged from 96 in v14): `catch` 1, `change` 22, `comment` 9, `debug` 5, `delay` 1, `group` 9, `inject` 14, `json` 1, `link in` 5, `link out` 10, `rbe` 1, `status` 1, `subflow:avcomp_hold_press` 1, `subflow:avcomp_watchdog` 1, `switch` 2, `ui command` 10, `websocket in` 1, `websocket out` 1, `websocket-client` 1.

v14 structural issues resolved:
- Overlapping groups (`3` errors in v14), unused global `websocket-client`, and orphan `APO Poll Now` (`1` warning in v14, now wired from Camera `Expect → confirm` timeout output) are all resolved (`0` validator errors, `0` warnings).

---

## Infrastructure, Connections, Polling, and State Changes

- **F1 — NHD Telnet connection & framing:** Tab envs `NHD_IP` (default `"NHD-IP-NOT-SET"`), `NHD_INPUTS` and `NHD_OUTPUTS` (`2` and `2` on E4). `NHD Telnet` link-in -> `Command to send?` (drops empty payloads) -> `Append CR/LF` (`$string(payload) & "\r\n"`) -> `Pace (2 msg/s)` (rate 2 msg/1 s, queue) -> `Telnet NHD-CTL-PROv2 :23` (`${NHD_IP}:23`, sit/keep open, string, split `\n`, trim). Replies -> `Normalize line endings` (`\r\n?` -> `\n`) -> `Split into lines` (`\n`) -> `Clean line (strip > prompt)` (`$trim($replace($string(payload), /^[\s>]+/, ""))`) -> `-> NHD Parser` and `NHD Watchdog` (`subflow:avcomp_watchdog`, `TIMEOUT_MS: 60000`). Watchdog `Offline` (`false`) / `Back online` (`true`) and `NHD connection status` -> `Disconnected?` (`status.fill != "green"`) -> `Mark offline` (`false`) wire to `-> NHD Online Parser`; `NHD connection status` -> `Connected?` (`status.fill == "green"`) -> `-> NHD Discover` (F86). Debug `NHD raw replies` (off).
- **F2 — NHD startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `NHD Poll Now` link-in feeds `Collapse re-sync requests (3s)` (`trigger`: send nothing initially, send original msg after 3 s, `extend: false`) into the same poll chain (also triggered by Home `Expect → confirm` timeouts). Chain in order -> `-> NHD Telnet`: (1) `matrix video get <all outputs>` (E4: `matrix video get OUT1-MAIN OUT2-COLLAB`), (2) `matrix usb get <all USB endpoints>` (E4: `matrix usb get USB1-Camera`), (3) `config get devicelist`. (1) and (2) list every discovered alias in number order and send nothing (empty payload dropped by `Command to send?`) while none is discovered.
- **F3 — NHD state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> NHD State Changed` -> `NHD State Changed` link-in -> `NHD state changes` debug (off). Test inject `Show global.nhd` (`global.nhd`) -> `NHD global state` debug (off).
- **F4 — APO Telnet connection & framing:** Tab env `APO_IP` (default `"APO-IP-NOT-SET"`). `APO Telnet` link-in -> `Append CR/LF` -> `Pace (1 msg/s)` (rate 1 msg/1 s, queue) -> `Telnet APO-VX20-UCv2 :23` (`${APO_IP}:23`, sit/keep open, string, split `\n`, trim). Replies -> `Normalize line endings` -> `Split into lines` -> `Clean line (strip > prompt)` -> `-> APO Parser` and `APO Watchdog` (`subflow:avcomp_watchdog`, `TIMEOUT_MS: 60000`). Watchdog `Offline` / `Back online` and `APO connection status` -> `Disconnected?` -> `Mark offline` (`false`) wire to `-> APO Online Parser`. Debug `APO raw replies` (off).
- **F5 — APO startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `APO Poll Now` link-in feeds the same chain (called from Camera `Expect → confirm` timeouts via `^apo\.`). 10 GETs in order through `Poll pace 2.5s` (rate 1 msg/2.5 s, queue) -> `-> APO Telnet`: (1) `GET STANDBY`, (2) `GET CAMERA_MODE`, (3) `GET AUDOUT_VOLUME`, (4) `GET AUDOUT_TYPE`, (5) `GET MIC_SRC`, (6) `GET VIDIN_SIG ALL`, (7) `GET VIDOUT_CONNECT ALL`, (8) `GET BYOD_EN`, (9) `GET SHOWOSD GUIDE`, (10) `GET SW OUT1`.
- **F6 — APO state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> APO State Changed` -> `APO State Changed` link-in -> `APO state changes` debug (off). Test inject `Show global.apo` (`global.apo`) -> `APO global state` debug (off).
- **F7 — Kodi WebSocket connection & framing:** Tab envs `KODI_URL` (default `"ws://DEVICE-IP-NOT-SET:9090/jsonrpc"`, used by tab-scoped `websocket-client` `${KODI_URL}`), `MEDIA_500_PATH` (`/var/home/ryan/Videos/500.mp4`), `MEDIA_CONTROL_PATH` (`/var/home/ryan/Videos/Control.mp4`). `KODI WebSocket` link-in -> `Clear WS session` (`delete msg._session`, F41 fix) -> `Pace (10 msg/s)` (rate 10 msg/1 s, queue) -> `WebSocket Kodi :9090`. `Kodi replies` -> `Parse JSON` (to object) -> `Key reply (error, method or id)` (`msg.key = $exists(payload.error) ? "error" : $exists(payload.method) ? payload.method : $exists(payload.id) ? $string(payload.id) : ""`) -> `-> KODI Parser` and `KODI Watchdog` (`subflow:avcomp_watchdog`, `TIMEOUT_MS: 60000`). Watchdog `Offline` / `Back online` and `KODI connection status` -> `Disconnected?` -> `Mark offline` (`false`) wire to `-> KODI Online Parser`. Debug `KODI raw replies` (off). `Catch errors on this tab` -> `KODI node errors` debug (off).
- **F8 — Kodi startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `KODI Poll Now` link-in feeds the same chain (triggered after `Player.On*` notifications). 2 requests in order -> `-> KODI WebSocket`: (1) `{"jsonrpc":"2.0","method":"Player.GetActivePlayers","id":"poll_players"}`, (2) `{"jsonrpc":"2.0","method":"Application.GetProperties","params":{"properties":["volume","muted"]},"id":"poll_app"}`.
- **F9 — Kodi state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> KODI State Changed` -> `KODI State Changed` link-in -> `KODI state changes` debug (off). Test inject `Show global.kodi` (`global.kodi`) -> `KODI global state` debug (off).

---

## Reply Parsers (every `Route by keyword` branch + Online Parser)

### NHD Reply Parser (`msg.payload`, `checkall: false`)

- **F10 — NHD parser rule 1 (blank):** `^\s*$` (case-insensitive) -> unwired (dropped).
- **F11 — NHD parser rule 2 (error):** `^unknown command` -> `NHD unparsed / errors` debug (off).
- **F12 — NHD parser rule 3 (banner):** `^Welcome to NetworkHD` -> unwired (ack).
- **F13 — NHD parser rule 4 (query header):** `^matrix( \w+)? information:` -> unwired (ack).
- **F14 — NHD parser rule 5 (matrix set mirror):** `^matrix( \w+)? set\s` -> `-> NHD Poll Now` (re-query collapsed 3 s).
- **F15 — NHD parser rule 6 (notify):** `^notify (video|endpoint)\s` -> `-> NHD Poll Now` (re-query collapsed 3 s).
- **F16 — NHD parser rule 7 & 8 (CEC mirror & `displayPower` tracking):** Rule 7 (`^config set device cec (onetouchplay|standby)\s`) -> `Store nhd.displayPower`: sets `global.nhd.displayPower[<out<n>>] = (lowercase(token4) = "onetouchplay" ? "on" : "standby")` (the alias in the reply is turned into its number through `global.nhd.ids`, e.g. `out1`), `topic = "nhd.displayPower." & key` -> `Only real changes`. Rule 8 (`^config set device cec\s`) -> unwired (ack for other CEC commands).
- **F17 — NHD parser rule 9 (`video_source_switch=`):** `^config set device info video_source_switch=` -> `Store nhd.inputPort`: sets `global.nhd.inputPort[<in<n>>] = lowercase(match(/video_source_switch=\s*(\S+)/i))` (alias -> number through `global.nhd.ids`), `topic = "nhd.inputPort." & key` -> `Only real changes`.
- **F18 — NHD parser rule 10 (`devicelist is`):** `^devicelist is\b` -> `Store nhd.endpointsOnline`: sets `global.nhd.endpointsOnline` to the numbers (`in<n>` / `out<n>` / `usb<n>`) of the discovered aliases listed after `"devicelist is"` (others dropped), `topic = "nhd.endpointsOnline"` -> `Only real changes`.
- **F19 — NHD parser rule 11 (`<TX> <RX>` route line):** `^\S+\s+\S+$` -> `Store nhd.routes`: sets `global.nhd.routes[<out<n>|usb<n>>] = <in<n>|"null">` (both aliases turned into numbers through `global.nhd.ids`; an alias that is not a discovered endpoint is ignored by `Known endpoint?`), `topic = "nhd.routes." & key` -> `Known endpoint?` -> `Only real changes`.
- **F20 — NHD parser rule 12 (`otherwise`) & online:** `else` -> `NHD unparsed / errors` debug (off). `NHD Online Parser` -> `Store nhd.online`: `global.nhd.online = $boolean(payload)`, `topic = "nhd.online"` -> `Only real changes`.

### APO Reply Parser (`msg.payload`, `checkall: false`)

- **F21 — APO parser rule 1 (blank):** `^\s*$` -> unwired (dropped).
- **F22 — APO parser rule 2 (`STANDBY`):** `^STANDBY\s` -> `Store apo.power`: `global.apo.power = (uppercase(token1) = "OFF" ? "ON" : "STANDBY")`, `topic = "apo.power"` -> `Only real changes`.
- **F23 — APO parser rule 3 (`CAMERA_MODE`):** `^CAMERA_MODE\s` -> `Store apo.cameraMode`: sets `global.apo.cameraMode = uppercase(token1)`, `topic = "apo.cameraMode"` -> `Only real changes`, AND branches to `Left NORMAL?` (`payload != "NORMAL"`) -> `Reset apo.preset` (sets `global.apo.preset = "none"`, `topic = "apo.preset"`, `payload = "none"`) -> `Only real changes` (F61 fix so re-recalling preset `1` passes `rbe`).
- **F24 — APO parser rule 4 (`CAMERA_PRESET_LOAD`):** `^CAMERA_PRESET_LOAD\s` -> `Store apo.preset`: `global.apo.preset = token1` (string), `topic = "apo.preset"` -> `Only real changes`.
- **F25 — APO parser rule 5 (`AUDOUT_VOLUME`):** `^AUDOUT_VOLUME\s` -> `Store apo.volume`: `global.apo.volume = $number(token1)`, `topic = "apo.volume"` -> `Only real changes`.
- **F26 — APO parser rule 6 (`AUDOUT_TYPE`):** `^AUDOUT_TYPE\s` -> `Store apo.audioOutput`: `global.apo.audioOutput = uppercase(token1)`, `topic = "apo.audioOutput"` -> `Only real changes`.
- **F27 — APO parser rule 7 (`MIC_SRC`):** `^MIC_SRC\s` -> `Store apo.micSource`: `global.apo.micSource = uppercase(token1)`, `topic = "apo.micSource"` -> `Only real changes`.
- **F28 — APO parser rule 8 (`VIDIN_SIG`):** `^VIDIN_SIG\s` -> `Store apo.inputSignal`: `global.apo.inputSignal[lowercase(token1)] = (uppercase(token2) = "VALID")`, `topic = "apo.inputSignal." & key` -> `Only real changes`.
- **F29 — APO parser rule 9 (`VIDOUT_CONNECT`):** `^VIDOUT_CONNECT\s` -> `Store apo.outputConnected`: `global.apo.outputConnected[lowercase(token1)] = (uppercase(token2) = "CONNECTED")`, `topic = "apo.outputConnected." & key` -> `Only real changes`.
- **F30 — APO parser rule 10 (`BYOD_EN`):** `^BYOD_EN\s` -> `Store apo.byodEnabled`: `global.apo.byodEnabled = (uppercase(token1) = "ON")`, `topic = "apo.byodEnabled"` -> `Only real changes`.
- **F31 — APO parser rule 11 (`SHOWOSD`):** `^SHOWOSD\s` -> `Store apo.osd`: `global.apo.osd[lowercase(token1)] = (uppercase(token2) = "ON")`, `topic = "apo.osd." & key` -> `Only real changes`.
- **F32 — APO parser rule 12 (`REBOOT`):** `^REBOOT\b` -> unwired (ack).
- **F33 — APO parser rule 13 (`AUTO_STANDBY_FN`):** `^AUTO_STANDBY_FN\s` -> `Store apo.autoStandby`: `global.apo.autoStandby = uppercase(token1)`, `topic = "apo.autoStandby"` -> `Only real changes` (nothing in flow sets or polls `AUTO_STANDBY_FN`).
- **F34 — APO parser rule 14 (`SW`):** `^SW\s` -> `Store apo.output`: `global.apo.output[lowercase(token2)] = uppercase(token1)`, `topic = "apo.output." & key` -> `Only real changes`.
- **F35 — APO parser rule 15 (`otherwise`) & online:** `else` -> `APO unparsed / errors` debug (off). `APO Online Parser` -> `Store apo.online`: `global.apo.online = $boolean(payload)`, `topic = "apo.online"` -> `Only real changes`.

### Kodi Reply Parser (`msg.key`, `checkall: false`)

- **F36 — Kodi parser rule 1 (blank key):** `^$` -> unwired (dropped).
- **F37 — Kodi parser rule 2 (`error`):** `^error$` -> `KODI unparsed / errors` debug (off).
- **F38 — Kodi parser rule 3 (command ack `1`):** `^1$` -> unwired (ack).
- **F39 — Kodi parser rule 4 (`poll_players`):** `^poll_players$` -> `Store kodi.player`: `global.kodi.player = ($count(payload.result) > 0 ? payload.result[0].type : "none")`, `topic = "kodi.player"` -> `Only real changes`.
- **F40 — Kodi parser rule 5 (`poll_app`):** `^poll_app$` -> `Store kodi.volume` (`payload.result.volume`) and `Store kodi.muted` (`payload.result.muted`) -> `Only real changes`.
- **F41 — Kodi parser rule 6 (`Player.OnPlay|Resume|Pause|Stop`):** `^Player\.On(Play|Resume|Pause|Stop)$` -> `Store kodi.playback` (`playing` / `playing` / `paused` / `stopped`) -> `Only real changes`, AND `-> KODI Poll Now` (broadcasts cleanly because `Clear WS session` strips `msg._session` on `-> KODI WebSocket`).
- **F42 — Kodi parser rule 7 (`Application.OnVolumeChanged`):** `^Application\.OnVolumeChanged$` -> `Store kodi.volume` (`payload.params.data.volume`) and `Store kodi.muted` (`payload.params.data.muted`) -> `Only real changes`.
- **F43 — Kodi parser rule 8 (other notifications):** `^(GUI|Input|System|VideoLibrary|AudioLibrary|Playlist|Player|Application|JSONRPC|Other)\.` -> unwired (ignore rule).
- **F44 — Kodi parser rule 9 (`otherwise`) & online:** `else` -> `KODI unparsed / errors` debug (off). `KODI Online Parser` -> `Store kodi.online`: `global.kodi.online = $boolean(payload)`, `topic = "kodi.online"` -> `Only real changes`.

---

## Room Controls, Modes, and Touch Panel (`AV Room Control`, `tpId: "1"`)

All `ui command` nodes on `AV Room Control` have `tpId: "1"`, `buttonType: "Button"`, `eventType: "push_release"`, `outputs: 2`. The room tab never names an NHD endpoint: its NHD change nodes set `msg.input`, `msg.output` and `msg.usb` (numbers) and link out to the numbered command link ins on `NHD-CTL-PROv2 Control` (F89). E4 numbers: `IN1` = `IN1-PRESENT`, `IN2` = `IN2-COLLAB`, `OUT1` = `OUT1-MAIN`, `OUT2` = `OUT2-COLLAB`, `USB1` = `USB1-Camera`. There are no alias env vars.

- **F45 — `BTN1-1` Presentation Mode:** `Presentation Mode TP` (push output; release unwired) + `Presentation Mode` inject -> `Mode: Presentation Mode`:
  - NHD: route IN1 -> OUT1 (`matrix set IN1-PRESENT OUT1-MAIN`); then `USB1 not on IN1?` (`global.nhd.routes.usb1 != "in1"`, true when unset) -> USB1 -> IN1 (`matrix usb set IN1-PRESENT USB1-Camera`).
  - APO (1 msg/s): `SET CAMERA_MODE PRESENTER_TRACKING`, then `SET BYOD_EN OFF`.
  - Feedback (instant): Home `Expect → confirm` (`key: "nhd.home"`, `value: "presentation"`, `8000` ms default): `BTN1-1 = "2"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera `Expect → confirm` (`key: "apo.camera"`, `value: "PRESENTER_TRACKING"`, `8000` ms default): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`.
- **F46 — `BTN1-2` Collaboration Mode:** `Collaboration Mode TP` (push output; release unwired) + `Collaboration Mode` inject -> `Mode: Collaboration Mode`:
  - NHD: route IN2 -> OUT1 (`matrix set IN2-COLLAB OUT1-MAIN`), then route IN1 -> OUT2 (`matrix set IN1-PRESENT OUT2-COLLAB`), then `USB1 not on IN1?` -> USB1 -> IN1 (`matrix usb set IN1-PRESENT USB1-Camera`).
  - APO (1 msg/s): `SET SW IN1 OUT1`, then `SET CAMERA_MODE AUTO_FRAMING`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home `Expect → confirm` (`value: "collaboration"`, `8000` ms): `BTN1-1 = "1"`, `BTN1-2 = "2"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera `Expect → confirm` (`value: "AUTO_FRAMING"`, `8000` ms): `BTN2-1 = "2"`, `BTN2-2/3/4/7 = "1"`.
- **F47 — `BTN1-3` Wake:** `Wake TP` (push output; release unwired) + `Wake` inject -> `Mode: Wake`:
  - NHD: display on OUT1 (`config set device cec onetouchplay OUT1-MAIN`).
  - APO: links to `Mode: Presentation Mode` (runs both `Presentation Mode (NHD)` and `Presentation Mode (APO)`).
  - Feedback (instant): Home `Expect → confirm` (`timeoutMs: 15000`, `value: "presentation"`): `BTN1-1 = "2"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera `Expect → confirm` (`timeoutMs: 15000`, `value: "PRESENTER_TRACKING"`): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`. (Wake hold stays at `15000` ms per 2026-12-16 hardware check decision.)
- **F48 — `BTN1-4` Sleep:** `Sleep TP` (push output; release unwired) + `Sleep` inject -> `Mode: Sleep`:
  - NHD: display standby OUT1 (`config set device cec standby OUT1-MAIN`), then clear OUT1 (`matrix set null OUT1-MAIN`), then clear OUT2 (`matrix set null OUT2-COLLAB`).
  - APO: nothing sent.
  - Feedback (instant): Home `Expect → confirm` (`value: "sleep"`, `8000` ms): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "1"`, `BTN1-6 = "1"`.
- **F49 — `BTN1-5` Wake/Sleep Toggle:** `Wake/Sleep Toggle TP` (push output; release unwired) + `Wake/Sleep Toggle` inject -> `Room awake?` switch:
  - Evaluates `$pwr = "on" and $exists($route) and $route != "null"` (where `$pwr = $lookup($globalContext("nhd.displayPower"), "out1")` and `$route = $lookup($globalContext("nhd.routes"), "out1")`).
  - If `true` -> `Mode: Sleep` (F48). Else -> `Mode: Wake` (F47).
- **F50 — `BTN1-6` APO (tap):** `APO TP` (push + release) -> `APO: tap APO, hold 600 ms Reboot` (`Hold-press`, `HOLD_MS = 600`, `REPEAT_MS = 0`, `MAX_MS = 10000`). Tap (<600 ms release, Output 1) -> `Mode: APO` (also fired by `APO` inject):
  - NHD: display on OUT1 (`config set device cec onetouchplay OUT1-MAIN`), then route IN2 -> OUT1 (`matrix set IN2-COLLAB OUT1-MAIN`), then clear OUT2 (`matrix set null OUT2-COLLAB`).
  - APO (1 msg/s): `SET SW GUIDE OUT1`, then `SET SHOWOSD GUIDE ON`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home `Expect → confirm` (`value: "apo"`, `8000` ms): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "2"`.
- **F51 — `BTN1-6` APO with Reboot (hold):** Held >= 600 ms, `APO: tap APO, hold 600 ms Reboot` Output 2 (`Hold`) -> `APO hold delay 80s` (`msg.delay = 80000`) -> `Mode: APO with Reboot` (also fired from `APO with Reboot (hold APO)` inject -> `APO hold delay 80s`):
  - NHD: same 3 commands as F50 immediately.
  - APO: `REBOOT`, then `Wait 60s for the bar to reboot` (60 s delay), then `SET SW GUIDE OUT1`, then `SET SHOWOSD GUIDE ON`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home `Expect → confirm` (`timeoutMs: 80000` via `msg.delay`, `value: "apo"`): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "2"`.
- **F52 — `BTN2-1` Camera Auto Framing:** `Auto Framing TP` (push; release unwired) + `Auto Framing` inject -> `Camera: Auto Framing`:
  - APO: `SET CAMERA_MODE AUTO_FRAMING`.
  - Feedback (instant): Camera `Expect → confirm` (`value: "AUTO_FRAMING"`, `8000` ms): `BTN2-1 = "2"`, `BTN2-2/3/4/7 = "1"`.
- **F53 — `BTN2-2` Camera Presenter Tracking:** `Presenter Tracking TP` (push; release unwired) + `Presenter Tracking` inject -> `Camera: Presenter Tracking`:
  - APO: `SET CAMERA_MODE PRESENTER_TRACKING`.
  - Feedback (instant): Camera `Expect → confirm` (`value: "PRESENTER_TRACKING"`, `8000` ms): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`.
- **F54 — `BTN2-3` Camera Gallery:** `Gallery TP` (push; release unwired) + `Gallery` inject -> `Camera: Gallery`:
  - APO: `SET CAMERA_MODE INDIVIDUALS_GALLERY`.
  - Feedback (instant): Camera `Expect → confirm` (`value: "INDIVIDUALS_GALLERY"`, `8000` ms): `BTN2-3 = "2"`, `BTN2-1/2/4/7 = "1"`.
- **F55 — `BTN2-4` Camera Speaker Tracking:** `Speaker Tracking TP` (push; release unwired) + `Speaker Tracking` inject -> `Camera: Speaker Tracking`:
  - APO: `SET CAMERA_MODE SPEAKER_TRACKING`.
  - Feedback (instant): Camera `Expect → confirm` (`value: "SPEAKER_TRACKING"`, `8000` ms): `BTN2-4 = "2"`, `BTN2-1/2/3/7 = "1"`.
- **F56 — `BTN2-5` Volume Up (hold-to-repeat):** `Volume Up TP` (push + release) -> `Volume Up: repeat 1s while held` (`Hold-press`, `HOLD_MS = 0`, `REPEAT_MS = 1000`, `MAX_MS = 10000`) emits Hold immediately on Push and repeats every 1 s until Release or 10 s safety stop -> `Volume: Up` (`Volume Up` inject sends 1 step directly).
  - APO: `SET AUDOUT_VOLUME INC` per step. No panel feedback.
- **F57 — `BTN2-6` Volume Down (hold-to-repeat):** `Volume Down TP` (push + release) -> `Volume Down: repeat 1s while held` (`Hold-press`, `HOLD_MS = 0`, `REPEAT_MS = 1000`, `MAX_MS = 10000`) -> `Volume: Down` (`Volume Down` inject sends 1 step directly).
  - APO: `SET AUDOUT_VOLUME DEC` per step. No panel feedback.
- **F58 — `BTN2-7` Camera Manual Framing (tap):** `Manual TP` (push + release) -> `Manual: tap Manual, hold 600 ms Preset 1` (`Hold-press`, `HOLD_MS = 600`, `REPEAT_MS = 0`, `MAX_MS = 10000`). Tap (<600 ms release, Output 1) -> `Camera: Manual Framing` (also fired by `Manual` inject):
  - APO: `SET CAMERA_MODE NORMAL`.
  - Feedback (instant): Camera `Expect → confirm` (`value: (apo.cameraMode == "NORMAL" and apo.preset == "1") ? "PRESET1" : "NORMAL"`, `8000` ms): `BTN2-7 = "3"` (if Preset 1) or `"2"` (if Normal), `BTN2-1/2/3/4 = "1"`.
- **F59 — `BTN2-7` Camera Preset 1 (hold):** Held >= 600 ms, `Manual: tap Manual, hold 600 ms Preset 1` Output 2 (`Hold`) -> `Camera: Preset 1` (also fired by `Preset 1 (hold Manual)` inject):
  - APO (1 msg/s): `SET CAMERA_MODE NORMAL`, then `SET CAMERA_PRESET_LOAD 1`.
  - Feedback (instant): Camera `Expect → confirm` (`value: "PRESET1"`, `8000` ms): `BTN2-7 = "3"`, `BTN2-1/2/3/4 = "1"` (transient `NORMAL` reply is suppressed until `PRESET1` confirms early).
- **F60 — Home Touch Panel Feedback (`Touch Panel Feedback: Home`):**
  - Triggers: `NHD State Changed` filtered by `Mode, online or OUT1/OUT2?` (`nhd.online`, `nhd.routes.out1` or `nhd.routes.out2`) -> `NHD offline?` (when offline, `Mark nhd.home offline` sets `"offline"`; else `Home: Read NHD state` -> `Home: Derive room mode`) -> `To expect/confirm state` -> `Home Expect → confirm` (`subflow:avcomp_expect_confirm`, `key: "nhd.home"`, `DEFAULT_TIMEOUT_MS = 8000`). `Refresh Home feedback` fires 3 s after deploy.
  - Confirmation & timeout: matching states confirm early; differing or `"offline"` states wait while an expectation is pending; Output 2 (`Timed out`) routes `^nhd\.` -> `-> NHD Poll Now` and Output 1 falls back to the last real state.
  - Outputs (`Show` -> `Home: Key?` -> split status builders -> `ui feedback`, `tpId: "1"`, statuses `"1"`/`"2"`):
    - `BTN1-1` (`Home: Presentation Mode status` -> `Presentation Mode TP status`): `"2"` when `value == "presentation"`, else `"1"`.
    - `BTN1-2` (`Home: Collaboration Mode status` -> `Collaboration Mode TP status`): `"2"` when `value == "collaboration"`, else `"1"`.
    - `BTN1-5` (`Home: Check room awake` -> `Home: Power status` -> `Wake/Sleep Toggle TP status`): `"2"` when `value` in `["presentation", "collaboration", "apo"]`, else `"1"` (drops to `"1"` on `"sleep"` or `"offline"`).
    - `BTN1-6` (`Home: APO status` -> `APO TP status`): `"2"` when `value == "apo"`, else `"1"`.
- **F61 — Camera Touch Panel Feedback (`Touch Panel Feedback: Camera`):**
  - Triggers: `APO State Changed` filtered by `Camera mode, preset or online?` (`^apo\.(cameraMode|preset|online)$`) -> `APO offline?` (`apo.online = false` -> `Mark apo.camera offline`; else `Camera: Read APO state` -> `Camera: Derive camera view`) -> `To expect/confirm state` -> `Camera Expect → confirm` (`subflow:avcomp_expect_confirm`, `key: "apo.camera"`, `DEFAULT_TIMEOUT_MS = 8000`). `Refresh camera feedback` fires 3 s after deploy.
  - Confirmation & timeout: matching states confirm early; differing or `"offline"` states wait while pending; Output 2 (`Timed out`) routes `^apo\.` -> `-> APO Poll Now`.
  - Outputs (`Show` -> `Camera: Key?` -> status builders -> `ui feedback`, `tpId: "1"`, statuses `"1"`/`"2"`/`"3"`):
    - `BTN2-1` (`Camera: Auto Framing status` -> `Auto Framing TP status`): `"2"` when `value == "AUTO_FRAMING"`, else `"1"`.
    - `BTN2-2` (`Camera: Presenter Tracking status` -> `Presenter Tracking TP status`): `"2"` when `value == "PRESENTER_TRACKING"`, else `"1"`.
    - `BTN2-3` (`Camera: Gallery status` -> `Gallery TP status`): `"2"` when `value == "INDIVIDUALS_GALLERY"`, else `"1"`.
    - `BTN2-4` (`Camera: Speaker Tracking status` -> `Speaker Tracking TP status`): `"2"` when `value == "SPEAKER_TRACKING"`, else `"1"`.
    - `BTN2-7` (`Camera: Pick Manual status` -> `Camera: Manual status` -> `Manual TP status`): `"3"` when `value == "PRESET1"`, `"2"` when `value == "NORMAL"`, else `"1"` (drops to `"1"` on `"offline"`).

---

## Device-Tab Direct Test Injects (`NHD-CTL-PROv2 Control` & `APO-VX20-UCv2 Control`)

- **F62 — NHD route/clear injects (OUT1):** `Route IN1 → OUT1` (`matrix set IN1-PRESENT OUT1-MAIN`), `Route IN2 → OUT1` (`matrix set IN2-COLLAB OUT1-MAIN`), `Clear OUT1` (`matrix set null OUT1-MAIN`) set `msg.input` / `msg.output` and feed the numbered builders (F89) -> `-> NHD Telnet`.
- **F63 — NHD USB inject:** `USB1 → IN1` (`msg.usb = 1`, `msg.input = 1`: `matrix usb set IN1-PRESENT USB1-Camera`) -> `-> NHD Telnet`.
- **F64 — NHD CEC display power injects:** `Display on OUT1` (`config set device cec onetouchplay OUT1-MAIN`), `Display standby OUT1` (`config set device cec standby OUT1-MAIN`) -> `-> NHD Telnet`.
- **F65 — NHD input port injects:** `IN1 use HDMI` (`config set device info video_source_switch=hdmi IN1-PRESENT`), `IN1 use USB-C` (`config set device info video_source_switch=usb-c IN1-PRESENT`) via `-> NHD: Video source switch input` -> `-> NHD Telnet`.
- **F66 — NHD route/clear injects (OUT2):** `Route IN1 → OUT2` (`matrix set IN1-PRESENT OUT2-COLLAB`), `Clear OUT2` (`matrix set null OUT2-COLLAB`) -> `-> NHD Telnet`. There is no inject for IN2 -> OUT2 (it would loop the APO output into itself).
- **F67 — APO `Camera Mode` injects:** `Normal` (`SET CAMERA_MODE NORMAL`), `Auto Framing` (`SET CAMERA_MODE AUTO_FRAMING`), `Speaker Tracking` (`SET CAMERA_MODE SPEAKER_TRACKING`), `Presenter Tracking` (`SET CAMERA_MODE PRESENTER_TRACKING`), `Gallery` (`SET CAMERA_MODE INDIVIDUALS_GALLERY`) -> `-> APO Telnet`.
- **F68 — APO `Speaker Volume` injects:** `Volume Up` (`SET AUDOUT_VOLUME INC`), `Volume Down` (`SET AUDOUT_VOLUME DEC`) -> `-> APO Telnet`.
- **F69 — APO `Camera Presets` injects:** `Preset 1`, `Preset 2`, `Preset 3`, `Preset 4` — each chains `SET CAMERA_MODE NORMAL` -> `SET CAMERA_PRESET_LOAD <1..4>` (1 msg/s paced) -> `-> APO Telnet`.
- **F70 — APO `Audio Output` injects:** `Speaker` (`SET AUDOUT_TYPE SPEAKER`), `HDMI Priority` (`SET AUDOUT_TYPE HDMI_PRIORITY`), `Speaker + HDMI` (`SET AUDOUT_TYPE ALL`) -> `-> APO Telnet`.
- **F71 — APO `Microphone Source` injects:** `Built-in Mic` (`SET MIC_SRC LOCAL`), `Expansion Mic` (`SET MIC_SRC EXTEND`), `Auto` (`SET MIC_SRC AUTO`) -> `-> APO Telnet`.
- **F72 — APO `BYOD Casting` injects:** `Casting On` (`SET BYOD_EN ON`), `Casting Off` (`SET BYOD_EN OFF`) -> `-> APO Telnet`.
- **F73 — APO `Guide Screen OSD` injects:** `Show Guide` (`SET SHOWOSD GUIDE ON`), `Hide Guide` (`SET SHOWOSD GUIDE OFF`) -> `-> APO Telnet`.

---

## Kodi Control Features (`Kodi Control`, `tpId: "1"`)

All `ui command` nodes on `Kodi Control` have `tpId: "1"`, `buttonType: "Button"`, `eventType: "push_release"`, `outputs: 2`.

- **F74 — `Up` (`Navigate`):** `Up` TP (push; release unwired) + `Up` inject -> `{"jsonrpc":"2.0","method":"Input.Up","id":1}` -> `-> KODI WebSocket`.
- **F75 — `Down` (`Navigate`):** `Down` TP (push; release unwired) + `Down` inject -> `{"jsonrpc":"2.0","method":"Input.Down","id":1}` -> `-> KODI WebSocket`.
- **F76 — `Left` (`Navigate`):** `Left` TP (push; release unwired) + `Left` inject -> `{"jsonrpc":"2.0","method":"Input.Left","id":1}` -> `-> KODI WebSocket`.
- **F77 — `Right` (`Navigate`):** `Right` TP (push; release unwired) + `Right` inject -> `{"jsonrpc":"2.0","method":"Input.Right","id":1}` -> `-> KODI WebSocket`.
- **F78 — `Context` (`Menus`):** `Context` TP (push; release unwired) + `Context` inject -> `{"jsonrpc":"2.0","method":"Input.ContextMenu","id":1}` -> `-> KODI WebSocket`.
- **F79 — `Back` (`Menus`):** `Back` TP (push; release unwired) + `Back` inject -> `{"jsonrpc":"2.0","method":"Input.Back","id":1}` -> `-> KODI WebSocket`.
- **F80 — `OSD` (`Menus`):** `OSD` TP (push; release unwired) + `OSD` inject -> `{"jsonrpc":"2.0","method":"Input.ShowOSD","id":1}` -> `-> KODI WebSocket`.
- **F81 — `Select` tap:** `Select TP` (push + release) -> `Select: tap Select, hold 600 ms Context` (`Hold-press`, `HOLD_MS = 600`, `REPEAT_MS = 0`, `MAX_MS = 10000`) Output 1 (`Tap`) sends `{"jsonrpc":"2.0","method":"Input.Select","id":1}` (also fired by `Select (tap)` inject) -> `-> KODI WebSocket`.
- **F82 — `Select` hold:** Held >= 600 ms, `Select: tap Select, hold 600 ms Context` Output 2 (`Hold`) sends `{"jsonrpc":"2.0","method":"Input.ContextMenu","id":1}` (also fired by `Select (hold)` inject) -> `-> KODI WebSocket`; subsequent release emits Output 3 (unwired).
- **F83 — `500` (`Play Media File`):** `Play 500 TP` (push; release unwired) + `Play 500` inject -> `KODI: Play 500` (`$string({"jsonrpc":"2.0","method":"Player.Open","params":{"item":{"file":$env("MEDIA_500_PATH")}},"id":1})`) -> `-> KODI WebSocket`.
- **F84 — `Control` (`Play Media File`):** `Play Control TP` (push; release unwired) + `Play Control` inject -> `KODI: Play Control` (`$string({"jsonrpc":"2.0","method":"Player.Open","params":{"item":{"file":$env("MEDIA_CONTROL_PATH")}},"id":1})`) -> `-> KODI WebSocket`.
- **F85 — `Hello` (`Test Notification`):** `Hello` inject (no TP button) -> `{"jsonrpc":"2.0","method":"GUI.ShowNotification","params":{"title":"Node-RED","message":"Hello from WyreStorm"},"id":1}` -> `-> KODI WebSocket`.

---

## NHD Discovery and Numbered Endpoints (`NHD-CTL-PROv2 Control`)

- **F86 — NHD discovery (`NHD Discovery (config get name)`):** `Discover 0.5s after deploy, then every 5 min` inject (`once: true`, `onceDelay: 0.5`, `repeat: 300`) and `NHD Discover` link-in (fed by `Connected?` on every socket connect) -> `Collapse discover requests (3s)` (`trigger`, first message passes at once, repeats ignored for 3 s) -> `NHD: config get name (start a new collection)` (`config get name`, resets `global.nhd.discovered`) -> `-> NHD Telnet`. Reply lines `<hostname>'s alias is <alias|null>` (apostrophe `'` or `’`; parser rule 11) -> `-> NHD Alias Line` -> `Collect hostname → alias` (`global.nhd.discovered[hostname] = alias`) -> `Wait until the lines stop (0.5s)` (`trigger`, `extend: true`) -> the named JSONata steps `Classify each alias`, `Find unrecognised aliases`, `Find TX/RX mismatches`, `Find duplicate numbers`, `Find gaps in the numbering`, `Compare counts with NHD_INPUTS / NHD_OUTPUTS`, `Build the endpoint map`, `Build the alias → number lookup`, `Join all problems` -> `Store global.nhd endpoints, ids and problems`. Naming convention (case-insensitive; the number is followed by `-` or ends the alias): `IN<n>` input on a TX/TRX hostname, `OUT<n>` output on an RX/TRX hostname, `USB<n>` USB endpoint on any hostname.
- **F87 — NHD size and discovery problems (`global.nhd.problems`):** count of inputs/outputs found differs from tab env `NHD_INPUTS` / `NHD_OUTPUTS`; gap in the numbering (`IN2 is missing (numbering has a gap)`); duplicate number (`IN1 is used by <a> and <b>`, both ignored in `endpoints`); `IN` on an RX or `OUT` on a TX hostname; unrecognised alias (`null` or not matching the convention, listed as `<hostname>: unrecognised alias <alias>`). Each discovery replaces the whole list.
- **F88 — `NHD problems` debug (the only active debug node):** `NHD Problems Changed` link-in -> `Summarise problems` (payload = `ok: ...` or one problem per line; `msg.status` red `<n> problem(s)` / green `endpoints ok`) -> `Only when problems change` (`rbe`) -> `NHD problems` (`active: true`, sidebar + node status from `msg.status`).
- **F89 — Numbered commands (`NHD Commands (by number)`):** link-ins `NHD: Route input → output`, `NHD: Clear output`, `NHD: USB n → input`, `NHD: Display on output`, `NHD: Display standby output`, `NHD: Video source switch input` -> one change node each (`NHD: matrix set <input> <output>`, ...) that looks `msg.input` / `msg.output` / `msg.usb` up in `global.nhd.endpoints`, lists unresolved endpoints in `msg.missing` and builds the command from the discovered alias -> `Endpoints known?` -> `-> NHD Telnet`. Replaces the per-route nodes (v14 `Route to OUT1-MAIN`, `Camera USB`, `OUT1-MAIN Display Power`, `IN1-PRESENT Input Port`, `Route to OUT2-COLLAB`); same commands on the wire for E4's aliases (`CameraUSB` is now `USB1-Camera`).
- **F90 — Unknown endpoint:** an endpoint number with no discovered alias (for example IN3, or IN1 after its alias was cleared) sends nothing; `Problem: no alias for the missing endpoints` adds `no alias for IN1` to `global.nhd.problems` (cleared by the next discovery that finds it) and `NHD problems` turns red. The room's `Expect → confirm` never sees the route confirmed, so the button feedback stays inactive and times out.

---

## Coverage Cross-Check

- **23 `ui command` nodes:** 13 on `AV Room Control` (F45–F59) + 10 on `Kodi Control` (F74–F84) = 23/23 mapped.
- **9 `ui feedback` nodes:** 4 Home (`BTN1-1`, `BTN1-2`, `BTN1-5`, `BTN1-6` in F60) + 5 Camera (`BTN2-1`..`BTN2-4`, `BTN2-7` in F61) = 9/9 mapped.
- **67 `inject` nodes:** 13 NHD (F2, F3, F62–F66, F86) + 23 APO (F5, F6, F67–F73) + 17 AV Room (F45–F61) + 14 Kodi (F8, F9, F74–F85) = 67/67 mapped.
- **3 poll chains:** NHD (F2), APO (F5), Kodi (F8) = 3/3 mapped.
- **37 parser switch rules + 3 online parsers:** NHD 13+1 (F10–F20, F86), APO 15+1 (F21–F35), Kodi 9+1 (F36–F44) = 100% mapped.
- **3 embedded component subflows (`hold-press` and `expect-confirm` `1.0.0`, `watchdog` `1.1.0`):** `hold-press` x5 (F50–F51, F56–F59, F81–F82), `expect-confirm` x2 (F60, F61), `watchdog` x3 (F1, F4, F7).
