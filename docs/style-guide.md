# Node-RED AV Control Flow Style Guide v4

Dec 16, 2026

## What changed from v3

- **Reader and no-JS tabs:** written for a dealer/integrator tech who knows Node-RED but does not write JavaScript. Tabs carry no `function` nodes, and long JSONata expressions are split into named steps (one idea per change rule).
- **Component exception:** replaces the volume slider function-node exception. `function` nodes are allowed only inside reusable component subflows in `components/` (`Hold-press`, `Expect → confirm`, `Watchdog` and `Lock screen`; the volume slider is a future component under the same rules). Hold-to-repeat and tap/hold move to `Hold-press` (the trigger-node pattern stays documented as the legacy form).
- **Optimistic panel feedback:** panel feedback runs through `Expect → confirm`, one instance per panel page in a `Touch Panel Feedback: <page>` group. Pending expectations live in the component (flow context is for legacy button timing only), clear early on a matching device reply, and re-poll once on timeout before showing device truth.
- **Device health (watchdog) and retries:** every device tab has a `Watchdog` component (`components/watchdog.json`) in the Connection group, fed from the reply path after `Clean line` (or `Key reply` on WebSocket) and, for socket loss, from `<PREFIX> connection status` as a message with `msg.topic = "socket lost"`. The Watchdog is the only owner of online state: it goes offline once after `TIMEOUT_MS` (60000 ms, 2 poll cycles at 30 s polling) without a reply or on `socket lost` (`Offline`, `msg.payload = false`), and back online on the next reply (`Back online`, `msg.payload = true`), so a short socket drop recovers on the next poll. Its own status reads `"offline – no reply <s> s"` or `"offline – socket lost"`. Only the Watchdog's `Offline` / `Back online` feed `Store <prefix>.online` into `Only real changes` → `<PREFIX> State Changed`. On panels with frozen paths, offline drops that device's buttons to their inactive/off status (no new paths). No per-command Telnet retries.
- **General poll pacing:** `GETs × poll pace` stays under the poll interval (for example, APO: 10 GETs × 2.5 s = 25 s < 30 s); devices needing settle time keep ≥1 s between messages.
- **Modularity and site values:** device tabs are reusable modules with env vars for addresses and a documented link-in/link-out contract in tab info. The room tab holds everything site-specific; site values such as media paths live in env vars, never inside commands or JSONata. NetworkHD endpoint aliases no longer live in env vars (see the next bullet).
- **NHD endpoint discovery and numbered endpoints:** the NHD tab reads the saved endpoint aliases with `config get name` (on connect, after deploy and every 5 minutes) and follows a naming convention set in NetworkHD Console: `IN<n>...` is input n (TX hostname), `OUT<n>...` is output n (RX hostname) and `USB<n>...` is USB endpoint n (TX, RX or TRX); TRX satisfies either role, matching is case-insensitive, and the number must be followed by `-` or end the alias (`IN1-PRESENT`, `out2`, `USB1-Camera`). It stores `global.nhd.endpoints` (`{inputs:{"1":"IN1-PRESENT"}, outputs:{...}, usb:{...}}`) and always sends the exact discovered alias. The tab env vars `NHD_INPUTS` and `NHD_OUTPUTS` declare the system size. Room tabs refer to endpoints by number only (`msg.input`, `msg.output`, `msg.usb`); one generic command group on the NHD tab turns numbers into aliases, and replies that carry aliases are stored back by number (`global.nhd.routes.out1 = "in1"`). An endpoint number that has no discovered alias sends nothing and raises a problem (`no alias for IN3`); the button feedback stays inactive and times out.
- **Debug nodes:** all debug nodes stay wired in place. Each device tab has a boolean env var `DEBUG_RAW` (type `bool`, default `false`), and its `<PREFIX> raw replies` debug node ships active (`active: true`) behind a core switch `DEBUG_RAW enabled?`, so setting `DEBUG_RAW` to `true` in that tab's properties and deploying turns on raw reply output for that one device. Every other troubleshooting and state debug node ships disabled (`active: false`), with one exception: the NHD tab's **NHD problems** debug node is always active. It lists the discovery problems (count differs from `NHD_INPUTS` / `NHD_OUTPUTS`, gap in the numbering, duplicate number, TX/RX mismatch, unrecognised or `null` alias, unknown endpoint number) and turns its node status red.

## Purpose and scope

Every Node-RED control flow for WyreStorm systems follows one pattern:

- Buttons send one command per change node into a single paced connection per device.
- Every device reply is parsed into a global state object.

Production target: a WyreStorm SYN-CTL controller running Node-RED with WyreStorm's touch panel nodes (`ui command` and `ui feedback`), driving a SYN-TP10-B touch panel. Local development uses the workspace's Node-RED container with a stand-in palette that has the same two node types, so flows move to the controller unchanged.

Reference builds:

- **Reference driver** (`drivers/networkhd/nhd-ctl`), the bar for every Control driver: it meets the Reference Driver Checklist in `drivers/README.md`.
- **Reference site** (`sites/lock-demo`), the bar for a site: the reference driver's generated device tab, a room tab, the Lock screen and paged NHD components behind a SYN-TP10-B touch panel.
- **E4 Boston** (`sites/e4-boston`), the example of multi-device room modes: a NetworkHD controller, a video bar and a media player device tab plus an `AV Room Control` tab. It shows the room-mode patterns; it is not the bar for drivers.

Priorities, in order:

1. **Human readability.** Anyone opening the tab can see what each group does and what each button sends without opening a node.
2. **Performance.** One connection per device, paced commands, feedback only on real changes.
3. **Maintainability.** IPs in one place, stable node IDs, every new feature added the same way.

The guide is written for a dealer/integrator tech who knows Node-RED but does not write JavaScript. Tabs carry no `function` nodes: use Node-RED core nodes only (no contrib packages), touch panel `ui command` / `ui feedback` nodes (the panel exception), and reusable component subflows from `components/` (the component exception). Telnet/TCP is the default transport; WebSocket devices follow the same layers (see Device connection group).

When a rule here and a device's API disagree, the API wins, and the exception is written in that group's comment node.

## Flow architecture

Every device tab has the same layers:

- Control groups and polling send commands into one paced connection.
- Every reply is cleaned, parsed and stored in that device's global state.

[embedded content: device tab data path · commands, replies, state]

The dashed lines in the diagram are the two loops:

- Replies that change many things (SW, PRESET) trigger a re-query instead of being parsed.
- Toggles read the stored state to decide what to send.

A room tab sits on top of the device tabs. It holds the touch panel buttons and the room modes, and it links into each device's `<PREFIX> Telnet` (or `<PREFIX> WebSocket`) and `<PREFIX> Poll Now` link ins. It never opens a connection of its own:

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
- `Touch Panel Feedback: <page>`, one group per panel page, holding that page's `Expect → confirm` component, `To expect/confirm state` adapter, `msg.payload.key` switch, builder change nodes, and `ui feedback` nodes.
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
- **Room tab** (a flow that performs a task across several devices, such as AV Room Control): color marks the device each group controls, so you can see at a glance which device a group talks to. In E4 Boston, NHD groups are green and APO groups are blue, and the Touch Panel Buttons group is grey (system).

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
| Component instance | What the button, page, or watchdog does | `Select: tap Select, hold 600 ms Context`, `Feedback: Main`, `APO Watchdog` |
| Change (command) | `<PREFIX>: <Action>` | `APO: Camera Presenter Tracking` |
| Change (poll) | `<PREFIX>: <exact command>` | `APO: GET CAMERA_MODE`, `KODI: Player.GetActivePlayers` |
| Change (store) | `Store <state path>` | `Store apo.cameraMode`, `Store apo.online` |
| Change (legacy button timing) | What it marks | `Manual pressed`, `Mark as hold`, `Released: stop` |
| Link in | `<PREFIX> <destination>` | `APO Telnet`, `KODI WebSocket`, `NHD Poll Now`, `APO Online Parser`, `APO State Changed` |
| Link out | `-> <link in name>` | `-> APO Telnet` |
| Link out (room) | `<Kind>: <name>` | `Mode: Presentation Mode`, `Camera: Auto Framing`, `Volume: Up` |
| Link in (room mode group) | `<Mode> (<PREFIX>)` or `<link out name> (<PREFIX>)` | `Presentation Mode (NHD)`, `Camera: Preset 1 (APO)` |
| Trigger / delay | What it waits for | `Wait 5s for the bar to wake` |
| Switch (condition) | A yes/no question | `CameraUSB not on IN1-PRESENT?`, `Was it a tap?` |
| Debug | `<PREFIX> <what it shows>` | `APO raw replies`, `KODI unparsed / errors` |

