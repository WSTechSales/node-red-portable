# AV Flow Components

Back to [README](../README.md). See also [Style guide](../docs/style-guide.md) and [ADR 0008](../docs/adr/0008-components-embedded-per-site.md).

Reusable Node-RED subflows for WyreStorm AV control flows. Each component lives in `components/<kebab-name>.json` as a standard Node-RED export containing one subflow definition plus its internal nodes, under category `AV components` with shared colour `#d1c4e9`.

## Available components

- `components/hold-press.json` (`hold-press`): Handles momentary `ui command` push/release events on one input and emits `Tap` (released before `HOLD_MS`), `Hold` (at `HOLD_MS`, then every `REPEAT_MS` when non-zero), and `Released after hold` (on release after hold or at `MAX_MS` safety stop). Setting `HOLD_MS = 0` selects repeat-only mode: emits `Hold` immediately on Push, repeats every `REPEAT_MS` while held, never emits `Tap`, and emits `Released after hold` on Release. Node status shows `idle` or `held`.
- `components/expect-confirm.json` (`expect-confirm`): Tracks per-key pending expectations (`msg.topic === "expect"`, `{key, value, timeoutMs}`) against device-reported state (`msg.topic === "state"`, `{key, value}`, including `"offline"`). Output 1 (`Show`) emits `{key, value, pending}` with pending winning over differing state; Output 2 (`Timed out`) emits `{key, expected, actual}` on timeout (default `DEFAULT_TIMEOUT_MS = 8000`), followed by Output 1 emitting the last real value with `pending: false`. Node status shows `<n> pending`.
- `components/watchdog.json` (`watchdog`): Owns a device's online state (`waiting` / `online` / `offline`). Every device reply resets it; a message with `msg.topic = "socket lost"` takes it offline at once. Emits `Offline` (`msg.payload = false`, once) on `socket lost` or when `TIMEOUT_MS` (default `60000`) passes with no reply, and `Back online` (`msg.payload = true`) on the first reply after deploy or after going offline. Node status shows `waiting`, `online`, `offline – no reply <TIMEOUT_MS/1000> s` or `offline – socket lost`.
- [Lock screen](lock-screen.json) (`lock-screen`, 2.3.0) checks a four-digit PIN (`0`–`9`, `LOCK<n>_K0`..`K9`) before it opens a protected page, tracks an unlocked session (`LOCK<n>_OPEN` skips the keypad until `LOCK<n>_RELOCK`, which always returns to `LOCK_PAGE`), and keeps each instance's entry and strike count separate.
- [NHD Matrix UI](nhd-matrix-ui.json) (`nhd-matrix-ui`, 1.3.0): drives a paged 10-inch NetworkHD matrix page (`IN_SLOTS` inputs on the left with Up/Down arrows, `OUT_SLOTS` outputs on the right with Left/Right arrows) directly from `global.nhd`. Excludes only decoders currently covered by an active Logical Screen (`EXCLUDE_VW_OUTPUTS`, default `true`) plus optional `EXCLUDE_OUTPUTS`, so Split-mode and uncovered wall displays remain accessible on P3 Displays. Tap an input to select it, tap an output to route, hold an output for `CLEAR_HOLD_MS` (default `800`) to clear. Emits instant optimistic feedback (`EXPECT_TIMEOUT_MS`, default `8000`) and reconciles on state refresh.
- [NHD Video Wall UI](nhd-videowall-ui.json) (`nhd-videowall-ui`, 4.0.0) shows walls on P4 and scenes on P5. On P6, pick an input and tap one or more outputs. Hold a wall display to clear it. See [P6 wiring](#migrating-from-3x-to-400).
- [NHD Zones UI](nhd-zones-ui.json) (`nhd-zones-ui`, 1.0.0): target-first NetworkHD routing and power component for P3 Zones and P9 Zone displays (ADR 0025, replaces `nhd-matrix-ui`). Lists **All Displays** first followed by non-empty Console display groups (`global.nhd.groups`, excluding all video wall decoders and `EXCLUDE_OUTPUTS`). Tap a zone to select it or hold for `HOLD_MS` (default `800`) to open P9; P9 lists **Whole zone** then each display with **Display On** / **Display Off** (active target) and **Zone On** / **Zone Off** (entire zone). Tap a source to route, hold a lit source to clear only matching displays (holding an unlit source does nothing). Emits instant optimistic route, clear, and power feedback (`EXPECT_TIMEOUT_MS`, default `8000`).
- [NHD Service UI](nhd-service-ui.json) (`nhd-service-ui`, 1.0.0): NetworkHD P7 Service reboot page component (ADR 0025). Lists the 5 categories (**Controller**, **All endpoints**, **Encoders**, **Decoders**, **Zones**), puts an **All …** tile first on every multi-target category, requires a 3 s hold (`HOLD_MS`, default `3000`, never a tap) to emit `{ endpoint }` to `nhd-ctl`'s `NHD Reboot` link in (2.5.0), and displays `Rebooting m:ss` from `global.<PREFIX>.rebooting` until cleared (keeping **Controller** visible while offline).
- [NHD Home UI](nhd-home-ui.json) (`nhd-home-ui`, 1.0.0): NetworkHD P1 Home status banner and **Displays On** / **Displays Off** component (ADR 0025). Shows `NHD Online` with uptime from `global.<PREFIX>.onlineSince` (accepting 1970 SYN-CTL epochs) or `NHD Offline`; holding the banner for 2 s (`BANNER_HOLD_MS`, default `2000`) emits `page: P8` (`SERVICE_KEYPAD_PAGE`). **Displays On** / **Displays Off** send `{ output }` for every discovered decoder to `NHD: Display on output` / `NHD: Display standby output` (API 8.1) and check `global.<PREFIX>.displayPowerAt["out<n>"]` at 15 s (`ACK_TIMEOUT_MS`, default `15000`) to report decoders the NHD did not echo.

## Lock screen

The [example flow](examples/lock-screen-example.json) embeds two instances for panel `1`. The [panel source](examples/lock-screen.panel.json) and [generated manifest](examples/lock-screen.json) use the same paths.

| Mode | Keypad | Sample PIN | Protected page | Lock destination |
| --- | --- | --- | --- | --- |
| Home | P1 | `1234` | P2 Menu | P1 |
| Called from Menu | P3 | `5678` | P4 Room 2 | P2 |

Replace the sample PINs before use. The PIN lives in a tab variable such as `LOCK1_PIN`, so it is stored in the flow file and travels with every export. This is deliberate: a PIN is an access code, not a device secret (see the Secrets rule in `AGENTS.md`).

1. Copy the keypad page into your panel. Give each keypad a unique number in all its `LOCK<n>_` paths. Point local navigation at the keypad. A local `pageFlip` to the protected page would bypass the PIN.
2. Set `LOCK` to that number (default `1`). The instance checks the prefix on every press so a stray first press cannot select another keypad.
3. Set `PIN` to an environment variable reference (default `${LOCK1_PIN}`). For the second instance use `${LOCK2_PIN}`. Use exactly four digits from 0 through 9. An invalid PIN shows `PIN config error` and blocks entry.
4. Set `UNLOCK_PAGE` (default `P3`). In home mode leave `RETURN_PAGE` blank and set `LOCK_PAGE` (default `P2`) to the keypad. In called mode set `RETURN_PAGE` (default `P1`) to the calling page.

### Scope

**Finished** at 2.3.0 (ADR 0024). It takes only bug fixes from here.

**In**

- A four-digit PIN from `0` to `9`, read from a tab env var.
- Home mode and called mode, per keypad number `LOCK<n>`.
- Strikes, timed **Lockout** with a countdown, and the 20 s idle clear of a part-entered PIN.
- An unlocked session: `LOCK<n>_OPEN` skips the keypad until `LOCK<n>_RELOCK`.

**Non-goals**

- A PIN length other than four digits.
- Changing the PIN from the panel.
- More than one user or PIN per keypad.
- An audit log of unlocks.
- A **Lockout** that grows with repeated failures.
- Relock after idle time. Only `LOCK<n>_RELOCK` relocks a session.

**Exit criteria**

- One spec per behaviour in `components/test/`.
- The formal verifier (`.claude/skills/verify-lock-screen-formal`) passes.
- The example flow validates against its manifest.

### Migrating from 1.x to 2.0.0

Remove `LOCK<n>_ENTER`. Push on digits K1–K9 submits automatically on digit four. Connect both outputs of `LOCK<n>_DEL` (`push_release`) directly to the lock. Release deletes one digit. Holding for `HOLD_MS` (600) clears all digits. Inputs use `msg.path` and `msg.websocket.originalData.event`.

Add Push on `LOCK<n>_RELOCK` to the protected page and `LOCK<n>_BACK` to called keypads. Both restore the prompt and return to the caller, except home mode Lock goes to `LOCK_PAGE` and ignores Back.

Wire outputs 1 (display) and 2 (page) to feedback for **`LOCK<n>_PIN`**. Provide status 1 for normal text and status 2 with a red background for errors and lockout. Both use `text1`. Set `MASK=false` to show digits. Output 3 reports `unlocked`, `wrong`, `lockout`, `back` or `relock` in `msg.topic`.

`PROMPT` defaults to Enter PIN. After `CLEAR_MS` (20000, zero disables), idle entries and errors clear without resetting strikes. A successful PIN resets strikes. At `MAX_TRIES` (3), called keypads return to the caller and home keypads stay put. Both ignore keys and count down for `LOCKOUT_MS` (30000), then reset strikes.

The flow validator warns about feedback-only displays. The vendor validator requires an address and a local page flip on every page. Back and Lock flip locally to the same page the component sends. Keep their paths so Push still reaches the flow. On the home keypad, the PIN display targets its own page and the component ignores display presses. Keep unlock destinations behind the PIN: `tools/validate_flow.py --panel` fails (`lock-page-bypass`) when the panel source beside the manifest lets the first page reach a protected page without that keypad's PIN, and prints the route.

## NHD Zones UI

Target-first component for P3 Zones and P9 Zone displays (`components/nhd-zones-ui.json`, 1.0.0, [ADR 0025](../docs/adr/0025-zones-first-nhd-panel.md)). It replaces `nhd-matrix-ui` once `lock-demo` wires it in (Q41).

### Scope

**In**

- P3 Zones (`ZONES_PAGE`): **All Displays** first, then non-empty Console display groups from `global.<PREFIX>.groups` in alphabetical order (decoders inside each group keep their sequence order). Tap a zone to select it; hold for `HOLD_MS` (default `800`) to open P9 (`DISPLAYS_PAGE`).
- Unconditional exclusion of every video wall decoder (`videowalls.<wall>.outputs`, `videowalls.<wall>.lscreenOutputs.*`, `videowallOutputs`) and `EXCLUDE_OUTPUTS` from all zones and **All Displays**, regardless of active scene. Until the first `vw get` establishes wall membership (`global.<PREFIX>.videowallOutputs` is an object, or every wall in `videowalls` has `outputs`/`lscreenOutputs`), zones and **All Displays** show `Loading...` and routing, clearing, zone holds, and power are suppressed.
- P9 Zone displays (`DISPLAYS_PAGE`): **Whole zone** first, then each non-wall display in the selected zone. **Display On** / **Display Off** target the active P9 selection; **Zone On** / **Zone Off** always target the entire zone. `_BACK` resets the internal target to **Whole zone** on P3 without emitting `page`.
- Shared Sources grid (`_SRC1..k`): tap to route the active target (`stream: "all"`, number for one display, array for multiple). Lit source tiles show `hold: clear` (and `on <c> of <t> · hold: clear` for multi-display targets). Holding a lit source for `HOLD_MS` clears only the displays in the active target that show it; holding an unlit source does nothing.
- Optimistic pending routes, clears, and display power (`EXPECT_TIMEOUT_MS`, default `8000`) with refresh reconciliation and timeout reversion, plus offline suppression (`Offline`, status `1`).
- Single node-context state object `"state"` (ADR 0021) with complete feedback payloads and arrow `text1: ""`.

**Out**

- Video wall routing and scene recall (`nhd-videowall-ui`).
- Endpoint and controller reboot (Service component, P7).
- Multiview layout control.
- Wiring into `sites/lock-demo`, panel layout generation, and deleting `nhd-matrix-ui` (Q41).

**Non-goals**

- Touch App zones defined outside NetworkHD Console (ADR 0025).
- Per-zone audio-only or USB breakaway routing.
- Polling or issuing commands directly (the component emits link messages for `nhd-ctl`).

**Exit criteria**

- One spec per behaviour in `components/test/nhd-zones-ui_spec.js`.
- The formal verifier (`.claude/skills/verify-nhd-zones-ui-formal`) passes in `tests/check.sh` and catches all deliberate mutations under `--self-test`.
- `tools/validate_flow.py components/nhd-zones-ui.json` exits `0`.
- Proven on hardware once wired into `lock-demo` (Q41).

## Hold-press

Momentary push/release timer for touch panel `ui command` buttons (`components/hold-press.json`, 1.0.0).

### Scope

**Not yet marked finished** (ADR 0024): `MAX_MS` expiring before `HOLD_MS` (emitting `Tap` on Output 1) does not yet have a spec in `components/test/hold-press_spec.js`.

**In**

- Accepts `ui command` push/release events on one input (`msg.payload.event`, `msg.websocket.originalData.event`, or string `msg.payload`, case-insensitive `"Push"` / `"Release"`).
- Emits `Tap` (Output 1) when released before `HOLD_MS` (default `600`).
- Emits `Hold` (Output 2) at `HOLD_MS`, then repeats every `REPEAT_MS` (default `0`, disabled) while held.
- Repeat-only mode (`HOLD_MS = 0`): emits `Hold` immediately on Push, repeats every `REPEAT_MS` while held, never emits `Tap`, and emits `Released after hold` on Release.
- Emits `Released after hold` (Output 3) on release after hold (forwarding the incoming release message) or when the `MAX_MS` (default `10000`, `0` disables) safety stop fires while `held` (if `MAX_MS` expires before `HOLD_MS`, it emits `Tap` on Output 1 instead), synthesizing a release-shaped message carrying the push's `path` and `topic`.
- Ignores stray `Release` events while `idle`, resets status to `idle` when a new `Push` arrives while `held` with `HOLD_MS > 0` (missed release; repeat-only mode stays `held`), and updates node status (`idle` / `held`).

**Out**

- None.

**Non-goals**

- Timing presses inside self-contained components that own their own press timing (for example Lock screen Delete tap and hold).
- Sending device commands or building touch panel feedback messages.
- Coordinating state across multiple buttons or instances (each instance keeps its own node-scoped context).

**Exit criteria**

- One spec per behaviour in `components/test/hold-press_spec.js`.
- `tools/validate_flow.py components/examples/hold-press-example.json` exits `0`.

## Expect-confirm

Optimistic feedback controller for static touch panel pages (`components/expect-confirm.json`, 1.0.0, [ADR 0005](../docs/adr/0005-expect-confirm-for-optimistic-feedback.md)).

### Scope

**Finished** at 1.0.0 (ADR 0024). It takes only bug fixes from here.

**In**

- Tracks per-key pending expectations (`msg.topic === "expect"`, `{ key, value, timeoutMs? }`) against device-reported state (`msg.topic === "state"`, `{ key, value }`, including `"offline"`).
- Output 1 (`Show`) emits `{ key, value, pending: true }` when an expectation is set, passes `{ key, value, pending: false }` through when no expectation is pending, and confirms early with `{ key, value, pending: false }` on a matching state (deep equality for objects regardless of key order).
- Holds mismatched state values while pending, and replaces an older expectation and timer when a new `expect` arrives for the same key.
- Output 2 (`Timed out`) emits `{ key, expected, actual }` on timeout (`timeoutMs` or `DEFAULT_TIMEOUT_MS = 8000`, with `actual: undefined` when no prior `state` was received), followed by Output 1 emitting `{ key, value: actual, pending: false }`.
- Updates node status with `<n> pending`.

**Out**

- None.

**Non-goals**

- Wrapping dynamic paged UI components whose slots do not map 1:1 to static keys (`nhd-matrix-ui`, `nhd-videowall-ui`, `nhd-zones-ui`; [ADR 0005](../docs/adr/0005-expect-confirm-for-optimistic-feedback.md)).
- Writing device state to `global.<prefix>` or `flow` context ([ADR 0004](../docs/adr/0004-state-only-from-replies.md)).
- Sending device commands or re-polling directly (the tab wires Output 2 to `<PREFIX> Poll Now`).

**Exit criteria**

- One spec per behaviour in `components/test/expect-confirm_spec.js`.
- The formal verifier (`.claude/skills/verify-expect-confirm-formal`) passes in `tests/check.sh`.
- `tools/validate_flow.py components/examples/expect-confirm-example.json` exits `0`.

## Watchdog

Device online-state machine (`components/watchdog.json`, 1.1.0).

### Scope

**Not yet marked finished** (ADR 0024): invalid or non-positive `TIMEOUT_MS` fallback to `60000` does not yet have a spec in `components/test/watchdog_spec.js`.

**In**

- Owns a device's online state as a three-state machine (`waiting`, `online`, `offline`) fed by device replies and `msg.topic = "socket lost"`.
- Resets the `TIMEOUT_MS` (default `60000`) silence timer on any reply (any message without `msg.topic = "socket lost"`); invalid or `<= 0` values fall back to `60000`.
- Output 1 (`Offline`) emits `{ payload: false }` once on `TIMEOUT_MS` silence or on `socket lost` while `waiting` or `online`; repeated `socket lost` messages and timeouts while already `offline` do nothing.
- Output 2 (`Back online`) emits `msg` with `msg.payload = true` on the first reply after deploy or after going offline (from either timeout or socket loss), restoring the silence timer.
- Updates node status: `waiting`, `online`, `offline – no reply <TIMEOUT_MS/1000> s`, or `offline – socket lost`.

**Out**

- None.

**Non-goals**

- Writing `global.<prefix>.online` or emitting `<prefix>.online` state changes directly (the tab wires `Offline` / `Back online` through `Store <prefix>.online`).
- Per-command Telnet retries or reconnecting sockets (`docs/style-guide.md`).
- Polling the device to detect silence.

**Exit criteria**

- One spec per behaviour in `components/test/watchdog_spec.js`.
- `tools/validate_flow.py components/examples/watchdog-example.json` exits `0`.

## NHD Video Wall UI

[Version 4.0.0](nhd-videowall-ui.json) keeps the wall and scene controls from [ADR 0025](../docs/adr/0025-zones-first-nhd-panel.md). P6 follows the same source-first pattern as Zones under [ADR 0026](../docs/adr/0026-source-first-routing.md).

### Scope

**In**

- P4 Video Walls (`WALLS_PAGE`): wall cards (`_W1..n`, `_W_PREV`/`_W_NEXT`) showing each wall's active scene (`"No active scene"` when unknown, `"Offline"` when offline). Tap a wall to select it and open P6 (`ROUTE_PAGE`).
- P5 Scenes (`SCENES_PAGE`): scene cards (`_SC1..n`, `_SC_PREV`/`_SC_NEXT`) with `Push` + `Release`. Active scene shows `status: 2` and `text2: "Active"`; inactive cards show `text2: "hold to recall"`. Tap (Release before `HOLD_MS`) opens P6 for that scene without recalling it; hold `HOLD_MS` (default `800`) recalls it (Output 1) and shows it active in place without changing pages.
- On P6 **Wall Routing**, tap an input on the left. Tap each output on the right to send it that input. Each output names its current source. All outputs showing the selected input light up, including pending routes. An output tap with no visible selection does nothing.
- The input stays selected until you pick another input or leave P6. Paging through outputs preserves the selection. Paging the selected input out of view hides its highlights and disables tap routing until you return. If discovery removes the selected input, select another one.
- Hold any uncovered wall display for `HOLD_MS` (default 800 ms) to clear it, even without an input selected. A Logical screen ignores a hold. Release after a hold never routes.
- A press acts only on the last drawn slots. The component cancels gestures when the selected input, output, scene, or page changes. A clear also requires the latest device route to match the source shown at Push.
- Optimistic pending scenes, Logical Screens, and display routes (`EXPECT_TIMEOUT_MS`, default `8000`) with refresh reconciliation, timeout reversion, raw unknown source alias preservation, and offline suppression (`"Offline"`, `status: 1`).
- Single node-context state object `"state"` (ADR 0021) with complete feedback payloads and arrow `text1: ""`.

**Out**

- Zone routing and display power (`nhd-zones-ui`).
- Endpoint and controller reboot (Service component, P7).
- Multiview and wscene2 window layout control.
- Wiring into `sites/lock-demo` and regenerating `tools/nhd_panel_layout.py` (Q56).

**Non-goals**

- Polling the active scene (no NHD API query exists; ADR 0013).
- Clearing a Logical screen (ADR 0026).
- Issuing commands directly (the component emits link messages for `nhd-ctl`).

**Exit criteria**

- One spec per behaviour in `components/test/nhd-videowall-ui_spec.js`.
- The formal verifier (`.claude/skills/verify-nhd-videowall-ui-formal`) passes in `tests/check.sh` and catches all deliberate mutations under `--self-test`.
- `tools/validate_flow.py components/nhd-videowall-ui.json` exits `0`.
- Proven on hardware once wired into `lock-demo` (Q56).

### Migrating from 3.x to 4.0.0

Keep the P4 and P5 wiring and all five output ports. On P6, move Release from the inputs to the outputs. Update any instance overrides for the new slot counts. Prefix each suffix with `PATH_PREFIX` (default `NHD_VW`).

| P6 control | Default slots | Suffix | Events |
| --- | --- | --- | --- |
| Left input list | `SRC_SLOTS=4` | `_SRC1` through `_SRC4` | Push |
| Right output grid | `TARGET_SLOTS=6` | `_TG1` through `_TG6` | Push and Release (`push_release`, both outputs) |
| Pagers | | `_SRC_PREV`, `_SRC_NEXT`, `_TG_PREV`, `_TG_NEXT` | Push |
| **Scenes** and **Back** | | `_SCENES`, `_BACK_TG` | Push alongside local navigation |

Wire every other P6 exit too. For example, on the **Zones** and **Video Wall** tabs, use a change node to set `msg.path` to `NHD_VW_BACK_TG` on the branch into this component. Exit events cancel holds and reset selection without sending `page`.

Logical screens appear first in alphabetical order. Wall displays follow in numerical order, excluding decoders covered by a Logical screen in the viewed scene. Input and output cards use status 1 for idle, 2 for selected or matching, and 3 for empty. Keep both text fields visible. Output `text2` shows the source label, raw unknown alias, `Unrouted`, or `Offline`.

### Migrating from 2.x to 3.0.0

- **Env vars:** rename `CLEAR_HOLD_MS` to `HOLD_MS` (default `800`, shared by P5 scene holds and P6 lit-source holds). Rename `IN_SLOTS` to `SRC_SLOTS` (default `6`). Default `TARGET_SLOTS` changes from `6` to `4` (targets moved to the left list, matching `nhd-zones-ui`).
- **Button paths and events:**
  - P4 `_W1..n` (`Push`): unchanged path; `text2` now shows the wall's active scene instead of its scene count, and tapping flips to `ROUTE_PAGE` (P6) instead of `SCENES_PAGE` (P5).
  - P5 `_SC1..n`: add `Release` alongside `Push`. Tapping (Release before `HOLD_MS`) opens `ROUTE_PAGE` (P6) for that scene without sending Output 1; holding `HOLD_MS` sends Output 1 (`scene active`) in place without emitting `page`. Inactive cards show `text2: "hold to recall"`, active cards show `"Active"`.
  - P6 targets `_TG1..m` (`Push` only; `Release` is no longer needed on targets) now sit on the left list (`TARGET_SLOTS` default `4`).
  - P6 sources rename `_IN_UP`/`_IN_DN` to `_SRC_PREV`/`_SRC_NEXT` and `_IN1..k` to `_SRC1..k` (`SRC_SLOTS` default `6`, `Push` + `Release` for tap-to-route and hold-to-clear).
  - P6 top bar **Scenes** button: wire `Push` on `<PATH_PREFIX>_SCENES` alongside its local page flip to P5 so holds are cancelled cleanly.
- **Outputs:** unchanged 5-port layout (Output 1 `scene`, Output 2 `lscreen`, Output 3 `route`, Output 4 `clear`, Output 5 `feedback`) plus status port.
- **Internal state:** replaces `selectedScene`, `selectedInput`, `inPage`, and `holds` with `viewedScene`, `selectedTarget`, `srcPage`, `sceneHolds`, and `srcHolds`.

## NHD Service UI

NetworkHD P7 Service reboot component (`components/nhd-service-ui.json`, 1.0.0, [ADR 0025](../docs/adr/0025-zones-first-nhd-panel.md)).

### Scope

**In**

- Five categories on the left (`_CAT1..5`, paged with `_CAT_PREV` / `_CAT_NEXT`): **Controller**, **All endpoints**, **Encoders**, **Decoders**, and **Zones** (`global.<PREFIX>.groups`, alphabetical, non-empty groups only).
- Reboot targets on the right (`_TGT1..6`, paged with `_TGT_PREV` / `_TGT_NEXT`), with an **All …** tile first on every multi-target category (`All endpoints`, `All encoders`, `All decoders`, `All zones`).
- Every reboot requires a `HOLD_MS` (default `3000`, non-positive values fall back to `3000`) hold on `_TGT<s>` (`Push` + `Release`). Releasing early cancels the hold and emits nothing.
- Output 1 (`Reboot`) emits `{ endpoint }` matching `nhd-ctl` 2.5.0's `NHD Reboot` link in (`"controller"`, `"in<n>"`, `"out<n>"`, `"group:<name>"`, or a non-empty array of endpoint IDs). Never mixes `"controller"` with endpoints.
- Rebooting state derives solely from `global.<PREFIX>.rebooting` (never set optimistically). Active targets show `Rebooting m:ss` (status `2`), driven by a 1 s tick timer (`TICK_MS`) that runs only while at least one key is rebooting. **Controller** keeps showing `Rebooting m:ss` while `online === false`.
- Every `CAT<s>` and `TGT<s>` Push checks the last drawn snapshot (`state.shown`, including target membership); silent changes redraw and emit nothing. `_BACK` cancels active holds without emitting `page`.
- Single node-context state object `"state"` (ADR 0021) with complete feedback payloads and arrow `text1: ""`.

**Out**

- Lock screen gating (`LOCK2` / P8, wired by the site in Q41).
- Device reset / factory default (`config set device reset`, API 5.2).
- Wiring into `sites/lock-demo` (Q41).

**Non-goals**

- Polling `devicelist` or sending Telnet commands directly (wires to `nhd-ctl`'s `NHD Reboot` link in).
- Optimistic `Rebooting` feedback before the NHD acknowledges the reboot.
- Allowing a tap reboot or `HOLD_MS <= 0`.

**Exit criteria**

- One spec per behaviour in `components/test/nhd-service-ui_spec.js`.
- The formal verifier (`.claude/skills/verify-nhd-service-ui-formal`) passes in `tests/check.sh` and catches all deliberate mutations under `--self-test`.
- `tools/validate_flow.py components/nhd-service-ui.json` exits `0`.
- Proven on hardware once wired into `lock-demo` (Q41).

## NHD Home UI

NetworkHD P1 Home status banner and **Displays On** / **Displays Off** component (`components/nhd-home-ui.json`, 1.0.0, [ADR 0025](../docs/adr/0025-zones-first-nhd-panel.md)).

### Scope

**In**

- Status banner (`_STATUS`, `Push` + `Release`): shows `NHD Online` (status `2`) with elapsed uptime (`Up m:ss` / `h:mm:ss` / `d h:mm`) from `global.<PREFIX>.onlineSince` (accepting 1970 SYN-CTL epochs, Q43), or `NHD Offline` (status `1`, `Offline` / `Waiting...`).
- Hold `_STATUS` for `BANNER_HOLD_MS` (default `2000`) to emit `page: SERVICE_KEYPAD_PAGE` (default `P8`) on the `_STATUS` feedback item, both online and offline. Releasing early cancels the hold and emits nothing.
- Uptime tick timer (`TICK_MS`, default `1000`) runs only while `online === true` and `onlineSince` is a valid non-negative finite number.
- **Displays On** / **Displays Off** (`_DISP_ON`, `_DISP_OFF`, `Push`): target every discovered decoder in `global.<PREFIX>.endpoints.outputs` (sorted ascending, including wall decoders). Output 1 emits `{ output }` for `NHD: Display on output` (API 8.1 `config set device cec onetouchplay`); Output 2 emits `{ output }` for `NHD: Display standby output` (API 8.1 `config set device cec standby`). No raw CEC hex is used.
- At send time, records `sentAt = Date.now()` and checks `global.<PREFIX>.displayPowerAt["out<n>"]` strictly at `ACK_TIMEOUT_MS` (default `15000`, timer-based so `rbe` does not matter). Counts a decoder acknowledged only when that timestamp is a finite number `>= sentAt`; lists any unacknowledged decoders as `No ack: OUT<n>, ...` (status `1`) or `All acked` (status `2`). Never infers acknowledgement from `global.<PREFIX>.displayPower`.
- `_DISP_ON` and `_DISP_OFF` Push check the last drawn snapshot (`state.shown`: `online` and `outKey`); silent changes redraw and emit nothing.
- Single node-context state object `"state"` (ADR 0021) with complete feedback payloads.

**Driver dependency (pending follow-up)**

- Requires `nhd-ctl` 2.5.1 or later, which sets `global.<PREFIX>.displayPowerAt["out<n>"]` to `$millis()` each time it parses a `config set device cec onetouchplay|standby` echo for that output, even when `displayPower` does not change. With an older driver every decoder reports `No ack` after 15 s.

**Out**

- Lock screen keypad (`LOCK2` / P8) and **Control** button (`LOCK1_OPEN` -> P2), wired by the site in Q41.
- Raw CEC commands (`NHD Send CEC`, API 8.2) or custom CEC hex codes.
- Wiring into `sites/lock-demo` (Q41).

**Non-goals**

- Inferring display power acknowledgement from `global.<PREFIX>.displayPower` (ADR 0025: acknowledged means the NHD echoed the command).
- Detecting whether the attached display actually turned on or off (the NHD reports nothing about the display itself here).
- Polling or sending Telnet commands directly.

**Exit criteria**

- One spec per behaviour in `components/test/nhd-home-ui_spec.js`.
- The formal verifier (`.claude/skills/verify-nhd-home-ui-formal`) passes in `tests/check.sh` and catches all deliberate mutations under `--self-test`.
- `tools/validate_flow.py components/nhd-home-ui.json` exits `0`.
- Proven on hardware once wired into `lock-demo` (Q41) with `nhd-ctl` 2.5.1.

## Component rules

- `function` nodes are allowed only inside component subflows. Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui`, `nhd-videowall-ui`, `nhd-zones-ui`, `nhd-service-ui`, and `nhd-home-ui`. Bare `function` nodes on a tab remain flagged by the validator and fail if `info` is empty.
- Six helpers are duplicated between `nhd-matrix-ui` and `nhd-videowall-ui`: `readPosInt`, `readMs`, `displayLabel`, `sortedNumericKeys`, `parseRouteInput`, and `clearAllHolds`. (`clearAllHolds` differs only in signature: `nhd-matrix-ui` passes `state`, `nhd-videowall-ui` closes over it.) Sharing them waits for a third NHD UI component. See [ADR 0021](../docs/adr/0021-single-function-node-for-stateful-ui-components.md).
- Components keep internal state in their own node-scoped `context`, never in `flow` or `global` context.
- A component may time its own presses when the timing is part of its contract (Lock screen Delete tap and hold). **Hold-press** is for presses wired on room tabs.
- Every component uses semver in `meta.version` and documents its purpose, interface, and changelog in both `meta.desc` and the subflow `info`.
- Sites embed a copy of the subflow in their flow JSON so each site remains a single importable file for SYN-CTL `Import > Replace` with no build step.
- `tools/validate_flow.py` compares each embedded subflow whose `name` matches `components/*.json` (override path with `--components DIR`). A version difference reports a warning (`site uses <name> <v>, library has <v>`), and matching versions with different functional content (node types, `func`/`libs`/`outputs`, wire topology, or `env` defaults) report an error. When validating a component file directly inside `components/`, it also fails (`component-missing-spec`) if a `function` node longer than 150 lines has no matching `components/test/<name>_spec.js`.

## Importing into a site

1. Open the site flow in Node-RED and import `components/<kebab-name>.json` (or copy the subflow definition and its internal nodes into the site flow JSON).
2. Place subflow instances inside a group on a tab, configure their instance properties (`HOLD_MS`, `REPEAT_MS`, `MAX_MS`, `DEFAULT_TIMEOUT_MS`, `TIMEOUT_MS`), and export the site flow.
3. Validate the exported flow with `python3 tools/validate_flow.py sites/<site>/flows/<name>.json`.
4. Do not edit internal nodes of a library subflow inside a site flow; update the library component instead and re-import.

## Bumping versions

1. Update the subflow in `components/<kebab-name>.json` and increment `meta.version` according to semver.
2. Update `meta.desc` and the changelog in the subflow `info`.
3. Update the corresponding spec in `components/test/` and example in `components/examples/`.
4. Run the component tests and validator checks before committing. Existing site flows using an earlier version will emit a version-drift warning until updated.

## Running tests

Component unit tests (using `mocha`, `node-red` 4.0.9, and `node-red-node-test-helper`):

```bash
cd components && npm ci && npm test
```

Validator tests and example flow checks:

```bash
python3 -m pytest tools/test_validate_flow.py
python3 tools/validate_flow.py components/examples/hold-press-example.json
python3 tools/validate_flow.py components/examples/expect-confirm-example.json
python3 tools/validate_flow.py components/examples/watchdog-example.json
python3 tools/validate_flow.py components/examples/lock-screen-example.json --panel components/examples/lock-screen.json
```
