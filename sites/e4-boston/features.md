# E4 Boston Feature Contract (from v14)

Source: `sites/e4-boston/source/E4 Boston v14.json` (519 entries total).

## Source Node Counts

Whole file (519 entries):

| Node type | Count |
| --- | --- |
| `tab` | 4 |
| `group` | 45 |
| `comment` | 48 |
| `change` | 157 |
| `inject` | 66 |
| `link out` | 60 |
| `link in` | 50 |
| `ui command` | 23 |
| `ui feedback` | 9 |
| `switch` | 13 |
| `debug` | 13 |
| `trigger` | 10 |
| `delay` | 5 |
| `rbe` | 3 |
| `status` | 3 |
| `split` | 2 |
| `tcp request` | 2 |
| `websocket-client` | 2 (1 tab-scoped on Kodi Control, 1 unused global) |
| `catch` | 1 |
| `json` | 1 |
| `websocket in` | 1 |
| `websocket out` | 1 |

Per tab (excluding `tab` nodes and the 1 global `websocket-client`):

- `NHD-CTL-PROv2 Control` (76): `change` 20, `comment` 9, `debug` 4, `delay` 1, `group` 9, `inject` 12, `link in` 5, `link out` 10, `rbe` 1, `split` 1, `status` 1, `switch` 1, `tcp request` 1, `trigger` 1.
- `APO-VX20-UCv2 Control` (123): `change` 51, `comment` 11, `debug` 4, `delay` 2, `group` 11, `inject` 23, `link in` 5, `link out` 11, `rbe` 1, `split` 1, `status` 1, `switch` 1, `tcp request` 1.
- `AV Room Control` (219): `change` 63, `comment` 19, `delay` 1, `group` 16, `inject` 17, `link in` 35, `link out` 29, `switch` 9, `trigger` 8, `ui command` 13, `ui feedback` 9.
- `Kodi Control` (96): `catch` 1, `change` 23, `comment` 9, `debug` 5, `delay` 1, `group` 9, `inject` 14, `json` 1, `link in` 5, `link out` 10, `rbe` 1, `status` 1, `switch` 2, `trigger` 1, `ui command` 10, `websocket in` 1, `websocket out` 1, `websocket-client` 1.

Known structural issues in v14 (preserved behavior noted below; structural flaws marked `v14 bug?`):

- **v14 bug? (overlapping groups, 3 validator errors):** `Camera USB (CameraUSB)` overlaps `Route to OUT1-MAIN`, `Route to OUT2-COLLAB` overlaps `IN1-PRESENT Input Port` (NHD tab), and `Play Media File` overlaps `Menus` (Kodi tab).
- **v14 bug? (orphan link-in, 1 validator warning):** `APO Poll Now` has no `link out` targeting it.
- **v14 bug? (unused global config):** global `websocket-client` (`ws://x.x.x.x:9090/jsonrpc`, id `ef52382f8d69a31a`) is unused.

---

## Infrastructure, Connections, Polling, and State Changes