Arrows are always ASCII `->`. Names say what happens, never how it is wired.

### Command change nodes

- **One command per change node.** Rule 1 sets `msg.payload` to the command, typed exactly as the API spells it (case included). For Telnet this is a plain string. For JSON-RPC it is a JSON object (see Device connection group). Rule 2 sets `msg.topic` to the node's own name, so debug output says which button fired. The NHD tab's numbered command builders are the one variation: their first rules look the endpoint numbers up in `global.nhd.endpoints` (`msg.inAlias`, `msg.outAlias`, `msg.usbAlias`), list any number without an alias in `msg.missing`, and only then build `msg.payload` from those variables. A shared `Endpoints known?` switch sends the command to `<PREFIX> Telnet` only when `msg.missing` is empty.
- **Never put CR/LF in a command.** The connection group adds it.
- **No per-command Telnet retries.** Commands set absolute states; if a command is missed, the next poll (or an `Expect → confirm` timeout re-poll) corrects it.
- **Toggles are the only computed commands.** A toggle uses JSONata to read the device's reported state and send the opposite, for example `"SET AVMUTE out1 " & ($globalContext("mx.avMute.out1") = true ? "off" : "on")`. A toggle is always followed by a confirming GET, so its next press reads fresh state. The stored state is unknown until the first reply arrives, so poll it once right after deploy; if it is still unset when the button is pressed, send the GET instead of guessing ON or OFF.
- **Readable JSONata, no function nodes on tabs.** Change nodes with JSONata cover commands, parsing and state, while component subflows handle multi-step button timing and optimistic feedback. Keep JSONata expressions short and readable at a glance — one idea per change rule, splitting long expressions into named steps. Tabs carry no `function` nodes; `function` nodes live only inside `components/` subflows (see Components).

### Order-sensitive commands

When commands must run in order (multiview: sources, then layout, then activate; APO: NORMAL mode, then preset), chain the change nodes left to right in one row.

- Each node wires to the link out **first**, then to the next change node, so commands enter the pacing queue in the right order.
- Chained nodes sit 290 px apart.
- A step that needs the device to settle (waking a video bar) uses a delay node named for what it waits for, such as `Wait 5s for the bar to wake`.

### Link nodes

Control groups never wire across groups. They reach the connection through a link out with the same name in every group, `-> <PREFIX> Telnet`.

Touch panels, dashboard buttons and room modes wire into a group's change nodes or a room link out, never into the TCP node.

**Every link out sits at its own position.** Two link outs stacked on the same x/y hide each other, and one can end up unlinked without anyone seeing it. (This happened on a `Wake (APO)` group.)

## Components

Integrators should never have to read or write JavaScript on a flow tab. Any logic that core nodes cannot express cleanly lives inside reusable component subflows in `components/` (see `components/README.md`).

### Component rules (the component exception)

- **`function` nodes are allowed only inside `components/` subflows**, never on tabs.
- Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui` and `nhd-videowall-ui`.
- Six helpers are duplicated between `nhd-matrix-ui` and `nhd-videowall-ui`: `readPosInt`, `readMs`, `displayLabel`, `sortedNumericKeys`, `parseRouteInput`, and `clearAllHolds`. (`clearAllHolds` differs only in signature: `nhd-matrix-ui` passes `state`, `nhd-videowall-ui` closes over it.) Sharing them waits for a third NHD UI component. See [ADR 0021](adr/0021-single-function-node-for-stateful-ui-components.md).
- Every component subflow carries:
  - A semver string in `meta.version` (for example `1.0.0`).
  - A changelog in its Description (`info`).
  - `category` set to `"AV components"`.
  - Colour `#d1c4e9`.
- **Embedded copies and drift:** each site flow embeds a copy of the subflows it uses; `tools/validate_flow.py` checks embedded copies against `components/` and reports drift.
- **Stateful UI components act only on what the panel last drew.** Keep a snapshot of the drawn controls (`state.shown`), and on every Push check it before you emit. Drop a press whose control changed since the last draw, and cancel holds when the selection, page or device state changes under them. Put this in from the first commit of a new UI component. Q39 and Q41 took 8 and 6 review rounds rediscovering it one symptom at a time.
- **Try a new interaction pattern on the panel before building specs and a formal verifier for it.** A stand-in flow or a panel mock deployed to the bench is enough. ADR 0025's target-first routing was built three times over (Q38, Q39, Q47), then rebuilt source-first (ADR 0026) after one look at the bench.
- **Instance naming:** name each component instance on the tab for what that button, page, or watchdog does, never just the component type — for example `Select: tap Select, hold 600 ms Context`, `Feedback: Main`, or `APO Watchdog`.

### Current components

All four ship under category `AV components`, colour `#d1c4e9`, and semver `meta.version` (`Hold-press` and `Expect → confirm` `1.0.0`, `Watchdog` `1.1.0`, `Lock screen` `2.0.0`):

- **Hold-press** (`components/hold-press.json`):
  - **Input:** `ui command` push/release (`eventType: "push_release"`, 2 outputs).
  - **Outputs:** output 1 `Tap` (released before `HOLD_MS`), output 2 `Hold` (at `HOLD_MS`, then every `REPEAT_MS` if non-zero), output 3 `Released after hold` (on release after hold or at `MAX_MS`).
  - **Defaults:** `HOLD_MS` `600`, `REPEAT_MS` `0`, `MAX_MS` `10000`.
  - **Repeat-only (`HOLD_MS = 0`):** `Hold` immediately on Push, repeat every `REPEAT_MS`, never `Tap`, `Released after hold` on Release (volume ±). `REPEAT_MS` must stay ≥ the device's pace, and `MAX_MS` stops runaway repeats if a release is lost.
  - **Status:** `idle` / `held`.
- **Expect → confirm** (`components/expect-confirm.json`): drives optimistic touch panel feedback per panel page without storing held feedback in flow context.
  - **Inputs:** `msg.topic` `"expect"` `{key, value, timeoutMs}` / `"state"` `{key, value}` (value may be `"offline"`).
  - **Outputs:** output 1 `Show` `{key, value, pending}`; output 2 `Timed out` `{key, expected, actual}`, then output 1 emits last real value `pending: false`. On multi-device pages, route `Timed out` through a `switch` on `msg.payload.key` prefix (e.g. `apo.` / `nhd.` / `kodi.`) -> each device's `<PREFIX> Poll Now` link out.
  - **Defaults:** `DEFAULT_TIMEOUT_MS` `8000`.
  - **Status:** `"<n> pending"`.
