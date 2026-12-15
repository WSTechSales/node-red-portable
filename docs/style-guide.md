# Node-RED AV Control Flow Style Guide v3

Dec 15, 2026

## What changed from v2

- **Workspace and targets:** updated for the shareable workspace: production target is a WyreStorm SYN-CTL controller with touch panel nodes (`ui command` / `ui feedback`), while local development uses the workspace's Node-RED container with the stand-in palette. Reference builds are described generically without site names.
- **Function nodes:** still avoided by default, with a narrow exception for specific tasks standard nodes can't express cleanly (such as volume slider handling), requiring a small single-purpose node, a descriptive name, and a non-empty Description (enforced by the validator).
- **Touch panel rules:** added `ui command` fields, `ui feedback` (full-object replace semantics, status IDs, `page`), sliders (dB values and matching range), panel feedback wiring from State Changes (plus 3 s deploy recompute), and the volume slider function-node exception; updated the touch panel checklist.
- **Known device quirks:** added the SW-640L-TX-W `STANDBY ON` after `SET SW INx` no-signal behavior.
- **Working with an AI agent:** replaced the Claude-specific section with an agent-neutral local loop (`runtime/nr export`, `tools/validate_flow.py` with `--panel` and `--base`, `runtime/nr deploy`, stand-in testing via `/panel-standin/state`, listing every device command with its API source, `Import > Replace` on the SYN-CTL, and hardware testing for timing).

## Purpose and scope

Every Node-RED control flow for WyreStorm systems follows one pattern:

- Buttons send one command per change node into a single paced connection per device.
- Every device reply is parsed into a global state object.

Production target: a WyreStorm SYN-CTL controller running Node-RED with WyreStorm's touch panel nodes (`ui command` and `ui feedback`), driving a SYN-TP10-B touch panel. Local development uses the workspace's Node-RED container with a stand-in palette that has the same two node types, so flows move to the controller unchanged.

Reference builds:

- **Single-device tab**, the model for controlling one device on its own tab.
- **The reference room**, the model for a complete room: a NetworkHD controller, a video bar, and a media player device tab plus an `AV Room Control` tab driven by a SYN-TP10-B touch panel.

Priorities, in order:

1. **Human readability.** Anyone opening the tab can see what each group does and what each button sends without opening a node.
2. **Performance.** One connection per device, paced commands, feedback only on real changes.
3. **Maintainability.** IPs in one place, stable node IDs, every new feature added the same way.

The guide covers devices controlled with Node-RED core nodes only: no contrib packages, and no function nodes except for a specific task standard nodes can't express cleanly, such as volume slider handling. Any allowed function node must be small, serve one purpose, be named for what it does, and explain why in its Description (the validator flags every function node and fails one with an empty Description). Touch panel `ui command` and `ui feedback` nodes from the panel's palette are the panel exception. Telnet/TCP is the default transport; WebSocket devices follow the same layers (see Device connection group).

When a rule here and a device's API disagree, the API wins, and the exception is written in that group's comment node.

## Flow architecture

Every device tab has the same layers:

- Control groups and polling send commands into one paced connection.
- Every reply is cleaned, parsed and stored in that device's global state.

[embedded content: device tab data path · commands, replies, state]

The dashed lines in the diagram are the two loops:

- Replies that change many things (SW, PRESET) trigger a re-query instead of being parsed.
- Toggles read the stored state to decide what to send.

A room tab sits on top of the device tabs. It holds the touch panel buttons and the room modes, and it links into each device's `<PREFIX> Telnet` (or `<PREFIX> WebSocket`) link in. It never opens a connection of its own:

```
Touch panel / inject -> Mode: <name> link out -> <Mode> (<PREFIX>) group, one per device -> change nodes -> -> <PREFIX> Telnet
```

## Groups

Every node lives in a group, and every group answers one question: what does this part of the tab do? There are three kinds.

**Control groups** hold buttons a person presses.

- They are named by function, in plain words: `Route to OUT1-MAIN`, `Camera Mode`, `Speaker Volume`, `Select (hold for Context)`.
- Use one group per output, zone or feature.
- Split a group once it passes about 8 rows.

**Infrastructure groups** move data and carry the device prefix. Every device tab has exactly these four:

| Group | Name pattern | Example |
| --- | --- | --- |
| Polling | `<PREFIX> Polling (re-sync)` | APO Polling (re-sync) |
| Connection | `<Model> Connection (${<PREFIX>_IP}:23)` | APO-VX20-UCv2 Connection (${APO\_IP}:23) |
| Connection (URL device) | `<Model> Connection (${<PREFIX>_URL})` | Kodi Connection (${KODI\_URL}) |
| Parser | `<PREFIX> Reply Parser -> global.<prefix>` | NHD Reply Parser -> global.nhd |
| State changes | `<PREFIX> State Changes (feedback out)` | KODI State Changes (feedback out) |

**Room groups** live only on a room tab (see Room tabs):

- `Touch Panel Buttons`, which holds the buttons.
- One mode group per mode per device, named `<Mode> (<PREFIX>)`, for example `Presentation Mode (NHD)` and `Presentation Mode (APO)`.

### Comment node per group

Every group opens with a comment node on its first row.