- **F1 — NHD Telnet connection & framing:** Tab env `NHD_IP` (default `"NHD-IP-NOT-SET"`). `NHD Telnet` link-in -> `Append CR/LF` (`$string(payload) & "\r\n"`) -> `Pace (2 msg/s)` (rate 2 msg/1 s, queue) -> `Telnet NHD-CTL-PROv2 :23` (`${NHD_IP}:23`, sit/keep open, string, split `\n`, trim). Replies -> `Normalize line endings` (`\r\n?` -> `\n`) -> `Split into lines` (`\n`) -> `Clean line (strip > prompt)` (`$trim($replace($string(payload), /^[\s>]+/, ""))`) -> `-> NHD Parser`. Debug `NHD raw replies` (off). Status `NHD connection status` -> `-> NHD Online Parser`.
- **F2 — NHD startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `NHD Poll Now` link-in feeds `Collapse re-sync requests (3s)` (`trigger`: send nothing initially, send original msg after 3 s, `extend: false`) into the same poll chain. Chain in order -> `-> NHD Telnet`: (1) `matrix video get OUT1-MAIN OUT2-COLLAB`, (2) `matrix usb get CameraUSB`, (3) `config get devicelist`.
- **F3 — NHD state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> NHD State Changed` -> `NHD State Changed` link-in -> `NHD state changes` debug (on). Test inject `Show global.nhd` (`global.nhd`) -> `NHD global state` debug (on).
- **F4 — APO Telnet connection & framing:** Tab env `APO_IP` (default `"APO-IP-NOT-SET"`). `APO Telnet` link-in -> `Append CR/LF` -> `Pace (1 msg/s)` (rate 1 msg/1 s, queue) -> `Telnet APO-VX20-UCv2 :23` (`${APO_IP}:23`, sit/keep open, string, split `\n`, trim). Replies -> `Normalize line endings` -> `Split into lines` -> `Clean line (strip > prompt)` -> `-> APO Parser`. Debug `APO raw replies` (off). Status `APO connection status` -> `-> APO Online Parser`.
- **F5 — APO startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `APO Poll Now` link-in feeds the same chain (`v14 bug?`: orphan `link in`, nothing links to it). 10 GETs in order through `Poll pace 2.5s` (rate 1 msg/2.5 s, queue) -> `-> APO Telnet`: (1) `GET STANDBY`, (2) `GET CAMERA_MODE`, (3) `GET AUDOUT_VOLUME`, (4) `GET AUDOUT_TYPE`, (5) `GET MIC_SRC`, (6) `GET VIDIN_SIG ALL`, (7) `GET VIDOUT_CONNECT ALL`, (8) `GET BYOD_EN`, (9) `GET SHOWOSD GUIDE`, (10) `GET SW OUT1`.
- **F6 — APO state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> APO State Changed` -> `APO State Changed` link-in -> `APO state changes` debug (on). Test inject `Show global.apo` (`global.apo`) -> `APO global state` debug (on).
- **F7 — Kodi WebSocket connection & framing:** Tab env `KODI_URL` (default `"ws://DEVICE-IP-NOT-SET:9090/jsonrpc"`), used by tab-scoped `websocket-client` (`${KODI_URL}`). `KODI WebSocket` link-in -> `Pace (10 msg/s)` (rate 10 msg/1 s, queue) -> `WebSocket Kodi :9090`. `Kodi replies` -> `Parse JSON` (to object) -> `Key reply (error, method or id)` (`msg.key = $exists(payload.error) ? "error" : $exists(payload.method) ? payload.method : $exists(payload.id) ? $string(payload.id) : ""`) -> `-> KODI Parser`. Debug `KODI raw replies` (off). Status `KODI connection status` -> `-> KODI Online Parser`. `Catch errors on this tab` -> `KODI node errors` debug (on).
- **F8 — Kodi startup & periodic polling:** `Poll every 30s` inject (`once: true`, `onceDelay: 3`, `repeat: 30`) runs on deploy (+3 s) and every 30 s. `KODI Poll Now` link-in feeds the same chain. 2 requests in order -> `-> KODI WebSocket`: (1) `{"jsonrpc":"2.0","method":"Player.GetActivePlayers","id":"poll_players"}`, (2) `{"jsonrpc":"2.0","method":"Application.GetProperties","params":{"properties":["volume","muted"]},"id":"poll_app"}`.
- **F9 — Kodi state changes & inspection:** `Only real changes` (`rbe`, `septopics: true`) -> `-> KODI State Changed` -> `KODI State Changed` link-in -> `KODI state changes` debug (on). Test inject `Show global.kodi` (`global.kodi`) -> `KODI global state` debug (on).

---

## Reply Parsers (every `Route by keyword` branch + Online Parser)

### NHD Reply Parser (`msg.payload`, `checkall: false`)