- **Watchdog** (`components/watchdog.json`, `1.1.0`): the only owner of `global.<prefix>.online`, in the Connection group. A three-state machine (`waiting` after deploy, `online`, `offline`).
  - **Input:** every device reply (resets the timer), wired from the reply path after `Clean line (strip > prompt)` (or `Key reply` on WebSocket), and socket loss: a message with `msg.topic = "socket lost"` from `<PREFIX> connection status`.
  - **Outputs:** output 1 `Offline` `msg.payload = false` once when it goes offline (`TIMEOUT_MS` (`60000`) of silence, or `socket lost` while waiting or online; repeated `socket lost` while offline does nothing); output 2 `Back online` `msg.payload = true` on the first reply after deploy or after offline.
  - **Status:** `waiting` / `online` / `"offline – no reply <s> s"` / `"offline – socket lost"` (set by the component itself).
- **Lock screen** (`components/lock-screen.json`, `2.0.0`) submits the fourth digit automatically. Set `LOCK` to the keypad number and `PIN` to a tab reference such as `${LOCK1_PIN}`.
  - Wire Push for `LOCK<n>_K1` through `K9`, `RELOCK` and called-mode `BACK`. Wire both `push_release` outputs for `DEL` directly to the lock. The component times Delete and idle clearing.
  - Wire display and page outputs to `LOCK<n>_PIN` (status 1 normal, 2 red for errors and lockout). Leave `RETURN_PAGE` blank for home mode and set `LOCK_PAGE` for relocking. In called mode set `RETURN_PAGE` to the caller.
  - Use a Local page flip to open the keypad. Only the component may send the protected page ID; `validate_flow.py --panel` fails on any route from the first page to it that skips the PIN (ADR 0015). See the [two-keypad example](../components/README.md#lock-screen).

### Future components

- **Volume slider** (local echo while dragging or holding, park the latest device value, write back once ~1.2 s after the last interaction) will be added to `components/` under the same component rules.

## Touch panel buttons

Touch panel controls use the panel's `ui command` (input) and `ui feedback` (output) nodes.

**Placement:**

- Each `ui command` sits directly under the inject that does the same thing, 40 px lower, and wires to the same node.
- The inject stays, as the test button for when the panel isn't connected.
- A plain button wires only output 1 (push). Output 2 stays unwired.

Where a button lives depends on what it controls:

- **Room actions** (modes, camera modes, volume) go in the room tab's Touch Panel Buttons group.
- **Device-only remotes** (Kodi navigation) go in that device tab's control groups.

### Component IDs and panel paths

Synergy Designer calls a page or control's identifier **Component ID** (serialized as `tab.componentID` on pages and `button.path` on controls). Because `ui command` and `ui feedback` match only on `(tpId, path)` and ignore `pagePath`, follow this hybrid naming convention on new panels and `.wtp` redesigns:

| Element | Format | Examples | Notes |
| --- | --- | --- | --- |
| Page (`tab.componentID` / `pagePath`) | `P<page>` | `P1`, `P2`, `P3` | Short IDs for Synergy Designer thumbnails and `pageFlipToId`. |
| Single-page, site-specific button | `P<page>B<n>` | `P1B1`, `P2B3` | Positional; never reuse a page-numbered ID on a different page. |
| Single-page, site-specific slider | `P<page>S<n>` | `P2S1` | Positional; `S` separates sliders from buttons. |
| Multi-page, site-specific control | `P0B<n>` / `P0S<n>` | `P0B1`, `P0S1` | Shared across pages in one `.wtp`; all occurrences must have identical `type` and `statuses`. |
| Reusable button (across `.wtp` files) | `<SCOPE>_<ACTION>` | `KODI_UP`, `APO_CAM_AUTO`, `ROOM_POWER` | Uppercase with underscores; prefix with the device's uppercase **Prefix** (`KODI`, `APO`, `NHD`) or `ROOM` / `NAV` so reusable components never collide. |
| Reusable slider (across `.wtp` files) | `<SCOPE>_<NAME>_SLD` | `APO_VOL_SLD`, `ROOM_VOL_SLD` | Same uppercase `<SCOPE>_...` rule, ending in `_SLD`. |
| Repeated reusable component | `<SCOPE><n>_<ACTION>` | `LOCK1_RELOCK`, `LOCK2_PIN` | Several copies of one component in a `.wtp`; number every copy, even when there is only one. |
| Decorative or local-only `pageFlip` button (new panels) | `P<page>_<NAME>` | `P1_TITLE`, `P3_MODE_VW` | Non-empty Component ID avoids the SYN-TP10-B highlighted outline (blank `""` remains valid on legacy imported `.wtp` files). |

- **Style-guide convention only:** this naming rule is not a hard validator error, so imported dealer `.wtp` files with frozen paths still pass `tests/check.sh`. Existing sites keep their frozen paths until their panel is redesigned.

### ui command fields

- `tpId` is the panel ID as a **string** (a short number such as `"1"`; a number type is silently ignored by the controller).
- `path` is the exact button path from the panel design (`BTN2-5`, `Select`); the panel sends it verbatim.
- `buttonType` must be `"Button"` or `"Slider"` (any other value is silently ignored).
- `eventType` is `"push_release"` with `outputs` set to `2` for buttons that need Release (output 1 fires on push, output 2 on release); without it only Push is delivered.
- For a slider, set `minValue` and `maxValue`.
- Every press carries the button path in `msg.path`, the event in `msg.websocket.originalData.event` (`"Push"` or `"Release"`) and a slider value in `msg.websocket.originalData.value` (string). Read only those. `msg.payload` holds the raw WebSocket data, and a flow that reads `msg.payload.path` or `msg.payload.event` ignores every press on the SYN-CTL (the Lock screen 1.0.0 bug, found on hardware).

### ui feedback

- Use the same `tpId` and `path` as the button's `ui command`.
- `msg.payload` must be an object `{status, text1, text2, value, page}`; sending a scalar only sets `value` and never changes the button highlight.
- **Replace semantics:** the panel replaces the button's state with what is sent, so every message must carry every field the button shows.
- `status` must be one of that button's own status IDs from the panel design (default two-state buttons use `1` = standby, `2` = selected); an unknown ID is silently ignored.
- Send `page` only when the user's action should navigate; never send `page` from background sync.
- **Offline on frozen paths:** when a device goes offline (`global.<prefix>.online = false`, arriving as `Show` `{key, value: "offline", pending: false}`), show it by dropping that device's buttons to their inactive/off `status` (such as `1`). Never add new paths to a panel with frozen paths.

### Sliders

- Sliders show dB directly: `value` is the device dB, and `text1` shows the dB text (for example `"-30 dB"`).
- Match the slider's `minValue` and `maxValue` to the device range.
- Dragging a slider while receiving device replies causes bounce; local-echo / ~1.2 s settle logic will live in a future volume-slider component under `components/`, never as a bare `function` node on a tab.

### Panel feedback

- Use one `Touch Panel Feedback: <page>` group per panel page on the room tab, holding one `Expect → confirm` instance (`components/expect-confirm.json`) for that page.
- Button presses send `msg.topic = "expect"` with `{key, value, timeoutMs}` (`DEFAULT_TIMEOUT_MS = 8000`) to `Expect → confirm` for optimistic feedback.
- **State adapter (`To expect/confirm state`):** `<PREFIX> State Changed` emits `msg.topic` = state path and `msg.payload` = value. Wire it (plus a once-after-3 s deploy/connect recompute inject from `global.<prefix>`) through a change node named `To expect/confirm state` setting `msg.payload` = `{key: msg.topic, value: msg.payload}` and `msg.topic` = `"state"` (payload rule first, topic rule second) into `Expect → confirm`.
- **Offline fan-out:** when `<prefix>.online` goes `false` (`msg.topic = "<prefix>.online"`, `msg.payload = false`), use a simple switch + change node pattern to feed `msg.topic = "state"` with `{key, value: "offline"}` for each of that device's keys on the page into `Expect → confirm`.
- Pending expectations live inside `Expect → confirm` — never in flow context. A matching device reply clears the expectation early; a differing or `"offline"` state waits until timeout.
- **Timed out routing:** on a single-device page, wire output 2 (`Timed out` `{key, expected, actual}`) straight to `-> <PREFIX> Poll Now`. On pages that use several devices, wire output 2 through a `switch` on `msg.payload.key` prefix (for example `apo.`, `nhd.`, `kodi.`) -> each device's `-> <PREFIX> Poll Now` link out. After `Timed out`, output 1 (`Show`) emits the last real value with `pending: false`.
- Wire output 1 (`Show` `{key, value, pending}`) through a `switch` on `msg.payload.key` -> change node building the full `{status, text1, text2, value, page}` feedback object -> `ui feedback`.

### Tap, hold and repeat

New buttons use **Hold-press** (`components/hold-press.json`) instead of multi-node timing rows on the tab:

- Wire `ui command` (push and release outputs) into a `Hold-press` instance named for what the button does (for example `Select: tap Select, hold 600 ms Context` or `Volume Up: repeat 1s while held`).
- **Tap and hold:** leave `HOLD_MS = 600`, `REPEAT_MS = 0`, `MAX_MS = 10000`. Wire output 1 (`Tap`) and output 2 (`Hold`) to the command change nodes or room link outs, and output 3 (`Released after hold`) if needed.
- **Hold-to-repeat (volume ±):** set `HOLD_MS = 0` (repeat-only) and `REPEAT_MS` ≥ the device's pace (`MAX_MS = 10000`). `Hold` (output 2) fires immediately on Push and repeats every `REPEAT_MS` until Release, `Tap` (output 1) never fires, and `Released after hold` (output 3) fires on Release (or at `MAX_MS`).
- Keep a test inject wired straight to the action's command or room link out.
- **Repeat rate:** when `REPEAT_MS > 0`, never repeat faster than the device's pace. The APO needs at least 1000 ms (1 msg/s); 500 ms stacked commands in the queue and volume stopped responding.

#### Legacy trigger and flow-context patterns

Existing flows built before v4 may still use these multi-node patterns. Keep them working if already present, or replace them with `Hold-press` when refactoring; do not use them for new buttons:

- **Legacy hold-to-repeat (three nodes):** `Repeat <interval> while held` trigger (send payload, resend every interval, reset on `stop`) + `Stop after 10s` trigger (send nothing, then `stop` after 10 s, extend on new message, reset on `stop`) + `Released: stop` change node (`msg.payload` = `stop` wired to both triggers).
- **Legacy tap and hold (flow context):** `<Button> pressed` (`flow.<button>Press` = `short`) + `Wait 600ms for a hold` trigger -> `Mark as hold` (`flow.<button>Press` = `long`) -> hold command; release -> `<Button> released` (`stop`/`release` reset) -> `Was it a tap?` switch checking `flow.<button>Press` = `short`.
- **Flow context is only for legacy button timing.** It never holds device state and never holds pending or held panel feedback.

## Room tabs

A room tab (`AV Room Control`) holds everything site-specific: the touch panel buttons, `Touch Panel Feedback: <page>` groups, room modes, and site env vars (media paths). It holds no device connections, stores no device state, and never names an NHD endpoint: endpoints are numbers (`msg.input`, `msg.output`, `msg.usb`) that the NHD tab resolves to the aliases it discovered.

- **Touch Panel Buttons group (grey):** one inject and `ui command` pair per button, each wired to a room link out:
  - `Mode: <name>` for whole-room modes (Wake, Sleep, Presentation Mode, Collaboration Mode)
  - `Camera: <mode>` for camera actions
  - `Volume: <step>` for volume
  - Group the buttons by panel page (BTN1 modes, BTN2 camera and volume). Split into one group per page once a page passes about 8 rows.
- **Touch Panel Feedback: `<page>` groups (grey):** one per panel page, each holding one `Expect → confirm` instance, `To expect/confirm state` adapter, offline fan-out, `msg.payload.key` switch, full-object builder change nodes, 3 s recompute inject, and `ui feedback` nodes.
- **One group per mode per device**, named `<Mode> (<PREFIX>)` and colored by device. It contains:
  - a link in of the same name, linked from the room link out
  - the change nodes (reading site values such as media paths from env vars; NHD endpoints are set as numbers in `msg.input` / `msg.output` / `msg.usb`), chained in order
  - one link out `-> <PREFIX> Telnet` (or `-> <PREFIX> WebSocket`), linked to the device tab's link in (for NHD: one link out per numbered command, such as `-> NHD: Route input → output`, linked to the NHD tab's command link in)

  A mode that touches two devices has two groups, one for each device.