- Its **name** is a one-line instruction a person can act on (`Pick the source for OUT1`, `Ask the matrix for its state every 30s`).
- Its **info** holds the details: what the commands do, ordering rules, device quirks and anything undocumented in the API.
- On a group with touch panel buttons, the info lists every button path (`BTN2-7`) and what tap and hold do.

### Style and color

All groups use fill opacity `0.35`, label shown, and label color `#000000`.

Color means different things on the two kinds of tab:

- **Device tab** (a flow for one device, such as APO-VX20-UCv2 Control): color marks the group's role, so the same color means the same kind of thing on every device tab.
- **Room tab** (a flow that performs a task across several devices, such as AV Room Control): color marks the device each group controls, so you can see at a glance which device a group talks to. In the reference room, NHD groups are green and APO groups are blue, and the Touch Panel Buttons group is grey (system).

| Fill | Role on a device tab | Used for |
| --- | --- | --- |
| `#d1e7dd` green | Signal path | Video routing, device connection, reply parser |
| `#cfe2ff` blue | Displays, cameras and media | Display power (CEC), camera mode and presets, media player controls |
| `#fff3cd` yellow | Audio and feedback out | Speaker volume, audio output, mic source, state changes |
| `#e0cffc` purple | Layouts and scenes | Multiview, BYOD casting, on-screen guides |
| `#f8d7da` pink | Room modes | Conference / Presenter mode, when a single device tab holds them |
| `#e2e3e5` grey | System | Power, polling, test buttons, touch panel buttons |

To restyle a new group to match, select an existing group, right-click > Group > Copy Group Style, then Paste Group Style onto the new one.

## Nodes

A control row is always three nodes, left to right:

1. **inject** (the button)
2. **change** (the command)
3. **link out** (to the device's Telnet group)

When a touch panel button drives the same row, its `ui command` node sits directly under the inject and wires to the same node (see Touch panel buttons).

Each device has a short prefix used in every name: `MX`, `CAM`, `NHD`, `APO`, `KODI`, `SW640`.

### Naming

| Node | Pattern | Example |
| --- | --- | --- |
| Inject (button) | What a person would press | `IN2 -> OUT3`, `Standby`, `Volume Up` |
| ui command (touch panel) | `<inject name> TP` | `Volume Up TP`, `Manual TP` |
| Change (command) | `<PREFIX>: <Action>` | `APO: Camera Presenter Tracking` |
| Change (poll) | `<PREFIX>: <exact command>` | `APO: GET CAMERA_MODE`, `KODI: Player.GetActivePlayers` |
| Change (store) | `Store <state path>` | `Store apo.cameraMode` |
| Change (button timing) | What it marks | `Manual pressed`, `Mark as hold`, `Released: stop` |
| Link in | `<PREFIX> <destination>` | `APO Telnet`, `KODI WebSocket`, `NHD Poll Now`, `APO State Changed` |
| Link out | `-> <link in name>` | `-> APO Telnet` |
| Link out (room) | `<Kind>: <name>` | `Mode: Presentation Mode`, `Camera: Auto Framing`, `Volume: Up` |
| Link in (room mode group) | `<Mode> (<PREFIX>)` or `<link out name> (<PREFIX>)` | `Presentation Mode (NHD)`, `Camera: Preset 1 (APO)` |
| Trigger / delay | What it waits for | `Repeat 1s while held`, `Wait 5s for the bar to wake` |
| Switch (condition) | A yes/no question | `CameraUSB not on IN1-PRESENT?`, `Was it a tap?` |
| Debug | `<PREFIX> <what it shows>` | `APO raw replies`, `KODI unparsed / errors` |

Arrows are always ASCII `->`. Names say what happens, never how it is wired.

### Command change nodes

- **One command per change node.** Rule 1 sets `msg.payload` to the command, typed exactly as the API spells it (case included). For Telnet this is a plain string. For JSON-RPC it is a JSON object (see Device connection group). Rule 2 sets `msg.topic` to the node's own name, so debug output says which button fired.
- **Never put CR/LF in a command.** The connection group adds it.
- **Toggles are the only computed commands.** A toggle uses JSONata to read the device's reported state and send the opposite, for example `"SET AVMUTE out1 " & ($globalContext("mx.avMute.out1") = true ? "off" : "on")`. A toggle is always followed by a confirming GET, so its next press reads fresh state. The stored state is unknown until the first reply arrives, so poll it once right after deploy; if it is still unset when the button is pressed, send the GET instead of guessing ON or OFF.
- **No function nodes by default.** Change nodes with JSONata cover commands, parsing and state; trigger, switch and delay nodes cover button timing. Use a function node only for a specific task standard nodes can't express cleanly, such as volume slider handling. Keep it small and single-purpose, name it for what it does, and state why in its Description (the validator flags every function node and fails one with an empty Description).

### Order-sensitive commands

When commands must run in order (multiview: sources, then layout, then activate; APO: NORMAL mode, then preset), chain the change nodes left to right in one row.

- Each node wires to the link out **first**, then to the next change node, so commands enter the pacing queue in the right order.
- Chained nodes sit 290 px apart.
- A step that needs the device to settle (waking a video bar) uses a delay node named for what it waits for, such as `Wait 5s for the bar to wake`.

### Link nodes

Control groups never wire across groups. They reach the connection through a link out with the same name in every group, `-> <PREFIX> Telnet`.

Touch panels, dashboard buttons and room modes wire into a group's change nodes or a room link out, never into the TCP node.

**Every link out sits at its own position.** Two link outs stacked on the same x/y hide each other, and one can end up unlinked without anyone seeing it. (This happened on the `Wake (APO)` group in the reference room.)

## Touch panel buttons

Touch panel controls use the panel's `ui command` (input) and `ui feedback` (output) nodes.

**Placement:**

- Each `ui command` sits directly under the inject that does the same thing, 40 px lower, and wires to the same node.
- The inject stays, as the test button for when the panel isn't connected.
- A plain button wires only output 1 (push). Output 2 stays unwired.

Where a button lives depends on what it controls:

- **Room actions** (modes, camera modes, volume) go in the room tab's Touch Panel Buttons group.
- **Device-only remotes** (Kodi navigation) go in that device tab's control groups.

### ui command fields

- `tpId` is the panel ID as a **string** (a short number such as `"1"`; a number type is silently ignored by the controller).
- `path` is the exact button path from the panel design (`BTN2-5`, `Select`); the panel sends it verbatim.
- `buttonType` must be `"Button"` or `"Slider"` (any other value is silently ignored).
- `eventType` is `"push_release"` with `outputs` set to `2` for buttons that need Release (output 1 fires on push, output 2 on release); without it only Push is delivered.
- For a slider, set `minValue` and `maxValue`. The slider value arrives in `msg.websocket.originalData.value` (string), the button path in `msg.path`, and the event in `msg.websocket.originalData.event` (`"Push"` or `"Release"`).

### ui feedback

- Use the same `tpId` and `path` as the button's `ui command`.
- `msg.payload` must be an object `{status, text1, text2, value, page}`; sending a scalar only sets `value` and never changes the button highlight.
- **Replace semantics:** the panel replaces the button's state with what is sent, so every message must carry every field the button shows.
- `status` must be one of that button's own status IDs from the panel design (default two-state buttons use `1` = standby, `2` = selected); an unknown ID is silently ignored.
- Send `page` only when the user's action should navigate; never send `page` from background sync.

### Sliders

- Sliders show dB directly: `value` is the device dB, and `text1` shows the dB text (for example `"-30 dB"`).
- Match the slider's `minValue` and `maxValue` to the device range.

### Panel feedback

- Drive panel feedback from each device's State Changes link (`-> <PREFIX> State Changed`) on the room tab: a switch on `msg.topic` -> a change node building the full feedback object -> `ui feedback`.
- On panel connect or deploy, recompute feedback from globals using an inject set to fire once after 3 s through the same builder change nodes.

### Volume slider (the function-node exception)

- Dragging a volume slider and receiving device replies fight each other (the slider bounces). This is the one allowed function-node pattern: echo locally while dragging or holding, park the latest device value, and write it back once ~1.2 s after the last interaction.
- Keep the function node small and single-purpose, name it for what it does, and state why in its Description.
- Hold-to-repeat `VOL±` buttons stay on the guide's trigger-node pattern.

### Hold-to-repeat (volume, zoom)

Each repeating button uses three nodes in its row:

| Node | Name | Setting |
| --- | --- | --- |
| trigger | `Repeat <interval> while held` | Send the payload, then resend it every interval; reset on payload `stop` |
| trigger | `Stop after 10s` | Send nothing, then `stop` after 10 s; extend on each new message; reset on `stop`. This is a safety net if a release is lost |
| change | `Released: stop` | `msg.payload` = `stop`, wired to both triggers |

- The push output wires to both triggers.
- The release output wires to `Released: stop`.
- The test inject sends a single step straight to the link out.
- **The repeat interval is never faster than the device's pace.** The APO needs `Repeat 1s while held` at 1 msg/s; 0.5 s stacked commands in the queue and volume stopped responding.

### Tap and hold (Select / Context, Manual / Preset 1)

When one button does two things, the decision is made on release, so a tap never also fires the hold action:

| Step | Node | Setting |
| --- | --- | --- |
| Push | change `<Button> pressed` | `flow.<button>Press` = `short` |
| | trigger `Wait 600ms for a hold` | Send nothing, then `hold` after 600 ms; reset on `release` |
| Hold | change `Mark as hold` | `flow.<button>Press` = `long`, then on to the hold command |
| Release | change `<Button> released` | `msg.payload` = `release`, wired to the trigger (reset) and to the switch |
| | switch `Was it a tap?` | `flow.<button>Press` = `short` -> tap command |

- The tap and hold commands each get their own test inject.
- **Flow context is used only for button timing.** Device state always lives in `global.<prefix>`, written from replies.

## Room tabs

A room tab (`AV Room Control`) holds the touch panel and the room's modes. It holds no connections and stores no state.

- **Touch Panel Buttons group (grey):** one inject and `ui command` pair per button, each wired to a room link out:
  - `Mode: <name>` for whole-room modes (Wake, Sleep, Presentation Mode, Collaboration Mode)
  - `Camera: <mode>` for camera actions
  - `Volume: <step>` for volume
  - Group the buttons by panel page (BTN1 modes, BTN2 camera and volume). Split into one group per page once a page passes about 8 rows.
- **One group per mode per device**, named `<Mode> (<PREFIX>)` and colored by device. It contains:
  - a link in of the same name, linked from the room link out
  - the change nodes, chained in order
  - one link out `-> <PREFIX> Telnet`, linked to the device tab's link in

  A mode that touches two devices has two groups, one for each device.
- **Conditional commands** use a switch reading the device's global state, named as a question, for example `CameraUSB not on IN1-PRESENT?`, which reads `global.nhd`. Skip a command only when the stored state shows it is already done. When unsure, send it.
- **Modes can chain.** A mode group can end in a `Mode: <name>` link out to start another mode, for example `Wake (APO)` waits for the bar, then starts Presentation Mode.

## Device connection group

Each device gets exactly one connection group in the whole Node-RED workspace, and it is built the same way every time.

- A second TCP or WebSocket node to the same device is never added.
- New features link into the existing `<PREFIX> Telnet` (or `<PREFIX> WebSocket`) link in, even from another tab.

### Telnet devices

Command path, left to right on one row:

| # | Node | Name | Setting |
| --- | --- | --- | --- |
| 1 | link in | `<PREFIX> Telnet` | Receives every command for the device |
| 2 | change | `Append CR/LF` | `msg.payload` = JSONata `$string(payload) & "\r\n"` |
| 3 | delay | `Pace (<n> msg/s)` | Rate limit, queue (never drop). See Pacing |
| 4 | tcp request | `Telnet <Model> :23` | Server `${<PREFIX>_IP}`, port 23, keep connection open, return strings, split on `\n`, trim |

Reply path, continuing on the same row:

| # | Node | Name | Setting |
| --- | --- | --- | --- |
| 5 | change | `Normalize line endings` | JSONata `$replace($string(payload), /\r\n?/, "\n")` |
| 6 | split | `Split into lines` | Split string on `\n` |
| 7 | change | `Clean line (strip > prompt)` | JSONata `$trim($replace($string(payload), /^[\s>]+/, ""))` |
| 8 | link out | `-> <PREFIX> Parser` | To the reply parser |

Second row:

- **Debug `<PREFIX> raw replies`**, wired straight off the TCP node and left **off** in production. Turn it on first when troubleshooting.
- **Status node `<PREFIX> connection status`**, scoped to the TCP node and wired to a link out `-> <PREFIX> Online Parser`. Its green dot is the online signal.

Steps 5 to 7 are not optional. WyreStorm devices prefix replies with a `>` or `>>` Telnet prompt, end lines with CRLF, and pack several lines into one TCP chunk. Without these three steps every parser rule fails silently.

### WebSocket / JSON-RPC devices (Kodi)

Command path:

| # | Node | Name | Setting |
| --- | --- | --- | --- |
| 1 | link in | `<PREFIX> WebSocket` | Receives every request |
| 2 | delay | `Pace (<n> msg/s)` | Queue, never drop (Kodi: 10 msg/s) |
| 3 | websocket out | `WebSocket <Model> :<port>` | Client config `${<PREFIX>_URL}` |

Reply path, on the row below:

| # | Node | Name | Setting |
| --- | --- | --- | --- |
| 4 | websocket in | `<Model> replies` | Same client config |
| 5 | json | `Parse JSON` | To object |
| 6 | change | `Key reply (error, method or id)` | `msg.key` = the reply's `error`, else `method` (notifications), else `id` |
| 7 | link out | `-> <PREFIX> Parser` | To the reply parser |

Below those: raw replies debug (off), the status node to `-> <PREFIX> Online Parser`, and a catch node `Catch errors on this tab` to a debug `<PREFIX> node errors`.

Rules for JSON-RPC devices:

- **The websocket-client config node is scoped to the device tab** (not global), so it can read the tab's `<PREFIX>_URL`.
- **Commands are whole JSON-RPC objects**, one per change node, with no CR/LF: `{"jsonrpc":"2.0","method":"Input.Select","id":1}`.
- **Commands use `id` 1; polls use string ids named for the poll** (`poll_players`, `poll_app`), so the parser can tell a poll reply from a command acknowledgement.

### Pacing

- **Default 2 msg/s.** Every queue still drops nothing.
- **A device that needs settle time gets 1 msg/s** (APO-VX20-UCv2, camera mode changes). Name the delay with its real rate.
- **Never raise a pace without a test on the real device.** At 2 msg/s the APO accepted commands in the simulator but stopped changing volume on the real bar.
- **Fast APIs can go higher.** Kodi's JSON-RPC runs at 10 msg/s.

## Feedback and state

State is written only from device replies, never from commands sent, and lives in one global object per device. If a command fails, the state stays truthful.

### The state object

- **One object per device** in global context, named by the lowercase prefix: `global.mx`, `global.nhd`, `global.apo`, `global.kodi`. Use global (not flow) context, so room tabs and touch panels on other tabs can read it.
- **Store values, not flags.** Write `routes.out1 = "in2"` and `apo.cameraMode = "PRESENTER_TRACKING"`, never `in2ToOut1 = true` or `speakerTracking = true`. Mutually exclusive states then can't contradict each other. Booleans are only for true two-state values: `online`, `mute.zone1`, `avMute.out1`, `kodi.muted`.
- **Maps for numbered things.** Outputs, zones and windows live under one key, for example `routes: {out1: "in1", out2: "in3"}`.
- **Document the shape** in the tab info, for example `global.kodi = { online, player, playback, volume, muted }`.
- **Flow context is only for button timing** (tap/hold flags). It never holds device state.

### Parser group

1. Link in `<PREFIX> Parser` feeds one switch node, `Route by keyword`, set to stop at the first match.
2. **Rule 1 is always the blank rule** (`^\s*$` for Telnet, `^$` on `msg.key` for JSON-RPC), with its output left unwired so blank lines are dropped.
3. Add one regex rule per reply keyword, anchored and case-insensitive: `^AVMUTE\s`, `^(STANDBY|WAKE)!`, `^poll_app$`, `^Player\.On(Play|Resume|Pause|Stop)$`.
4. Replies that are acknowledgements with no state (`CEC_PWR`, JSON-RPC `id` 1) get their own rule with the output unwired, plus a comment saying so. They must not land in the error debug.
5. Chatty notifications the flow doesn't track get one **ignore rule** (unwired, with a comment) just above `otherwise`, so the error debug stays readable.
6. **The last rule is always `otherwise`**, wired to the debug `<PREFIX> unparsed / errors` and left **on**. Anything that shows up there is either a device error or a missing rule.

### Store nodes

Use one change node per keyword, named `Store <path>`. A map-style store uses four rules in this order:

| Rule | Sets | Example (AVMUTE) |
| --- | --- | --- |
| 1 | `msg.key` | `$lowercase($split($trim($$.payload), /\s+/)[1])` → `out1` |
| 2 | `msg.payload` | `$lowercase($split($trim($$.payload), /\s+/)[2]) = "on"` → `false` |
| 3 | `msg.topic` | `"mx.avMute." & key` → `mx.avMute.out1` |
| 4 | `global.<path>` | `$merge([$globalContext("mx.avMute"), {key: payload}])` |

A single-value store (power, online) skips rule 1 and sets the global path directly from `msg.payload`.

Normalize values that devices spell inconsistently inside rule 2: lowercase or uppercase them, and strip prefixes like `hdmi` from `hdmiin2`.

### Re-query pattern

When one reply changes many things or its format is uncertain, don't parse it. Re-ask with a GET whose reply format is known, and let the normal store nodes handle that reply:

- `SW` reply → `GET MP all` (handles `SET SW in1 all`).
- `PRESET` reply → link to `<PREFIX> Poll Now` (full re-sync).
- Kodi `Player.OnPlay/OnStop` → store the playback value, then `KODI Poll Now` for the player.
- Every toggle press → a confirming GET.

### State changes out

Every store node feeds one filter node, `Only real changes` (block unless the value changes, separate per `msg.topic`), then a link out `-> <PREFIX> State Changed`.

The State Changes group receives one message per real change, with `msg.topic` naming the state and `msg.payload` its new value. This is where touch panel and dashboard feedback is wired. The group also holds a `Show global.<prefix>` button that prints the whole state object.

## Polling

Every tracked state has a GET in the Polling group, which runs 3 seconds after deploy and then every 30 seconds. Polling catches changes made from the web UI, front panel or any other controller, and refills state after a Node-RED restart.

- **Trigger:** one inject, `Poll every 30s`, set to fire once after 3 s, then repeat every 30 s. The first poll also opens the connection.
- **On demand:** a link in, `<PREFIX> Poll Now`, feeds the same chain. The parser uses it after preset recalls.
- **One GET per change node**, chained top to bottom in one column. Each GET wires to the group's output first, then to the next GET.
- **Prefer `all` queries** (`GET MP all`, `GET VIDIN_SIG ALL`) over one query per output, so fewer commands go through the pacing queue.
- **Add the GET in the same change that adds the state.** A tracked state with no GET goes stale. If the device has no query for it, say so in the control group's comment.
- **Keep button presses ahead of the poll.**
  - On a device paced at 2 msg/s or faster, GETs wire straight to `-> <PREFIX> Telnet`. Keep the whole poll under about 10 s of queue time.
  - On a device paced at 1 msg/s (APO), every GET wires to a delay `Poll pace 3s` (rate 1 msg per 3 s, queue) and then to `-> <PREFIX> Telnet`. A button press then waits behind at most one GET instead of the whole burst; on the APO, mid-poll latency dropped from up to 9 s to under 1 s.
  - Keep GETs × 3 s under the 30 s poll interval (the APO has 9 GETs, 27 s).

## Layout grid

The tab reads like a page: control groups across the top in rows, infrastructure at the bottom, signal flowing left to right. Every node position sits on a 10 px grid (turn on Snap to grid in Settings > View).

### Tab layout

- **Three columns of groups**, starting at x ≈ 40, 720 px apart (x ≈ 40, 760, 1480). Wide groups (chained commands, the connection, tap/hold rows) span two columns.
- **Control groups first**, top to bottom by how often they're used: routing, then power and presets, then audio and displays, then special features.
- **Infrastructure last**, in this order: Polling (left) beside Connection (right), then Parser (left) beside State Changes (right).
- **About 30 px between group rows.**
- **Room tab:** the Touch Panel Buttons group runs across the top. Mode groups go below it, with each mode's device groups side by side (NHD left, APO right), in the order Wake, Presentation, Collaboration, Sleep, then single-device actions.

### Inside a control group

Positions are relative to the group's left edge (x) and top (y):

| Element | x | y |
| --- | --- | --- |
| Comment node | about +160 | +40 |
| Inject (button) | +116 | first row +90, then every 50 (every 80 when a `ui command` sits under it) |
| ui command | inject + 20 | inject + 40 |
| Change (command) | inject + 270 | same row |
| Next chained change | + 290 each | same row |
| Button timing (triggers, `Released: stop`) | between the button and its link out | one per 40 px, in the button's rows |
| Link out | right edge, about +670 | first row only, each at its own position |

There is one link out per destination per group, on the first row, and every change node in the group wires to it. A Touch Panel Buttons group has one room link out per button, beside that button's row.

### Inside infrastructure groups

- **Connection:** the whole command path on one row. The reply path continues on the same row for Telnet and goes on the row below for WebSocket. Debug, status and catch nodes go on the rows below that.
- **Parser:** link in and switch on the left, store nodes in one column at 50 px spacing in the switch's output order, and the filter with its link out to the right of the stores.
- **Polling:** inject and `Poll Now` link in on the left, GET column in the middle, then `Poll pace 3s` (if used) and the link out at the right of the first row.

## Configuration

Each device's address lives in exactly one place: a tab environment variable.

- **Telnet devices:** `<PREFIX>_IP`, for example `APO_IP = x.x.x.x`. The TCP node's server field is `${APO_IP}`.
- **URL devices:** `<PREFIX>_URL`, for example `KODI_URL = ws://x.x.x.x:9090/jsonrpc`. Node-RED only substitutes `${VAR}` when it fills the **whole** field, so `ws://${KODI_IP}:9090/jsonrpc` stays literal. Env vars that reference other env vars don't work either.

The connection group's title shows the variable, so readers know where the address comes from. Changing an address is one edit; never type an IP into a node.

**Tab info** (double-click the tab) holds three things, in this order:

1. What the tab controls: model and purpose. For a system with endpoints (NHD), include a table of alias, device and role.
2. Where the IP or URL is set.
3. The data path in one line each (control and feedback) and the shape of the device's global state object. A room tab lists its touch panel buttons and the link ins it uses on each device tab.

**Tabs:**

- One tab per device, named `<Model> Control`, holding that device's controls and its four infrastructure groups. A software endpoint uses its product name (`Kodi Control`).
- A room tab (`AV Room Control`) holds only touch panel buttons and modes, and links into each device tab's link in. It never opens its own connections.

## Checklists

### Add a control

- [ ] Find the control group it belongs in, or make a new one (name by function, color by role on a device tab or by device on a room tab, comment node on top).
- [ ] Copy an existing row: inject, change, wire to the group's link out.
- [ ] Rename the inject (button words) and the change node (`<PREFIX>: <Action>`); set the command and topic.
- [ ] Order-sensitive? Chain it left to right, link out first.
- [ ] Does the command change state? If so, complete "Track a new state" too.

### Add a touch panel button

- [ ] Add a `ui command` under the matching inject: `tpId` as a string (`"1"`), exact `path` from the panel design, `buttonType` (`"Button"` or `"Slider"`), and `push_release` with 2 outputs if Release is needed. Name it `<inject name> TP`.
- [ ] Plain button: wire output 1 to the same node as the inject. Hold-to-repeat or tap/hold: build that pattern in the row. (Use the volume slider function-node pattern only for a slider.)
- [ ] Room action? Use a room link out (`Mode:`, `Camera:`, `Volume:`) and one `<Mode> (<PREFIX>)` group per device it touches.
- [ ] Wire `ui feedback` (same `tpId` + `path`) on the room tab from `<PREFIX> State Changed` through a switch on `msg.topic` -> change node building the full feedback object (all fields the button shows, with a `status` ID from that button's statuses in the panel design), plus the 3 s deploy recompute inject.
- [ ] Update the panel manifest (`sites/<site>/panels/<panel>.json`) with the button's type and status IDs from the panel design (and copy/reload it in `runtime/data/panels/` when testing locally).
- [ ] Add the button path and its tap/hold behavior to the group comment and the tab info.
- [ ] Check every new link out is linked and sits at its own position.

### Track a new state

- [ ] Add a switch rule (`^KEYWORD\s`, ignore case) above the ignore rule and `otherwise`.
- [ ] Add one `Store <path>` change node following the four-rule pattern, wired to `Only real changes`.
- [ ] Add the GET to the Polling chain (through `Poll pace 3s` if the device has it), or note in the comment that the device has no query for it.
- [ ] Update the state shape in the tab info.
- [ ] Test: raw replies on, press the control, and confirm the reply stays out of `unparsed / errors` and appears under `Show global.<prefix>`.

### Add a new device

- [ ] New tab `<Model> Control`, with `<PREFIX>_IP` (or `<PREFIX>_URL`) in its environment variables.
- [ ] Build the four infrastructure groups as described above (or copy them from an existing device tab of the same transport, if you have one), then rename the prefix everywhere: groups, link names, store paths, `global.<prefix>`.
- [ ] Check the API for the reply format, prompt characters and line endings before writing parser rules.
- [ ] Set the pace from a test on the real device, and add `Poll pace 3s` if it needs 1 msg/s.
- [ ] Build control groups per the layout grid.
- [ ] Confirm the device allows the session (Telnet auth on the CAM-420-PTZ and APO, remote control enabled in Kodi).
- [ ] Write the tab info.

## Known device quirks

These were found while building WyreStorm's internal reference flows. Each one belongs in the relevant group's comment as well as here.

| Device | Quirk | Handled by |
| --- | --- | --- |
| All WyreStorm Telnet | Replies start with a `>` or `>>` prompt | `Clean line (strip > prompt)` |
| All WyreStorm Telnet | CRLF endings, several lines per TCP chunk, empty lines between | Normalize, split, blank-line rule |
| MX-0404-SCL | Route replies spelled both `MP in2 out1` and `MP hdmiin2 out1`, mixed case | Store node strips `hdmi`, lowercases |
| MX-0404-SCL | `AVMUTE` and `GET AVMUTE outX/all` work but aren't in the published API | Comment in AV Mute group |
| MX-0404-SCL | `CEC_PWR` only acknowledges; display state can't be read back | Ack rule, no state stored |
| MX-0404-SCL | API example uses `dual`, parameter list says `DUAL_VIEW` | `DUAL_VIEW` used |
| CAM-420-PTZ | Presets only recall in `NORMAL` mode | Set NORMAL before a preset |
| CAM-420-PTZ | Low-latency and HD setting changes reboot the camera | Avoid in modes |
| CAM-420-PTZ | Telnet authentication can be enabled | Check before connecting |
| SW-640L-TX-W | Multiview isn't available when both HDMI outputs are connected | Note in mode comment |
| SW-640L-TX-W | Auto-switching overrides manual source and layout selection | `SET AUTOSW_FN OFF` where manual control matters |
| SW-640L-TX-W | API v2.0 (FW 1.4.9+) has no volume step command (`VOLGAIN_INC`/`DEC` are SW-620 only) and no per-output mute (`SET AUDIO_MUTE ON|OFF` covers both outputs) | Volume Up/Down computed from `sw640.volume` (+/-5 dB, JSONata), falls back to `GET VOLGAIN_DATA` when unknown; polls through `Poll pace 2s` so presses read fresh state |
| SW-640L-TX-W | API v2.0 doesn't say which of `IN1`-`IN4` is which port; `USBNIC` only takes IN1/IN2 (USB-C) | A conference room build assumes IN1/IN2 = USB-C, IN3/IN4 = HDMI; untested |
| SW-640L-TX-W | No Telnet login setting in API v2.0; `TELNETS` (Telnet over TLS) must stay OFF for a plain TCP node | Noted in the connection comment |
| SW-640L-TX-W | Returns `STANDBY ON` after `SET SW INx` when the input has no signal (firmware behavior) | Report the state as returned; do not mask with a counter-command |
| NHD-CTL-PROv2 | Endpoints are addressed by alias; aliases change in the field | Aliases kept in change nodes only |
| NHD-CTL-PROv2 | Query results (`matrix video get`, `matrix usb get`) come as a header line plus bare `<TX> <RX>` lines with no keyword | Header ack rule; route-line rule `^\S+\s+\S+$` kept last, after `unknown command` |
| NHD-CTL-PROv2 | Sends a `Welcome to NetworkHD` banner on connect (not in the API; inferred) | Ack rule |
| NHD-CTL-PROv2 | Route mirrors (`matrix ... set`) and `notify video/endpoint` don't give full state | Re-query via `NHD Poll Now` |
| NHD-USB-TRX | Not named in API v6.7, but uses the same `matrix usb set/get` commands as other endpoints (confirmed by the integrator) | Standard `matrix usb` commands |
| NHD-510-TX | `video_source_switch` parameter list says `hdmi`/`usb-c`, example uses `HDMI`; no plain query | Lowercase used; state stored from the mirror reply |
| APO-VX20-UCv2 | API v1.1 says `SET STANDBY ON` = power on, but on the real bar `SET STANDBY OFF` wakes it and `ON` puts it in standby (field test, Oct 2026) | Reply `STANDBY OFF` stored as `power: "ON"`, `STANDBY ON` as `"STANDBY"` |
| APO-VX20-UCv2 | Presets and zoom only work in `NORMAL` camera mode | Set NORMAL before a preset (chained) |
| APO-VX20-UCv2 | No mic mute, speaker mute or input switching command in API v1.1; `SET AUDOUT_VOLUME <0-100>` marked not implemented | Volume up/down only; find the rest by testing with raw replies on |
| APO-VX20-UCv2 | Telnet authentication can be enabled (`TELNET_AUTH_FN`) | Flow assumes OFF |
| APO-VX20-UCv2 | Mic mute is undocumented in API v1.1 but exists: `SET MIC_MUTE ON|OFF`, `GET MIC_MUTE` (field test, Nov 5 2026). Reply format not confirmed | A conference room build parses `MIC_MUTE ON|OFF` as `apo.micMuted` and sends a confirming `GET MIC_MUTE` after every set; check with raw replies on |
| APO-VX20-UCv2 | With a Linux/PipeWire laptop on its USB, the bar's volume snaps back to silent after each change; fine from Windows (found on site Oct 8) | Host-side issue, not the flow; note in Speaker Volume group |
| APO-VX20-UCv2 | Needs about 1s between commands: at 2 msg/s volume commands stopped working (field test, Oct 8) | Pace 1 msg/s; space polling GETs (1 per 3s) so button presses never wait behind a GET burst |
| APO-VX20-UCv2 | APO-DG2 casting only works with `BYOD_EN ON`; dual-view can show local HDMI IN next to a wireless source (field test, Oct 8) | Turn BYOD on in any mode that should accept the dongle |
| APO-VX20-UCv2 | Output routing isn't in API v1.1: `SET SW GUIDE OUT1`, `SET SW IN1 OUT1` and `GET SW OUT1` work (reply `SW <source> OUT1`, the integrator, Oct 13). `SET SW IN2 OUT1` (USB-C IN, assumed) and `SET SW BYOD1 OUT1` (cast) follow the same pattern but are untested. The bar also auto-switches (last in, first out) | Comment in the Route to OUT1 group; poll `GET SW OUT1` |
| APO-VX20-UCv2 | Supports multiview on one screen, but API v1.1 has no multiview, layout or dual-view command (Nov 2026) | A room build relies on the bar's auto-switching for dual view; no multiview command is sent |
| Kodi (JSON-RPC over WebSocket :9090) | Node-RED only substitutes an env var that fills the whole field, so `ws://${KODI_IP}:9090/jsonrpc` stays literal | Tab env `KODI_URL` holds the full URL; websocket-client config scoped to the tab, path `${KODI_URL}`; requests use string ids (`poll_*`) so poll replies differ from command acks (id 1) |
| Touch panel `ui command` | Output 1 fires on push, output 2 on release (`push_release`) | Plain buttons wire output 1 only; hold patterns use both |
| Kodi (JSON-RPC over WebSocket :9090) | Sends notifications from every namespace (`Player.OnAVChange`, `GUI.*`, `Input.*`) the flow doesn't track | Ignore rule above `otherwise` |
| SW-620-TX-W | API v2.1 doesn't say which video input is `IN1`; its `USBNIC` command calls IN1 the USB-C IN and IN2 the USB HOST (HDMI IN side) (Nov 2026) | A conference room build assumes IN1 = USB-C, IN2 = HDMI; untested |
| SW-620-TX-W | `SET SW GUIDE` replies `SW GUIDE` with no output | Parser re-asks with `GET SW ALL` |
| SW-620-TX-W | With auto standby on (default, 120s), showing the Guide screen puts the switcher in standby and powers the display off over CEC; a timeout of 0 makes `SET SW GUIDE` go to standby at once | Noted in Route and BYOD mode comments |
| SW-620-TX-W | `GET AUDIO_MUTE` answers one line (`AUDIO_MUTE ON`) when both outputs match, two lines otherwise | Two parser rules |
| COM-MIC-HUB | Telnet is a Linux shell: login `admin` with an empty password, `/ #` prompt, commands echoed, `gbconfig` / `gbcontrol` commands | Login group (startup, on disconnect, on `Login incorrect`); clean line strips `/ #` |
| COM-MIC-HUB | Replies are bare values (`0`, `1`) with no keyword | `^[01]$` rule, safe only while no other command answers a bare 0/1 |
| COM-MIC-HUB | API PDF writes `--show –ceiling-mic-mute` with an en dash | Two hyphens used |
| CAM-420-PTZ | API v2.1 spells errors both `ERR_CAMERA_MODE_NOT_NORMAL` and `CAMERA_MODE_NOT_NORMAL` | Neither matches `^CAMERA_MODE\s`; both land in the error debug |

An undocumented command is tested with raw replies on before its parser rule is written.

## Working with an AI agent

An AI agent can't see the live Node-RED editor, so every change starts from the latest export and ends with `Import > Replace` on the SYN-CTL.

1. **Start from the latest export.** If the user edited in the local editor, run `runtime/nr export` first (or export from the SYN-CTL) so edits to `sites/<site>/flows/<name>.json` start from the newest export, never from the agent's own older copy.
2. **Make incremental edits that keep existing node IDs.** New nodes get a fresh ID prefix, and nothing unasked moves.
3. **Validate before deploying:** run `python3 tools/validate_flow.py` (Windows: `py -3 tools\validate_flow.py`) as `python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json [--base <previous export>]` and confirm it exits 0 (it checks panel manifests/statuses and flags function nodes, failing any with an empty Description). Also confirm every wire and link points at a real node, every link out has a matching link in, no groups overlap, and no two link outs share a position.
4. **Deploy to the local container:** if panel manifests changed, run `runtime/nr panels sites/<site>`; then run `runtime/nr deploy sites/<site>/flows/<name>.json`.
5. **Test against the stand-in:** press buttons on `http://127.0.0.1:1880/panel-standin/` (or run `runtime/nr press <tpId> <path>`) and inspect results with `runtime/nr state` and the Node-RED debug sidebar. Without hardware, start an in-container simulator (`runtime/nr sim start <profile>`), set `<PREFIX>_IP` to the printed `127.0.0.x` address (real port unchanged), deploy, and inspect state/traffic with `runtime/nr sim show <name>` (use `runtime/nr sim send <name> <line>` for unsolicited replies).
6. **Check cross-tab links from the link out side.** Exports can drop a device tab's link-in references to the room tab. Node-RED runs from the link outs, so those are what must be linked.
7. **Before delivering:** list every device command the flow sends with its API source (document + section), and list anything noticed but not changed (label mismatches, orphaned nodes, API inconsistencies) so the user decides.
8. **Deliver for `Import > Replace` on the SYN-CTL** (or WyreStorm's plugin deploy), then deploy and test with `<PREFIX> raw replies` on.
9. **Pacing and timing changes get a hardware test** before they count as done; the simulator accepts rates the real device doesn't.

### Open questions

- Move the CAM-420 Feedback tab onto this structure (AV Room Control moved in the reference room).
- Split the Touch Panel Buttons group by panel page once it grows further (it is past 8 rows in the reference room).