- **F10 — NHD parser rule 1 (blank):** `^\s*$` (case-insensitive) -> unwired (dropped).
- **F11 — NHD parser rule 2 (error):** `^unknown command` -> `NHD unparsed / errors` debug.
- **F12 — NHD parser rule 3 (banner):** `^Welcome to NetworkHD` -> unwired (ack).
- **F13 — NHD parser rule 4 (query header):** `^matrix( \w+)? information:` -> unwired (ack).
- **F14 — NHD parser rule 5 (matrix set mirror):** `^matrix( \w+)? set\s` -> `-> NHD Poll Now` (re-query collapsed 3 s).
- **F15 — NHD parser rule 6 (notify):** `^notify (video|endpoint)\s` -> `-> NHD Poll Now` (re-query collapsed 3 s).
- **F16 — NHD parser rule 7 (CEC mirror):** `^config set device cec\s` -> unwired (ack).
- **F17 — NHD parser rule 8 (`video_source_switch=`):** `^config set device info video_source_switch=` -> `Store nhd.inputPort`: sets `global.nhd.inputPort[lowercase(lastToken)] = lowercase(match(/video_source_switch=\s*(\S+)/i))`, `topic = "nhd.inputPort." & key` -> `Only real changes`.
- **F18 — NHD parser rule 9 (`devicelist is`):** `^devicelist is\b` -> `Store nhd.endpointsOnline`: sets `global.nhd.endpointsOnline` to array of lowercased tokens after `"devicelist is"`, `topic = "nhd.endpointsOnline"` -> `Only real changes`.
- **F19 — NHD parser rule 10 (`<TX> <RX>` route line):** `^\S+\s+\S+$` -> `Store nhd.routes`: sets `global.nhd.routes[lowercase(token1)] = lowercase(token0)`, `topic = "nhd.routes." & key` -> `Only real changes`.
- **F20 — NHD parser rule 11 (`otherwise`) & online:** `else` -> `NHD unparsed / errors` debug. `NHD Online Parser` -> `Store nhd.online`: `global.nhd.online = ($$.status.fill = "green")`, `topic = "nhd.online"` -> `Only real changes`.

### APO Reply Parser (`msg.payload`, `checkall: false`)

- **F21 — APO parser rule 1 (blank):** `^\s*$` -> unwired (dropped).
- **F22 — APO parser rule 2 (`STANDBY`):** `^STANDBY\s` -> `Store apo.power`: `global.apo.power = (uppercase(token1) = "OFF" ? "ON" : "STANDBY")`, `topic = "apo.power"` -> `Only real changes`.
- **F23 — APO parser rule 3 (`CAMERA_MODE`):** `^CAMERA_MODE\s` -> `Store apo.cameraMode`: sets `global.apo.cameraMode = uppercase(token1)`, also updates `global.apo.preset = (payload = "NORMAL" ? global.apo.preset : "none")` (without emitting a separate `apo.preset` change message), `topic = "apo.cameraMode"` -> `Only real changes`.
- **F24 — APO parser rule 4 (`CAMERA_PRESET_LOAD`):** `^CAMERA_PRESET_LOAD\s` -> `Store apo.preset`: `global.apo.preset = token1` (string), `topic = "apo.preset"` -> `Only real changes`.
- **F25 — APO parser rule 5 (`AUDOUT_VOLUME`):** `^AUDOUT_VOLUME\s` -> `Store apo.volume`: `global.apo.volume = $number(token1)`, `topic = "apo.volume"` -> `Only real changes`.
- **F26 — APO parser rule 6 (`AUDOUT_TYPE`):** `^AUDOUT_TYPE\s` -> `Store apo.audioOutput`: `global.apo.audioOutput = uppercase(token1)`, `topic = "apo.audioOutput"` -> `Only real changes`.
- **F27 — APO parser rule 7 (`MIC_SRC`):** `^MIC_SRC\s` -> `Store apo.micSource`: `global.apo.micSource = uppercase(token1)`, `topic = "apo.micSource"` -> `Only real changes`.
- **F28 — APO parser rule 8 (`VIDIN_SIG`):** `^VIDIN_SIG\s` -> `Store apo.inputSignal`: `global.apo.inputSignal[lowercase(token1)] = (uppercase(token2) = "VALID")`, `topic = "apo.inputSignal." & key` -> `Only real changes`.
- **F29 — APO parser rule 9 (`VIDOUT_CONNECT`):** `^VIDOUT_CONNECT\s` -> `Store apo.outputConnected`: `global.apo.outputConnected[lowercase(token1)] = (uppercase(token2) = "CONNECTED")`, `topic = "apo.outputConnected." & key` -> `Only real changes`.
- **F30 — APO parser rule 10 (`BYOD_EN`):** `^BYOD_EN\s` -> `Store apo.byodEnabled`: `global.apo.byodEnabled = (uppercase(token1) = "ON")`, `topic = "apo.byodEnabled"` -> `Only real changes`.
- **F31 — APO parser rule 11 (`SHOWOSD`):** `^SHOWOSD\s` -> `Store apo.osd`: `global.apo.osd[lowercase(token1)] = (uppercase(token2) = "ON")`, `topic = "apo.osd." & key` -> `Only real changes`.
- **F32 — APO parser rule 12 (`REBOOT`):** `^REBOOT\b` -> unwired (ack).
- **F33 — APO parser rule 13 (`AUTO_STANDBY_FN`):** `^AUTO_STANDBY_FN\s` -> `Store apo.autoStandby`: `global.apo.autoStandby = uppercase(token1)`, `topic = "apo.autoStandby"` -> `Only real changes` (note: nothing in v14 sets or polls `AUTO_STANDBY_FN`).
- **F34 — APO parser rule 14 (`SW`):** `^SW\s` -> `Store apo.output`: `global.apo.output[lowercase(token2)] = uppercase(token1)`, `topic = "apo.output." & key` -> `Only real changes`.
- **F35 — APO parser rule 15 (`otherwise`) & online:** `else` -> `APO unparsed / errors` debug. `APO Online Parser` -> `Store apo.online`: `global.apo.online = ($$.status.fill = "green")`, `topic = "apo.online"` -> `Only real changes`.