- **Conditional commands** use a switch reading the device's global state, named as a question, for example `USB1 not on IN1?`, which reads `global.nhd.routes.usb1`. Skip a command only when the stored state shows it is already done. When unsure, send it.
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

- **Switch `DEBUG_RAW enabled?` -> debug `<PREFIX> raw replies`**, wired off the TCP node (the switch replaces a direct wire; the TCP node's other output wires are unchanged). The switch reads JSONata `$env("DEBUG_RAW") = true or $env("DEBUG_RAW") = "true"` with one rule `is true`, so it passes messages only when the tab env var `DEBUG_RAW` is `true` (as a `bool` or the string `"true"`). The debug node itself ships active (`active: true`); `DEBUG_RAW` ships `false`. Set `DEBUG_RAW` to `true` first when troubleshooting. A core debug node cannot read an env var in its on/off toggle, which is why the switch gates it.
- **Watchdog `<PREFIX> Watchdog`** (`components/watchdog.json`), fed from the reply path after `Clean line (strip > prompt)` (step 7) and from the connection status node below. It is the only owner of online state. Its `Offline` (`msg.payload = false`) and `Back online` (`msg.payload = true`) outputs wire to `-> <PREFIX> Online Parser`.
- **Status node `<PREFIX> connection status`**, scoped to the TCP node, covering socket loss only: a switch `Disconnected?` (non-green) -> change `Socket lost` (`msg.topic = "socket lost"`) -> the Watchdog input. It never feeds the Online Parser. The Watchdog emits `Offline` at once and `Back online` on the next reply, so a short socket drop recovers within one poll (a status node alone cannot restore online, because a socket that reconnects says nothing about whether the device answers).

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

Below those: `DEBUG_RAW enabled?` switch -> raw replies debug (gated exactly as for Telnet), `<PREFIX> Watchdog` (`components/watchdog.json`, fed after `Key reply (error, method or id)`) wired to `-> <PREFIX> Online Parser`, the status node covering socket loss (`Disconnected?` -> `Socket lost`, `msg.topic = "socket lost"`) into the Watchdog input (not the Online Parser), and a catch node `Catch errors on this tab` to a debug `<PREFIX> node errors`. Apart from the `DEBUG_RAW`-gated raw replies debug, all debug nodes ship disabled (`active: false`) but stay in place.

Rules for JSON-RPC devices:

- **The websocket-client config node is scoped to the device tab** (not global), so it can read the tab's `<PREFIX>_URL`.
- **Commands are whole JSON-RPC objects**, one per change node, with no CR/LF: `{"jsonrpc":"2.0","method":"Input.Select","id":1}`.
- **Commands use `id` 1; polls use string ids named for the poll** (`poll_players`, `poll_app`), so the parser can tell a poll reply from a command acknowledgement.

### Device health (watchdog)

- **One `Watchdog` component per device tab (`components/watchdog.json`):** placed in the Device connection group and fed from the reply path after `Clean line (strip > prompt)` (or `Key reply` on WebSocket). Every device reply resets it, and the connection status node's `msg.topic = "socket lost"` message takes it offline at once.
- **Outputs and status:** after `TIMEOUT_MS` (`60000` ms, 2 poll cycles at 30 s polling) of silence, output 1 (`Offline`) emits `msg.payload = false` once; on the first reply after deploy or after offline, output 2 (`Back online`) emits `msg.payload = true`. The component sets its own status: `waiting` / `online` / `"offline – no reply <s> s"` / `"offline – socket lost"`. Repeated `socket lost` messages while offline do nothing.
- **`Store <prefix>.online` and recovery:** only the watchdog's `Offline` / `Back online` feed `Store <prefix>.online` (via `-> <PREFIX> Online Parser`), which writes `global.<prefix>.online` and `msg.topic = "<prefix>.online"` into the normal `Only real changes` → `-> <PREFIX> State Changed` path so deploy recompute and switches see it. The watchdog is the only owner of online state: `<PREFIX> connection status` sends socket loss into the watchdog (`msg.topic = "socket lost"`) rather than to the Online Parser, and recovery (`true`) is the watchdog's `Back online` on the next reply, so a short socket drop does not leave the device offline.
- **No per-command Telnet retries:** commands set absolute states; the next poll (or an `Expect → confirm` timeout re-poll) corrects any missed command.

### Pacing

- **Default 2 msg/s.** Every queue still drops nothing.
- **A device that needs settle time gets ≥1 s between messages** (for example 1 msg/s on the APO-VX20-UCv2 or for camera mode changes). Name the delay with its real rate.
- **Never raise a pace without a test on the real device.** At 2 msg/s the APO accepted commands in the simulator but stopped changing volume on the real bar.
- **Fast APIs can go higher.** Kodi's JSON-RPC runs at 10 msg/s.

## Feedback and state

State is written only from device replies, never from commands sent, and lives in one global object per device. If a command fails, the state stays truthful.

### The state object

- **One published object per device** in global context, named by the lowercase prefix: `global.mx`, `global.nhd`, `global.apo`, `global.kodi`. Use global (not flow) context, so room tabs and touch panels on other tabs can read it.
- **Parser working state** (section cursors, staging buffers for multi-line replies and discovery) lives in a separate sibling global object named `global.<prefix>_parser` (for example `global.nhd_parser`), never inside `global.<prefix>` (see [ADR 0022](adr/0022-parser-working-state-separate-global.md)). Room tabs and components never read `global.<prefix>_parser`.
- **Stage multi-line polls until complete.** A multi-line poll that replaces a list or map builds the new value in `global.<prefix>_parser` and writes it to `global.<prefix>` in one update when the reply ends (for example on the blank line ending `scene get`, `wscene2 get` and `vw get`), never clearing published state on the header line.
- **Store values, not flags.** Write `routes.out1 = "in2"` and `apo.cameraMode = "PRESENTER_TRACKING"`, never `in2ToOut1 = true` or `speakerTracking = true`. Mutually exclusive states then can't contradict each other. Booleans are only for true two-state values: `online`, `mute.zone1`, `avMute.out1`, `kodi.muted`.
- **Maps for numbered things.** Outputs, zones and windows live under one key, for example `routes: {out1: "in1", out2: "in3"}`.
- **Document the shape** in the tab info, for example `global.kodi = { online, player, playback, volume, muted }`.
- **Flow context is only for legacy button timing** (tap/hold flags). It never holds device state and never holds pending or held panel feedback (pending expectations live inside `Expect → confirm`).

### Parser group

1. Link in `<PREFIX> Parser` feeds one switch node, `Route by keyword`, set to stop at the first match.
2. **Rule 1 is always the blank rule** (`^\s*$` for Telnet, `^$` on `msg.key` for JSON-RPC), normally unwired so blank lines are dropped. Exception ([ADR 0022](adr/0022-parser-working-state-separate-global.md)): a multi-line reply that commits on its blank-line end routes blank lines to the commit step.
3. Add one regex rule per reply keyword, anchored and case-insensitive: `^AVMUTE\s`, `^(STANDBY|WAKE)!`, `^poll_app$`, `^Player\.On(Play|Resume|Pause|Stop)$`.
4. Replies that are acknowledgements with no state (`CEC_PWR`, JSON-RPC `id` 1) get their own rule with the output unwired, plus a comment saying so. They must not land in the error debug.
5. Chatty notifications the flow doesn't track get one **ignore rule** (unwired, with a comment) just above `otherwise`, so the error debug stays readable.
6. **The last rule is always `otherwise`**, wired to the debug `<PREFIX> unparsed / errors`. Anything that shows up there is either a device error or a missing rule. All debug nodes ship disabled (`active: false`) and stay in place — turn this one on while testing or troubleshooting.

### Store nodes

Use one change node per keyword, named `Store <path>`. Keep JSONata expressions short and readable at a glance (one idea per change rule); split long expressions into named steps. A map-style store uses four rules in this order:

| Rule | Sets | Example (AVMUTE) |
| --- | --- | --- |
| 1 | `msg.key` | `$lowercase($split($trim($$.payload), /\s+/)[1])` → `out1` |
| 2 | `msg.payload` | `$lowercase($split($trim($$.payload), /\s+/)[2]) = "on"` → `false` |
| 3 | `msg.topic` | `"mx.avMute." & key` → `mx.avMute.out1` |
| 4 | `global.<path>` | `$merge([$globalContext("mx.avMute"), {key: payload}])` |

A single-value store (power, online) skips rule 1 and sets `msg.topic` and the global path directly from `msg.payload`. In particular, `Store <prefix>.online` receives `false` / `true` from the watchdog alone (`Offline` / `Back online`, including socket loss that the watchdog turns into `Offline`), writes `global.<prefix>.online` and `msg.topic = "<prefix>.online"`, and feeds `Only real changes` -> `-> <PREFIX> State Changed`.

Normalize values that devices spell inconsistently inside rule 2: lowercase or uppercase them, and strip prefixes like `hdmi` from `hdmiin2`.

### Re-query pattern

When one reply changes many things or its format is uncertain, don't parse it. Re-ask with a GET whose reply format is known, and let the normal store nodes handle that reply (never add per-command Telnet retries; absolute commands plus polling or re-query correct missed replies):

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
- **Keep button presses ahead of the poll and finish before the next poll.**
  - **General poll pacing rule:** keep **GETs × poll pace < poll interval**, so every poll finishes before the next cycle starts (for example, on APO: 10 GETs × 2.5 s = 25 s < 30 s).
  - On a device paced at 2 msg/s or faster, GETs wire straight to `-> <PREFIX> Telnet`. Keep total poll queue time well under the poll interval (about 10 s or less).
  - On a device that needs settle time (≥1 s between messages), every GET wires to a delay `Poll pace <interval>` (queue mode) and then to `-> <PREFIX> Telnet`. A button press then waits behind at most one GET instead of the whole burst.

## Layout grid

The tab reads like a page: control groups across the top in rows, infrastructure at the bottom, signal flowing left to right. Every node position sits on a 10 px grid (turn on Snap to grid in Settings > View).

### Tab layout

- **Three columns of groups**, starting at x ≈ 40, 720 px apart (x ≈ 40, 760, 1480). Wide groups (chained commands, the connection, tap/hold rows) span two columns.
- **Control groups first**, top to bottom by how often they're used: routing, then power and presets, then audio and displays, then special features.
- **Infrastructure last**, in this order: Polling (left) beside Connection (right), then Parser (left) beside State Changes (right).
- **About 30 px between group rows.**
- **Room tab:** `Touch Panel Buttons` groups sit at the top, with `Touch Panel Feedback: <page>` groups beside or right below them. Mode groups go below, with each mode's device groups side by side (NHD left, APO right), in the order Wake, Presentation, Collaboration, Sleep, then single-device actions.

### Inside a control group

Positions are relative to the group's left edge (x) and top (y):

| Element | x | y |
| --- | --- | --- |
| Comment node | about +160 | +40 |
| Inject (button) | +116 | first row +90, then every 50 (every 80 when a `ui command` sits under it) |
| ui command | inject + 20 | inject + 40 |
| Change (command) | inject + 270 | same row |
| Next chained change | + 290 each | same row |
| Component / legacy timing | between the button and its link out | `Hold-press` (or legacy timing nodes, one per 40 px) in the button's rows |
| Link out | right edge, about +670 | first row only, each at its own position |

There is one link out per destination per group, on the first row, and every change node in the group wires to it. A Touch Panel Buttons group has one room link out per button, beside that button's row.

### Inside infrastructure groups

- **Connection:** the whole command path on one row. The reply path continues on the same row for Telnet and goes on the row below for WebSocket. Debug, status, watchdog and catch nodes go on the rows below that.
- **Parser:** link in and switch on the left, store nodes in one column at 50 px spacing in the switch's output order, and the filter with its link out to the right of the stores.
- **Polling:** inject and `Poll Now` link in on the left, GET column in the middle, then `Poll pace <interval>` (if used) and the link out at the right of the first row.

## Configuration

Device tabs are **reusable modules**; the room tab holds everything **site-specific**.

### Env vars and site values

Each device's address lives in one place: a device-tab environment variable.

- **Telnet devices:** `<PREFIX>_IP`, for example `APO_IP = x.x.x.x`. The TCP node's server field is `${APO_IP}`.
- **URL devices:** `<PREFIX>_URL`, for example `KODI_URL = ws://x.x.x.x:9090/jsonrpc`. Node-RED only substitutes `${VAR}` when it fills the **whole** field, so `ws://${KODI_IP}:9090/jsonrpc` stays literal. Env vars that reference other env vars don't work either.
- **Raw reply debugging:** every device tab holds `DEBUG_RAW` (type `bool`, default `false`). It gates the `<PREFIX> raw replies` debug through the `DEBUG_RAW enabled?` switch; set it to `true` in the tab properties and deploy to see that device's raw replies, then set it back.
- **NHD system size:** the NHD tab holds `NHD_INPUTS` and `NHD_OUTPUTS` (numbers, for example `2` and `2`): how many `IN<n>` / `OUT<n>` endpoints the system should have. Discovery compares them with what it finds and raises a problem when they differ.
- **Site values live in env vars, never inside commands or JSONata.** Store site-specific values such as media paths in room-tab env vars (read with `$env("VAR")` in change rules or `${VAR}` when filling a whole node field), never hardcoded inside command strings or JSONata expressions. NetworkHD endpoint aliases are **not** site env vars: they are set on the endpoints with NetworkHD Console, follow the `IN<n>` / `OUT<n>` / `USB<n>` convention, and are discovered by the NHD tab. No tab or global env var holds an alias.

The connection group's title shows the variable, so readers know where the address comes from. Changing an address is one edit; renaming an endpoint alias in NetworkHD Console is picked up at the next discovery (at most 5 minutes later, or at once on reconnect); never type an IP into a node.

### Tab info and link contract

**Tab info** (double-click the tab) holds three things, in this order:

1. What the tab controls: model and purpose. For a room tab with endpoints, list the number mapping (number, alias set on the NHD, device, role), for example `IN1` = `IN1-PRESENT`, NHD-510-TX, presenter laptop.
2. Where the IP, URL or site env vars are set.
3. The data path and **link-in / link-out contract**: every link in the device tab exposes (`<PREFIX> Telnet` or `<PREFIX> WebSocket`, `<PREFIX> Poll Now`), every link out it emits (`-> <PREFIX> State Changed` with `msg.topic` keys and value shapes), and the shape of `global.<prefix>`. A room tab lists its touch panel buttons, feedback pages, and the device link ins it calls (`<PREFIX> Telnet` or `<PREFIX> WebSocket`, and `<PREFIX> Poll Now`).

**Tabs:**

- One tab per device, named `<Model> Control`, holding that device's controls and its four infrastructure groups (including the reply watchdog). A software endpoint uses its product name (`Kodi Control`).
- A room tab (`AV Room Control`) holds everything site-specific (touch panel buttons, `Touch Panel Feedback: <page>` groups, modes, and site env vars), and links into each device tab's `<PREFIX> Telnet` (or `<PREFIX> WebSocket`) and `<PREFIX> Poll Now` link ins (NHD: the numbered `NHD: ...` command link ins). It never opens its own connections.

## Checklists

### Add a control

- [ ] Find the control group it belongs in, or make a new one (name by function, color by role on a device tab or by device on a room tab, comment node on top).
- [ ] Copy an existing row: inject, change, wire to the group's link out.
- [ ] Rename the inject (button words) and the change node (`<PREFIX>: <Action>`); set the command (reading any site values from env vars; NHD endpoints as numbers in `msg.input` / `msg.output` / `msg.usb`) and topic.
- [ ] Order-sensitive? Chain it left to right, link out first.
- [ ] Does the command change state? If so, complete "Track a new state" too.

### Add a touch panel button

- [ ] Add a `ui command` under the matching inject: `tpId` as a string (`"1"`), exact `path` from the panel design, `buttonType` (`"Button"` or `"Slider"`), and `push_release` with 2 outputs if Release is needed. Name it `<inject name> TP`.
- [ ] Plain button: wire output 1 to the command or room link out. Tap/hold or hold-to-repeat: insert a `Hold-press` component (`components/hold-press.json`), configure `HOLD_MS` (`600` for tap/hold, `0` for repeat-only volume ±) / `REPEAT_MS` / `MAX_MS`, and name the instance for what the button does (e.g. `Select: tap Select, hold 600 ms Context`). Sliders: wait for / use a slider component in `components/` (no bare `function` nodes on tabs).
- [ ] Room action? Use a room link out (`Mode:`, `Camera:`, `Volume:`) and one `<Mode> (<PREFIX>)` group per device it touches.
- [ ] Optimistic feedback: wire into that page's `Touch Panel Feedback: <page>` group and its `Expect → confirm` instance (`components/expect-confirm.json`). Send `expect` `{key, value, timeoutMs}` on press, and wire `<PREFIX> State Changed` (plus the 3 s deploy recompute) through `To expect/confirm state` (`{key: msg.topic, value: msg.payload}`, `msg.topic = "state"`) and offline fan-out (`<prefix>.online = false` -> `value: "offline"` for that device's keys). Wire output 1 (`Show`) through a `switch` on `msg.payload.key` -> full-object builder change node (every field, valid `status`, offline drops to inactive/off `status` on frozen paths) -> `ui feedback`, and output 2 (`Timed out`) -> `<PREFIX> Poll Now` (or through a `switch` on `msg.payload.key` prefix to each device's `-> <PREFIX> Poll Now` on multi-device pages).
- [ ] Update the panel source (`sites/<site>/panels/<panel>.panel.json`), then regenerate the manifest with `runtime/nr panel build <site>`; for a flow-first job with no panel source, edit the manifest (`sites/<site>/panels/<panel>.json`) with the button's type and status IDs by hand (and reload via `runtime/nr panels sites/<site>` when testing locally).
- [ ] Add the button path and its tap/hold behavior to the group comment and the tab info.
- [ ] Check every new link out is linked and sits at its own position.

### Track a new state

- [ ] Add a switch rule (`^KEYWORD\s`, ignore case) above the ignore rule and `otherwise`.
- [ ] Add one `Store <path>` change node (short, one-idea-per-rule JSONata steps), wired to `Only real changes`.
- [ ] Add the GET to the Polling chain (keeping `GETs × poll pace < poll interval`, through `Poll pace <interval>` if paced at ≥1 s), or note in the comment that the device has no query for it.
- [ ] Update the state shape and link-out contract in the tab info.
- [ ] Test: set the tab's `DEBUG_RAW` to `true` and turn `<PREFIX> unparsed / errors` on temporarily, press the control, confirm the reply stays out of `unparsed / errors` and appears under `Show global.<prefix>`, then set `DEBUG_RAW` back to `false` and turn the debug node back off.

### Add a new device

- [ ] New tab `<Model> Control`, with `<PREFIX>_IP` (or `<PREFIX>_URL`) and `DEBUG_RAW` (`bool`, `false`) in its environment variables.
- [ ] Build the four infrastructure groups plus `<PREFIX> Watchdog` (`components/watchdog.json`) in the Connection group (fed from the reply path after `Clean line` / `Key reply`), wiring the connection status node (`Socket lost`, `msg.topic = "socket lost"`) into the Watchdog, and the Watchdog's `Offline`/`Back online` through `Store <prefix>.online` into `Only real changes` -> `-> <PREFIX> State Changed`; then rename the prefix everywhere: groups, link names, store paths, `global.<prefix>`.
- [ ] Leave all debug nodes wired in place and disabled (`active: false`), except `<PREFIX> raw replies` (active, gated by the `DEBUG_RAW enabled?` switch, `DEBUG_RAW` = `false`) and **NHD problems** on the NHD tab, which stays active.
- [ ] Check the API for the reply format, prompt characters and line endings before writing parser rules.
- [ ] Set the pace from a test on the real device (≥1 s between messages if settle time is needed), and keep `GETs × poll pace < poll interval` (add `Poll pace <interval>` when paced at ≥1 s).
- [ ] Build control groups per the layout grid (no `function` nodes on tabs; no site-specific paths on device tabs; no NHD alias in any node field, env var or JSONata: use endpoint numbers).
- [ ] Confirm the device allows the session (Telnet auth on the CAM-420-PTZ and APO, remote control enabled in Kodi).
- [ ] Document the link-in/link-out contract and state shape in the tab info.

## Known device quirks

These were found while building WyreStorm's internal reference flows. Each one belongs in the relevant group's comment as well as here. Rows cover controlled devices and also the SYN-CTL and touch panel themselves.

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
| SYN-CTL `ui command` + SYN-TP10-B | A button with `pageFlipEnabled` and a non-blank `path` flips the page on the panel and also sends its Push to the flow (confirmed on hardware 2026-12-17, Lock screen 2.0.0 Back clears the entry) | Lock screen Back and Lock buttons: local page flip plus a flow path |
| Synergy Designer | No 10-page limit per panel, although the vendor plugin docs (`panel-design/SKILL.md`, `ui-controls-reference.md`) say "up to 10 pages" (Ryan, 2026-12-22). Ryan treats the docs' 10 pages and 18 buttons per page as WyreStorm design recommendations, not limits; neither is yet tested past the number | Keep to 10 pages and 18 buttons per page by default; go past them only with a reason |
| SYN-CTL `ui command` | Button path is in `msg.path`, the event in `msg.websocket.originalData.event`; `msg.payload` does not carry them (confirmed on hardware 2026-12-17: Lock screen 1.0.0 ignored every press) | Components read only those fields; the stand-in sends `payload` as a string |
| SW-640L-TX-W | Returns `STANDBY ON` after `SET SW INx` when the input has no signal (firmware behavior) | Report the state as returned; do not mask with a counter-command |
| NHD-CTL-PROv2 | Endpoints are addressed by alias; aliases change in the field (and `config get name` also lists offline endpoints, with `null` for an unnamed one, and may print `’` instead of `'`) | The NHD tab discovers aliases with `config get name` (connect, deploy, every 5 min), follows the `IN<n>` / `OUT<n>` / `USB<n>` convention, checks the count against `NHD_INPUTS` / `NHD_OUTPUTS`, and takes commands by number; the exact discovered alias goes on the wire |
| NHD-CTL-PROv2 | Query results (`matrix video get`, `matrix usb get`) come as a header line plus bare `<TX> <RX>` lines with no keyword | Header ack rule; route-line rule `^\S+\s+\S+$` kept last, after `unknown command` |
| NHD-CTL-PROv2 | Sends a `Welcome to NetworkHD` banner on connect (not in the API; inferred) | Ack rule |
| NHD-CTL-PROv2 | Route mirrors (`matrix ... set`) and `notify video/endpoint` don't give full state | Re-query via `NHD Poll Now` |
| NHD-CTL-PROv2 | Video wall list replies (`scene get`, `wscene2 get`, `vw get`) put the header and the names on separate lines; the names line starts with a space, empty lists are only blank lines, `scene get` / `wscene2 get` list `<wall>-<scene>` pairs, and `vw get` alternates a `<wall>-<scene>_<lscreen> <alias>` line with `Row n:` lines (measured on a live controller, Dec 2026) | The header sets `global.nhd_parser.vwSection` and starts a staging buffer, bare lines and `Row n:` lines fill the buffer, `Clean line` trims the space, and the blank-line end commits the completed state to `global.nhd` |
| NHD-CTL-PROv2 | `scene get` and `wscene2 get` end with one blank line, but `vw get` ends with two (`...Row 2: OUT3-BL OUT4-BR\r\n\r\n\r\n`) (confirmed on hardware, NHD-CTL at the lock-demo bench, 2026-12-21) | `End of multi-line reply?` commits on the first blank line and clears `nhd_parser.vwSection`; the second blank line matches no section and is dropped. The simulator also sends two, so the driver test covers it |
| NHD-CTL-PROv2 | `scene active <w>-<s>` acks `scene active <w>-<s> success`, not the API's `scene <w>-<s> active success` (confirmed on hardware, NHD-500-RX, 2026-12-17) | Parser reads the real order; `wscene2 active` acks as the API says |
| NHD-CTL-PROv2 | An unknown wall or scene on `scene active` answers `<name> does not exist` with no `scene` prefix and no `failure`; `wscene2 active` answers `wscene2 active <name> failure: <name> does not exist`; `wscene2 window ...` echoes the command plus `success` or `failure` (confirmed on hardware, NHD-500-RX, 2026-12-17) | `... does not exist` and `failure` lines go to `nhd.problems` with the reason, not to `NHD unparsed / errors` |
| NHD-CTL-PROv2 | `scene set <w>-<s> <X> <Y> <TX>` is 1-based (`0 0` and past the wall size answer `unknown command`) while `wscene2 window` positions are 0-based; the ack uses a straight apostrophe: `scene <w>-<s>'s source in [1,1] change to <TX>` (confirmed on hardware, NHD-500-RX, 2026-12-17) | Positions pass through unconverted; ack ignored |
| NHD-CTL-PROv2 | `vw change` acks `videowall <w>-<s>_<l> tx connect to <TX>` (no word `change`); an unknown logical screen answers `unknown command` (confirmed on hardware, NHD-500-RX, 2026-12-17) | Parser reads the ack as `videowall ...` |
| NHD-CTL-PROv2 | `config get devicejsonstring`: Sec 13.1 writes `device json string: <JSONdata>` with a space, while Appendix A prints `device json string:[` with no space, tab-indented multi-line JSON ending on `]` (no blank-line terminator stated), RX devices before TX devices, and `TX` devices also carrying `"group": [{"name": "ungrouped", "sequence": 1}]`. Confirmed on hardware (NHD-CTL-PROv2 bench, 2026-12-22): `device json string:[` with no space, one key per line, RX before TX, TX in `ungrouped`, extra keys not in Appendix A (`aestx_online`, `service`), and two blank lines after the closing `]` | Header regex allows optional space (`^device json string:\s*\[`) and handles both single-line `[...]` and multi-line replies ending on `]`; parser excludes TX endpoints and `"ungrouped"` and sorts each group by `group.sequence` |
| NHD-CTL-PROv2 | `notify serialinfo <ep> [hex\|ascii] <infolen>:<CR><LF><sdata>` has no blank-line terminator and body lines may contain arbitrary device data (`unknown command`, JSON braces, bare words); API v6.7 puts `cec` in Sec 8.2 (not 8.1) and `config set device cec notify` in Sec 12.1 (not 12.2) (IR and serial unconfirmed on hardware) | `Serialinfo open?` gates `NHD Parser` synchronously on `global.nhd_parser.serialOpen`; lines buffer in a core `join` node (`[header, ...body]`) and flush to `-> NHD Received` on the next `notify` line or after 250 ms quiet |
| NHD-CTL-PROv2 | The names line of `scene get` / `wscene2 get` starts with a space (confirmed on hardware, NHD-500-RX, 2026-12-17) | `Clean line` trims it |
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
| Touch panel `ui command` | Output 1 fires on push, output 2 on release (`push_release`) | Plain buttons wire output 1 only; tap/hold and repeat buttons use `Hold-press` |
| Kodi (JSON-RPC over WebSocket :9090) | Sends notifications from every namespace (`Player.OnAVChange`, `GUI.*`, `Input.*`) the flow doesn't track | Ignore rule above `otherwise` |
| SW-620-TX-W | API v2.1 doesn't say which video input is `IN1`; its `USBNIC` command calls IN1 the USB-C IN and IN2 the USB HOST (HDMI IN side) (Nov 2026) | A conference room build assumes IN1 = USB-C, IN2 = HDMI; untested |
| SW-620-TX-W | `SET SW GUIDE` replies `SW GUIDE` with no output | Parser re-asks with `GET SW ALL` |
| SW-620-TX-W | With auto standby on (default, 120s), showing the Guide screen puts the switcher in standby and powers the display off over CEC; a timeout of 0 makes `SET SW GUIDE` go to standby at once | Noted in Route and BYOD mode comments |
| SW-620-TX-W | `GET AUDIO_MUTE` answers one line (`AUDIO_MUTE ON`) when both outputs match, two lines otherwise | Two parser rules |
| COM-MIC-HUB | Telnet is a Linux shell: login `admin` with an empty password, `/ #` prompt, commands echoed, `gbconfig` / `gbcontrol` commands | Login group (startup, on disconnect, on `Login incorrect`); clean line strips `/ #` |
| COM-MIC-HUB | Replies are bare values (`0`, `1`) with no keyword | `^[01]$` rule, safe only while no other command answers a bare 0/1 |
| COM-MIC-HUB | API PDF writes `--show –ceiling-mic-mute` with an en dash | Two hyphens used |
| CAM-420-PTZ | API v2.1 spells errors both `ERR_CAMERA_MODE_NOT_NORMAL` and `CAMERA_MODE_NOT_NORMAL` | Neither matches `^CAMERA_MODE\s`; both land in the error debug |
| SYN-TP10-B | Its clock resets to 2026-05-07 on boot. Once, a push succeeded (`File received and verified`, copied to the cache) but the app reloaded an older `/storage/emulated/0/lock-demo.wtp` whose timestamp was later than the new file, and kept dialing the old SYN-CTL address. Its log read `cacheFileTime is null` then `loadAsInstance file:/storage/emulated/0/<name>.wtp`. The cause is inferred from the app log (confirmed on hardware, 2026-12-18) | After `panel push`, check that a press reaches the flow; if it still shows the old design, push once from Synergy Designer, which applied it here |
| SYN-TP10-B | A button with a blank Component ID (`path: ""`) displays a highlighted outline on the touch panel even when decorative or local-only (confirmed on hardware, 2026-12-18) | Assign a non-empty Component ID (`P1_TITLE`, `P3_MODE_DISP`, `P3_MODE_VW`, etc.) to every button in the panel design |

An undocumented command is tested with raw replies on before its parser rule is written.

## Working with an AI agent

An AI agent can't see the live Node-RED editor, so every change starts from the latest export and ends with `Import > Replace` on the SYN-CTL.

1. **Start from the latest export.** If the user edited in the local editor, run `runtime/nr export` first (or export from the SYN-CTL) so edits to `sites/<site>/flows/<name>.json` start from the newest export, never from the agent's own older copy.
2. **Make incremental edits that keep existing node IDs.** New nodes get a fresh ID prefix, and nothing unasked moves.
3. **Validate before deploying:** run `python3 tools/validate_flow.py` (Windows: `py -3 tools\validate_flow.py`) as `python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json [--base <previous export>]` and confirm it exits 0 (it checks panel manifests/statuses, rejects bare `function` nodes on tabs, and reports drift on embedded component subflows against `components/`). Also confirm every wire and link points at a real node, every link out has a matching link in, no groups overlap, and no two link outs share a position.
4. **Deploy to the local container:** if panel manifests changed, run `runtime/nr panels sites/<site>`; then run `runtime/nr deploy sites/<site>/flows/<name>.json`.
5. **Test against the stand-in:** press buttons on `http://127.0.0.1:1880/panel-standin/` (or run `runtime/nr press <tpId> <path>`) and inspect results with `runtime/nr state` and the Node-RED debug sidebar. Without hardware, start an in-container simulator (`runtime/nr sim start <profile>`), set `<PREFIX>_IP` to the printed `127.0.0.x` address (real port unchanged), deploy, and inspect state/traffic with `runtime/nr sim show <name>` (use `runtime/nr sim send <name> <line>` for unsolicited replies).
6. **Check cross-tab links from the link out side.** Exports can drop a device tab's link-in references to the room tab. Node-RED runs from the link outs, so those are what must be linked.
7. **Before delivering:** list every device command the flow sends with its API source (document + section), confirm every tab's `DEBUG_RAW` is `false` and all debug nodes are disabled (`active: false`) except the gated `<PREFIX> raw replies` nodes and **NHD problems**, and list anything noticed but not changed (label mismatches, orphaned nodes, API inconsistencies) so the user decides.
8. **Deliver for `Import > Replace` on the SYN-CTL** (or WyreStorm's plugin deploy), then deploy and test with `DEBUG_RAW` set to `true` and `<PREFIX> unparsed / errors` enabled temporarily (setting `DEBUG_RAW` back to `false` and turning the debug node back off afterward).
9. **Pacing and timing changes get a hardware test** before they count as done; the simulator accepts rates the real device doesn't.

### Open questions

- Move the CAM-420 Feedback tab onto this structure (AV Room Control moved in E4 Boston).
- Split the Touch Panel Buttons group by panel page once it grows further (it is past 8 rows in E4 Boston).