### Kodi Reply Parser (`msg.key`, `checkall: false`)

- **F36 — Kodi parser rule 1 (blank key):** `^$` -> unwired (dropped).
- **F37 — Kodi parser rule 2 (`error`):** `^error$` -> `KODI unparsed / errors` debug.
- **F38 — Kodi parser rule 3 (command ack `1`):** `^1$` -> unwired (ack).
- **F39 — Kodi parser rule 4 (`poll_players`):** `^poll_players$` -> `Store kodi.player`: `global.kodi.player = ($count(payload.result) > 0 ? payload.result[0].type : "none")`, `topic = "kodi.player"` -> `Only real changes`.
- **F40 — Kodi parser rule 5 (`poll_app`):** `^poll_app$` -> `Store kodi.volume` (`payload.result.volume`) and `Store kodi.muted` (`payload.result.muted`) -> `Only real changes`.
- **F41 — Kodi parser rule 6 (`Player.OnPlay|Resume|Pause|Stop`):** `^Player\.On(Play|Resume|Pause|Stop)$` -> `Store kodi.playback` (`playing` / `playing` / `paused` / `stopped`) -> `Only real changes`, AND `-> KODI Poll Now`.
- **F42 — Kodi parser rule 7 (`Application.OnVolumeChanged`):** `^Application\.OnVolumeChanged$` -> `Store kodi.volume` (`payload.params.data.volume`) and `Store kodi.muted` (`payload.params.data.muted`) -> `Only real changes`.
- **F43 — Kodi parser rule 8 (other notifications):** `^(GUI|Input|System|VideoLibrary|AudioLibrary|Playlist|Player|Application|JSONRPC|Other)\.` -> unwired (ignore rule).
- **F44 — Kodi parser rule 9 (`otherwise`) & online:** `else` -> `KODI unparsed / errors` debug. `KODI Online Parser` -> `Store kodi.online`: `global.kodi.online = ($$.status.fill = "green")`, `topic = "kodi.online"` -> `Only real changes`.

---

## Room Controls, Modes, and Touch Panel (`AV Room Control`, `tpId: "1"`)

All `ui command` nodes on `AV Room Control` have `tpId: "1"`, `buttonType: "Button"`, `eventType: "push_release"`, `outputs: 2`.

- **F45 — `BTN1-1` Presentation Mode:** `Presentation Mode TP` (push output; release unwired) + `Presentation Mode` inject -> `Mode: Presentation Mode`:
  - NHD: `matrix set IN1-PRESENT OUT1-MAIN`; then `CameraUSB not on IN1-PRESENT?` (`global.nhd.routes.camerausb != "in1-present"`, true when unset) -> `matrix usb set IN1-PRESENT CameraUSB`.
  - APO (1 msg/s): `SET CAMERA_MODE PRESENTER_TRACKING`, then `SET BYOD_EN OFF`.
  - Feedback (instant): Home holds 8 s (`expect = "presentation"`): `BTN1-1 = "2"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera holds 8 s (`expectCamera = "PRESENTER_TRACKING"`): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`.
- **F46 — `BTN1-2` Collaboration Mode:** `Collaboration Mode T` (`v14 bug?`: truncated node name missing `P`; push output; release unwired) + `Collaboration Mode` inject -> `Mode: Collaboration Mode`:
  - NHD: `matrix set IN2-COLLAB OUT1-MAIN`, then `matrix set IN1-PRESENT OUT2-COLLAB`, then `CameraUSB not on IN1-PRESENT?` -> `matrix usb set IN1-PRESENT CameraUSB`.
  - APO (1 msg/s): `SET SW IN1 OUT1`, then `SET CAMERA_MODE AUTO_FRAMING`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home holds 8 s (`expect = "collaboration"`): `BTN1-1 = "1"`, `BTN1-2 = "2"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera holds 8 s (`expectCamera = "AUTO_FRAMING"`): `BTN2-1 = "2"`, `BTN2-2/3/4/7 = "1"`.
- **F47 — `BTN1-3` Wake:** `Wake TP` (push output; release unwired) + `Wake` inject -> `Mode: Wake`:
  - NHD: `config set device cec onetouchplay OUT1-MAIN`.
  - APO: links to `Mode: Presentation Mode` (runs both `Presentation Mode (NHD)` and `Presentation Mode (APO)`).
  - Feedback (instant): Home holds 15 s (`msg.delay = 15000`, `expect = "presentation"`): `BTN1-1 = "2"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "1"`; Camera holds 15 s (`msg.delay = 15000`, `expectCamera = "PRESENTER_TRACKING"`): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`. (`v14 bug?`: 15 s delay and comment reference Wake rebooting the bar, which was moved to `BTN1-6`).
- **F48 — `BTN1-4` Sleep:** `Sleep TP` (push output; release unwired) + `Sleep` inject -> `Mode: Sleep`:
  - NHD: `config set device cec standby OUT1-MAIN`, then `matrix set null OUT1-MAIN`, then `matrix set null OUT2-COLLAB`.
  - APO: nothing sent.
  - Feedback (instant): Home holds 8 s (`expect = "sleep"`): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "1"`, `BTN1-6 = "1"`.
- **F49 — `BTN1-5` Wake/Sleep Toggle:** `Wake/Sleep Toggle TP` (push output; release unwired) + `Wake/Sleep Toggle` inject -> `Room awake?` switch:
  - Evaluates `($out1 := $lookup($globalContext("nhd.routes"), "out1-main"); $exists($out1) and $out1 != "null")`.
  - If `true` -> `Mode: Sleep` (F48). Else -> `Mode: Wake` (F47).
  - (`v14 bug?`: comment states room is awake if `global.apo.power` is ON OR `out1-main` is not `"null"`, but `Room awake?` only checks `nhd.routes["out1-main"]`; `Mode: Wake` and `Mode: Sleep` each have duplicate `link out` nodes in `Touch Panel: Home (BTN1)`.)
- **F50 — `BTN1-6` APO (tap):** `APO TP` push sets `flow.apoModePress = "short"` and starts `Wait 600ms for a hold`; release (<600 ms) resets timer and `Was it a tap?` (`flow.apoModePress == "short"`) fires `Mode: APO` (also fired by `APO` inject):
  - NHD: `config set device cec onetouchplay OUT1-MAIN`, then `matrix set IN2-COLLAB OUT1-MAIN`, then `matrix set null OUT2-COLLAB`.
  - APO (1 msg/s): `SET SW GUIDE OUT1`, then `SET SHOWOSD GUIDE ON`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home holds 8 s (`expect = "apo"`): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "2"`.
- **F51 — `BTN1-6` APO with Reboot (hold):** If `APO TP` is held >= 600 ms, `Wait 600ms for a hold` fires `"hold"` -> `Mark as hold` sets `flow.apoModePress = "long"` and `msg.delay = 80000` -> `Mode: APO with Reboot` (also fired from `APO with Reboot (hold APO)` inject -> `Mark as hold`); subsequent release does nothing:
  - NHD: same 3 commands as F50 immediately.
  - APO: `REBOOT`, then `Wait 60s for the bar to reboot` (60 s delay), then `SET SW GUIDE OUT1`, then `SET SHOWOSD GUIDE ON`, then `SET BYOD_EN ON`.
  - Feedback (instant): Home holds 80 s (`msg.delay = 80000`, `expect = "apo"`): `BTN1-1 = "1"`, `BTN1-2 = "1"`, `BTN1-5 = "2"`, `BTN1-6 = "2"`.
- **F52 — `BTN2-1` Camera Auto Framing:** `Auto Framing TP` (push; release unwired) + `Auto Framing` inject -> `Camera: Auto Framing`:
  - APO: `SET CAMERA_MODE AUTO_FRAMING`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = "AUTO_FRAMING"`): `BTN2-1 = "2"`, `BTN2-2/3/4/7 = "1"`.
- **F53 — `BTN2-2` Camera Presenter Tracking:** `Presenter Tracking TP` (push; release unwired) + `Presenter Tracking` inject -> `Camera: Presenter Tracking`:
  - APO: `SET CAMERA_MODE PRESENTER_TRACKING`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = "PRESENTER_TRACKING"`): `BTN2-2 = "2"`, `BTN2-1/3/4/7 = "1"`.
- **F54 — `BTN2-3` Camera Gallery:** `Gallery TP` (push; release unwired) + `Gallery` inject -> `Camera: Gallery`:
  - APO: `SET CAMERA_MODE INDIVIDUALS_GALLERY`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = "INDIVIDUALS_GALLERY"`): `BTN2-3 = "2"`, `BTN2-1/2/4/7 = "1"`.
- **F55 — `BTN2-4` Camera Speaker Tracking:** `Speaker Tracking TP` (push; release unwired) + `Speaker Tracking` inject -> `Camera: Speaker Tracking`:
  - APO: `SET CAMERA_MODE SPEAKER_TRACKING`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = "SPEAKER_TRACKING"`): `BTN2-4 = "2"`, `BTN2-1/2/3/7 = "1"`.
- **F56 — `BTN2-5` Volume Up (hold-to-repeat):** `Volume Up TP` push starts `Repeat 1s while held` (sends immediately, then every 1 s; reset on `"stop"`) and `Stop after 10s` (extendable 10 s safety trigger sending `"stop"`); release sends `Released: stop` (`payload = "stop"`) to both triggers. `Volume Up` inject sends 1 step directly.
  - APO: `SET AUDOUT_VOLUME INC` per step. No panel feedback.
- **F57 — `BTN2-6` Volume Down (hold-to-repeat):** `Volume Down TP` push starts `Repeat 1s while held` and `Stop after 10s`; release sends `Released: stop` (`payload = "stop"`) to both triggers. `Volume Down` inject sends 1 step directly.
  - APO: `SET AUDOUT_VOLUME DEC` per step. No panel feedback.
- **F58 — `BTN2-7` Camera Manual Framing (tap):** `Manual TP` push sets `flow.apoManualPress = "short"` and starts `Wait 600ms for a hold`; release (<600 ms) resets timer and `Was it a tap?` (`flow.apoManualPress == "short"`) fires `Camera: Manual Framing` (also fired by `Manual` inject):
  - APO: `SET CAMERA_MODE NORMAL`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = (apo.cameraMode == "NORMAL" and apo.preset == "1") ? "PRESET1" : "NORMAL"`): `BTN2-7 = "3"` (if Preset 1) or `"2"` (if Normal), `BTN2-1/2/3/4 = "1"`.
- **F59 — `BTN2-7` Camera Preset 1 (hold):** If `Manual TP` is held >= 600 ms, `Wait 600ms for a hold` fires `"hold"` -> `Mark as hold` sets `flow.apoManualPress = "long"` -> `Camera: Preset 1` (also fired by `Preset 1 (hold Manual)` inject); subsequent release does nothing:
  - APO (1 msg/s): `SET CAMERA_MODE NORMAL`, then `SET CAMERA_PRESET_LOAD 1`.
  - Feedback (instant): Camera holds 8 s (`expectCamera = "PRESET1"`): `BTN2-7 = "3"`, `BTN2-1/2/3/4 = "1"`.
- **F60 — Home Touch Panel Feedback (`Touch Panel Feedback: Home`):**
  - Triggers: `NHD State Changed` and `APO State Changed` filtered by `Mode or power changed?` (`^(nhd\.routes\.out1-main|nhd\.routes\.out2-collab|apo\.power|apo\.output\.out1)$`; `v14 bug?`: `apo.power` and `apo.output.out1` are not read by any Home button expression), gated by `Not held by a press?` (`$flowContext("homeFeedbackHeld") = true` must be false); or `Release hold` (after 8 s / 15 s / 80 s hold expires); or `Refresh Home feedback` inject (`once: false`; `v14 bug?`: style guide specifies 3 s deploy recompute).
  - Outputs (`ui feedback`, `tpId: "1"`, statuses `"1"`/`"2"`):
    - `BTN1-1` (`Presentation Mode TP status`): `"2"` when `nhd.routes["out1-main"] == "in1-present"`, else `"1"`.
    - `BTN1-2` (`Collaboration Mode TP status`): `"2"` when `nhd.routes["out1-main"] == "in2-collab"` and `nhd.routes["out2-collab"] == "in1-present"`, else `"1"`.
    - `BTN1-5` (`Wake/Sleep Toggle TP status`): `"2"` when `nhd.routes["out1-main"]` exists and `!= "null"`, else `"1"`.
    - `BTN1-6` (`APO TP status`): `"2"` when `nhd.routes["out1-main"] == "in2-collab"` and `nhd.routes["out2-collab"] != "in1-present"`, else `"1"`.
- **F61 — Camera Touch Panel Feedback (`Touch Panel Feedback: Camera`):**
  - Triggers: `APO State Changed` filtered by `Camera mode or preset changed?` (`^apo\.(cameraMode|preset)$`), gated by `Not held by a press?` (`$flowContext("cameraFeedbackHeld") = true` must be false); or `Release hold` (after 8 s / 15 s hold expires); or `Refresh camera feedback` inject (`once: false`; `v14 bug?`: style guide specifies 3 s deploy recompute).
  - Outputs (`ui feedback`, `tpId: "1"`, statuses `"1"`/`"2"`/`"3"`):
    - `BTN2-1` (`Auto Framing TP status`): `"2"` when `apo.cameraMode == "AUTO_FRAMING"`, else `"1"`.
    - `BTN2-2` (`Presenter Tracking TP status`): `"2"` when `apo.cameraMode == "PRESENTER_TRACKING"`, else `"1"`.
    - `BTN2-3` (`Gallery TP status`): `"2"` when `apo.cameraMode == "INDIVIDUALS_GALLERY"`, else `"1"`.
    - `BTN2-4` (`Speaker Tracking TP status`): `"2"` when `apo.cameraMode == "SPEAKER_TRACKING"`, else `"1"`.
    - `BTN2-7` (`Manual TP status`): `"3"` when `apo.cameraMode == "NORMAL"` and `apo.preset == "1"`, `"2"` when `apo.cameraMode == "NORMAL"` (other preset), else `"1"`.

---

## Device-Tab Direct Test Injects (`NHD-CTL-PROv2 Control` & `APO-VX20-UCv2 Control`)

- **F62 — NHD `Route to OUT1-MAIN` injects:** `IN1-PRESENT` (`matrix set IN1-PRESENT OUT1-MAIN`), `IN2-COLLAB` (`matrix set IN2-COLLAB OUT1-MAIN`), `Clear` (`matrix set null OUT1-MAIN`) -> `-> NHD Telnet`.
- **F63 — NHD `Camera USB (CameraUSB)` inject:** `Link to IN1-PRESENT` (`matrix usb set IN1-PRESENT CameraUSB`) -> `-> NHD Telnet`.
- **F64 — NHD `OUT1-MAIN Display Power (CEC)` injects:** `Display On` (`config set device cec onetouchplay OUT1-MAIN`), `Display Off` (`config set device cec standby OUT1-MAIN`) -> `-> NHD Telnet`.
- **F65 — NHD `IN1-PRESENT Input Port` injects:** `Use HDMI` (`config set device info video_source_switch=hdmi IN1-PRESENT`), `Use USB-C` (`config set device info video_source_switch=usb-c IN1-PRESENT`) -> `-> NHD Telnet`.
- **F66 — NHD `Route to OUT2-COLLAB` injects:** `IN1-PRESENT` (`matrix set IN1-PRESENT OUT2-COLLAB`), `Clear` (`matrix set null OUT2-COLLAB`) -> `-> NHD Telnet`.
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
- **F81 — `Select` tap:** `Select` TP push sets `flow.kodiSelectPress = "short"` and starts `Wait 600ms for a hold`; release (<600 ms) resets timer and `Was it a tap?` (`flow.kodiSelectPress == "short"`) sends `{"jsonrpc":"2.0","method":"Input.Select","id":1}` (also fired by `Select (tap)` inject) -> `-> KODI WebSocket`.
- **F82 — `Select` hold:** If `Select` TP is held >= 600 ms, `Wait 600ms for a hold` fires `"hold"` -> `Mark as hold` sets `flow.kodiSelectPress = "long"` -> `{"jsonrpc":"2.0","method":"Input.ContextMenu","id":1}` (also fired by `Select (hold)` inject); subsequent release does nothing.
- **F83 — `500` (`Play Media File`):** `Play 500 TP` (push; release unwired) + `Play 500` inject -> `{"jsonrpc":"2.0","method":"Player.Open","params":{"item":{"file":"/var/home/ryan/Videos/500.mp4"}},"id":1}` -> `-> KODI WebSocket` (`v14 bug?`: change node named `KODI: Play Demo Video`, identical to `Control`).
- **F84 — `Control` (`Play Media File`):** `Play Control TP` (push; release unwired) + `Play Control` inject -> `{"jsonrpc":"2.0","method":"Player.Open","params":{"item":{"file":"/var/home/ryan/Videos/Control.mp4"}},"id":1}` -> `-> KODI WebSocket` (`v14 bug?`: change node named `KODI: Play Demo Video`, identical to `500`).
- **F85 — `Hello` (`Test Notification`):** `Hello` inject (no TP button) -> `{"jsonrpc":"2.0","method":"GUI.ShowNotification","params":{"title":"Node-RED","message":"Hello from WyreStorm"},"id":1}` -> `-> KODI WebSocket`.

---

## Coverage Cross-Check

- **23 `ui command` nodes:** 13 on `AV Room Control` (F45–F59) + 10 on `Kodi Control` (F74–F84) = 23/23 mapped.
- **9 `ui feedback` nodes:** 4 Home (`BTN1-1`, `BTN1-2`, `BTN1-5`, `BTN1-6` in F60) + 5 Camera (`BTN2-1`..`BTN2-4`, `BTN2-7` in F61) = 9/9 mapped.
- **66 `inject` nodes:** 12 NHD (F2, F3, F62–F66) + 23 APO (F5, F6, F67–F73) + 17 AV Room (F45–F61) + 14 Kodi (F8, F9, F74–F85) = 66/66 mapped.
- **3 poll chains:** NHD (F2), APO (F5), Kodi (F8) = 3/3 mapped.
- **35 parser switch rules + 3 online parsers:** NHD 11+1 (F10–F20), APO 15+1 (F21–F35), Kodi 9+1 (F36–F44) = 100% mapped.
