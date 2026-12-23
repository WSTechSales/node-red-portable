# NHD-CTL-PROv2 Control Driver

Back to [Control drivers](../../README.md) and [README](../../../README.md). See also [Setup wizard](../../../palette/node-red-setup-wizard/README.md).

- **Category:** `networkhd`
- **Flow:** `nhd-ctl.json` (`Driver version: 2.5.1`, node-ID prefix `drv_nhd_`)
- **Transport:** TCP `:23` (raw Telnet, no login)
- **API document:** `api/NetworkHD_API_v6.7.pdf`
- **Simulator profile:** `nhd-ctl`
- **Embedded components:** `Watchdog` (`components/watchdog.json`)

## Scope

This driver covers what a SYN-CTL panel or a **Room tab** needs to run an NHD system day to day (ADR 0024). Versions in brackets are planned releases. A feature without a version is built.

**In**

- Discovery, online state, endpoint online state and problems.
- Video, audio and USB routing, video and audio breakaway, video source port.
- Standard and wall-in-wall video walls.
- CEC on and standby (`2.5.1`: publishes `displayPowerAt` per output on every CEC power echo), sink power, RX analog volume and mute.
- **Zones** (2.3.0): Console display groups from `config get devicejsonstring`, published as `global.nhd.groups`. A decoder list also accepts `group:<name>`, sent as one command for every decoder in the group. The driver also publishes when it last saw the NHD come online (`global.nhd.onlineSince`).
- Send IR, serial and CEC to an endpoint: `infrared`, `serial` and `cec` (API 8.2). Listen for received IR, serial and CEC on an endpoint (`matrix infrared2 set`, `serial2`, `config set device cec notify`, API 6.5, 6.6, 12.1) and pass `notify irinfo`, `serialinfo` and `cecinfo` out as events on `-> NHD Received` (API 12.2). The codes belong to the site or to the controlled device's driver, never to this driver.
- Reboot (2.5.0): the controller (`config set reboot`), and any list of encoders, decoders or a zone (`config set device reboot`, API 5.1).
- Multiview (2.6.0): every API section 11 command and the 13.5 queries, with published Multiview state per decoder.

**Out**

- Analog audio routing (`matrix audio2`) and ARC (`matrix audio3`).
- TX and RX audio settings beyond RX analog volume and mute, and the TX audio source.
- IR and serial routing between two endpoints. Set it up in NetworkHD Console.

**Non-goals**

- Device reset (API 5.2), session alias mode (API 4.1) and USB port mode (API 7.3).
- Image preview streams (API 14).
- Zones defined only in the NetworkHD Touch App.

**Exit criteria**

- All eight bars of the Reference Driver Checklist ([`drivers/README.md`](../../README.md)) hold.
- Every **In** item is in "Commands Sent".
- Every **In** feature has one recorded bench pass (`runtime/nr synctl watch`).

Built, not proven on hardware: IR and serial (no device on the bench ports), raw CEC send and listen, reboot (2.5.0, simulator only), and Multiview (no Multiview decoder on the bench). The driver is not **Finished** until a bench proves them.

## Environment Variables

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `NHD_IP` | `str` | `NHD-IP-NOT-SET` | NHD-CTL-PROv2 IP address |
| `NHD_INPUTS` | `num` | `2` | Expected number of `IN<n>...` TX/TRX endpoints |
| `NHD_OUTPUTS` | `num` | `2` | Expected number of `OUT<n>...` RX/TRX endpoints |
| `DEBUG_RAW` | `bool` | `false` | Enable raw controller reply logging on `NHD raw replies` |
| `REBOOT_CLEAR_MS` | `num` | `90000` | Fallback ms after a reboot ack before a `devicelist` listing that endpoint may clear `rebooting.<ep>` without first seeing it absent |
| `NHD_VW_WALL` | `str` | `""` | Video wall name used by the `NHD Video Wall (test)` buttons |
| `NHD_VW_SCENE` | `str` | `""` | Standard scene name on that wall (test buttons) |
| `NHD_VW_LSCREEN` | `str` | `""` | Logical screen name in that scene (test buttons) |
| `NHD_VW_WSCENE` | `str` | `""` | Wall-in-wall scene name on that wall (test buttons) |

The four `NHD_VW_*` variables only feed the test buttons. With a blank value the command builders report a problem on `NHD problems` and send nothing. A Site flow does not use them: it sends `msg.wall`, `msg.scene` and the other fields itself.

## Endpoint Alias Convention

Set aliases in NetworkHD Console as `IN<n>...` (TX/TRX), `OUT<n>...` (RX/TRX), and `USB<n>...` (TX/RX/TRX), e.g. `IN1-PRESENT`, `OUT1-MAIN`, `USB1-Camera`. Discovery (`config get name`) runs on connect, 0.5 s after deploy, and every 5 min, storing aliases in `global.nhd.endpoints`.

**Combined TRX alias.** A TRX or TRXF endpoint that is both an encoder and a decoder is named `IN<n>OUT<m>-<in-name>-<out-name>` (the Q-SYS plugin convention, API 3.7; `-<in-name>`, `-<out-name>` and both names may be omitted, e.g. `IN3OUT6`, `IN3OUT6-BluRay-Lounge`). Discovery registers it as input `n` and output `m`, and `global.nhd.endpoints.inputs.<n>` and `.outputs.<m>` both hold the full alias, so commands send it unchanged. The TX and RX checks run per role: a combined alias on a TX or RX hostname is refused (both halves) and listed in `global.nhd.problems`. An alias that matches only in part (`IN3OUTx`, `IN3OUT-Lounge`, an en dash for the hyphen) is listed in `global.nhd.problems` as unrecognised and registers nothing.

**How a reply resolves a combined alias.** `global.nhd.ids` still maps one key to one lowercase alias. A combined alias maps to `in<n>` (the TX side) and the extra key `<alias> rx` (the alias plus a space and `rx`, which no real alias can contain) maps to `out<m>`. Stores for a decoder position (route destination, sink power, CEC display power, analog mute) look up `<alias> rx` first and fall back to the plain alias; stores for an encoder position (route source, video wall sources, input port) use the plain alias. `devicelist` reports both keys. Aliases that are not combined have no `rx` key, so their lookups are unchanged.

## Link Contract

- **Link in `NHD Telnet`:** `msg.payload` = NetworkHD command string without CR/LF.
- **Numbered command link ins:**
  - `NHD: Route input → output` (`msg.input`, `msg.output` number, `"group:<name>"`, or array mixing them, optional `msg.stream` = `"all"` | `"video"` | `"audio"`)
  - `NHD: Clear output` (`msg.output` number, `"group:<name>"`, or array mixing them, optional `msg.stream` = `"all"` | `"video"` | `"audio"`)
  - `NHD: USB n → input` (`msg.usb`, `msg.input`)
  - `NHD: Clear USB n` (`msg.usb`)
  - `NHD: Display on output` / `NHD: Display standby output` (`msg.output` number, `"group:<name>"`, or array mixing them)
  - `NHD: Sink power output` (`msg.output` number, `"group:<name>"`, or array mixing them, `msg.power` = `"on"` | `"off"`)
  - `NHD: Analog volume output` (`msg.output`, `msg.action` = `"up"` | `"down"` | `"mute"` | `"unmute"`)
  - `NHD: Video source switch input` (`msg.input`, `msg.source` = `"hdmi"` | `"usb-c"`)
- **IR, serial and CEC link ins** (see `NHD IR, Serial and CEC Commands`; `group:<name>` expands to `global.nhd.groups` in sequence order, deduplicated by resolved alias; quotes/CR/LF or invalid parameters record a problem and send nothing):
  - `NHD Send IR` (`msg.endpoint` = `"in<n>"` | `"out<n>"` | `"group:<name>"` | array mixing them, `msg.data` string with no `"`, CR or LF)
  - `NHD Send Serial` (`msg.endpoint`, `msg.data` string with no `"`, CR or LF, optional `msg.baud` `9600`, `msg.bits` `8`, `msg.parity` `"n"`, `msg.stop` `1`, `msg.cr`/`msg.lf`/`msg.hex` bool or `"on"`/`"off"`, default `false`)
  - `NHD Send CEC` (`msg.output` number, `"group:<name>"`, or array mixing them, `msg.data` hex string without spaces)
  - `NHD Listen` (`msg.endpoint`, `msg.kind` = `"ir"` | `"serial"` | `"cec"`, `msg.enabled` bool or `"on"`/`"off"`)
- **Link in `NHD Reboot`:** `msg.endpoint` = `"controller"` (sends `config set reboot`) or `"in<n>"` | `"out<n>"` | `"group:<name>"` | array mixing them (sends one `config set device reboot <alias1> <alias2> ...`, API 5.1). `group:<name>` expands from `global.nhd.groups` in sequence order, deduplicated by resolved alias (combined TRX resolves to one alias). Missing, empty, invalid, unknown or mixed targets (`controller` + endpoint) record a problem in `global.nhd.problems` and send nothing.
- **Link out `-> NHD Received`:** event stream, not stored in `global.nhd` (also wired to `NHD Received` -> disabled debug `NHD received events` so sites that do not subscribe stay clean). Emits `{ topic: "nhd.received.<kind>.<endpoint>", payload: { endpoint, kind, format, data } }` from `notify irinfo` (`kind: "ir"`, `format: "raw"`), `notify serialinfo` (`kind: "serial"`, `format: "hex"` | `"ascii"`, multi-line body joined with `\n`), and `notify cecinfo` (`kind: "cec"`, `format: "hex"`) (API 12.2). Combined TRX resolves via `<alias> rx` first; unknown aliases pass through as sent.
- **Video wall link ins (by name):** see [Video Walls](#video-walls). Every one takes `msg.wall` and `msg.scene` (the scene or wscene name):
  - `NHD: Scene active`
  - `NHD: Scene source` (`msg.x`, `msg.y`, `msg.input`)
  - `NHD: Logical screen source` (`msg.lscreen`, `msg.input`)
  - `NHD: Wscene active`
  - `NHD: Window open` (`msg.window`, `msg.x`, `msg.y`, `msg.h`, `msg.v`, `msg.input`)
  - `NHD: Window close` (`msg.window`)
  - `NHD: Window source` (`msg.window`, `msg.input`)
  - `NHD: Window adjust` (`msg.window`, `msg.x`, `msg.y`, `msg.h`, `msg.v`)
  - `NHD: Window layer` (`msg.window`, `msg.layer` = `"up"` | `"down"` | `"top"` | `"bottom"`)
- **Link in `NHD Poll Now`:** triggers a 2 s-debounced poll (`matrix video get`, `matrix audio get`, `matrix usb get`, `config get devicelist`, `vw get`). Each request restarts the 2 s timer, so a burst of `matrix set` and `notify` lines runs one poll.
- **Link in `NHD Discover`:** triggers a 3 s-collapsed discovery (`config get name`, `scene get`, `wscene2 get`, `config get devicejsonstring`).
- **Link out `-> NHD State Changed`:** emits `{ topic, payload }` on `nhd.online`, `nhd.onlineSince`, `nhd.endpointsOnline`, `nhd.rebooting`, `nhd.groups`, `nhd.routes.video.out<n>`, `nhd.routes.audio.out<n>`, `nhd.routes.usb.usb<n>`, `nhd.displayPower.out<n>`, `nhd.displayPowerAt.out<n>`, `nhd.sinkPower.out<n>`, `nhd.audioMute.out<n>`, `nhd.inputPort.in<n>`, `nhd.videowallOutputs`, `nhd.videowall.<wall>.active`, `nhd.videowall.<wall>.lscreen.<scene>_<lscreen>`, `nhd.videowall.<wall>.window.<window>`.

## Commands Sent

| Command | API Section |
| --- | --- |
| `matrix set <in\|null> <out...>` | Sec 6.1 |
| `matrix video set <in\|null> <out...>` | Sec 6.2 |
| `matrix audio set <in\|null> <out...>` | Sec 6.3 |
| `matrix usb set <in\|null> <usb>` | Sec 6.4 |
| `config set device info video_source_switch=hdmi\|usb-c <in>` | Sec 7.1 |
| `config set device cec onetouchplay\|standby <out...>` | Sec 8.1 |
| `config set device sinkpower on\|off <out...>` | Sec 8.1 |
| `config set device audio volume up\|down\|mute\|unmute analog <out>` | Sec 9.1 |
| `infrared "<irdata>" <in\|out>` | Sec 8.2 |
| `serial -b <baud>-<bits><parity><stop> -r <on\|off> -n <on\|off> -h <on\|off> "<data>" <in\|out>` | Sec 8.2 |
| `cec "<cecdata>" <out>` | Sec 8.2 |
| `matrix infrared2 set <in\|out> api\|null` | Sec 6.5 |
| `matrix serial2 set <in\|out> api\|null` | Sec 6.6 |
| `config set device cec notify on\|off <in\|out>` | Sec 12.1 |
| `config set reboot` | Sec 5.1 |
| `config set device reboot <TX\|RX...>` | Sec 5.1 |
| `config get devicelist`, `config get name` | Sec 13.1, 13.2 |
| `config get devicejsonstring` | Sec 13.1, Appendix A |
| `matrix video get`, `matrix audio get`, `matrix usb get` | Sec 13.3 |
| `scene active <wall>-<scene>` | Sec 10.1 |
| `scene set <wall>-<scene> <X> <Y> <TX>` | Sec 10.1 |
| `vw change <wall>-<scene>_<lscreen> <TX>` | Sec 10.1 |
| `wscene2 active <wall>-<wscene>` | Sec 10.2 |
| `wscene2 window open <wall>-<wscene> <wname> <X> <Y> <H> <V> <TX>` | Sec 10.2 |
| `wscene2 window close <wall>-<wscene> <wname>` | Sec 10.2 |
| `wscene2 window change <wall>-<wscene> <wname> <TX>` | Sec 10.2 |
| `wscene2 window adjust <wall>-<wscene> <wname> <X> <Y> <H> <V>` | Sec 10.2 |
| `wscene2 window move <wall>-<wscene> <wname> up\|down\|top\|bottom` | Sec 10.2 |
| `scene get`, `wscene2 get`, `vw get` | Sec 13.4 |

## State (`global.nhd`)

`global.nhd` is the published public contract for Room tabs and UI components (`nhd-matrix-ui`, `nhd-videowall-ui`). It holds only completed state derived from device replies, with no underscore-prefixed cursors or staging buffers.

```js
global.nhd = {
  online: true | false,                                // from NHD Watchdog
  onlineSince: 1766414111000 | null,                   // ms epoch set on Watchdog Back online, null on Offline
  endpoints: {
    inputs:  { "<n>": "<alias>" },                     // config get name
    outputs: { "<n>": "<alias>" },                     // config get name
    usb:     { "<n>": "<alias>" }                      // config get name
  },
  ids: { "<lowercase alias>": "in<n>" | "out<n>" | "usb<n>" }, // + "<alias> rx": "out<m>" for combined TRX
  problems: ["<plain text>", ...],                     // discovery, unknown endpoint/group, or vw failure
  endpointsOnline: ["in<n>", "out<n>", ...],           // config get devicelist
  rebooting: { "controller" | "in<n>" | "out<n>": true }, // reboot acks; cleared on devicelist / Back online
  groups: { "<name>": ["out<n>", ...] },               // config get devicejsonstring (sequence order, excl. ungrouped)
  routes: {
    video: { "out<n>": "in<m>" | "null" | "<alias>" }, // matrix video get
    audio: { "out<n>": "in<m>" | "null" | "<alias>" }, // matrix audio get
    usb:   { "usb<n>": "in<m>" | "null" | "<alias>" }  // matrix usb get
  },
  displayPower:   { "out<n>": "on" | "standby" },      // CEC onetouchplay / standby acks
  displayPowerAt: { "out<n>": 1766414111000 },         // ms epoch on every CEC power echo
  sinkPower:    { "out<n>": "on" | "off" },            // sinkpower acks
  audioMute:    { "out<n>": true | false },            // analog volume mute / unmute acks
  inputPort:    { "in<n>": "hdmi" | "usb-c" },         // video_source_switch acks
  videowallOutputs: { "<outNum>": true },              // vw get Row n: lines (flat map)
  videowalls: {
    "<wall>": {
      scenes:         ["<scene>", ...],                          // scene get (committed on blank line)
      wscenes:        ["<wscene>", ...],                         // wscene2 get (committed on blank line)
      active:         { type: "scene" | "wscene", name },        // success acks only
      lscreens:       { "<scene>_<lscreen>": "in<n>" | alias },  // vw get (blank-line commit) + vw change ack
      outputs:        { "<outNum>": true },                      // vw get Row n: lines for this wall
      lscreenOutputs: { "<scene>_<lscreen>": { "<outNum>": true } }, // vw get Row n: lines per logical screen
      windows:        { "<window>": { input, x, y, h, v, layer? } }  // wscene2 window acks
    }
  }
}
```

| Key | Read by | Notes |
| --- | --- | --- |
| `online` | `nhd-matrix-ui`, `nhd-videowall-ui` | Owned solely by `NHD Watchdog`. |
| `onlineSince` | Room tabs (P1 status banner) | Ms epoch set when `NHD Watchdog` emits `Back online`, cleared to `null` on `Offline`. |
| `endpoints.inputs`, `endpoints.outputs` | `nhd-matrix-ui`, `nhd-videowall-ui` | Map of endpoint number strings to exact discovered aliases. |
| `endpoints.usb` | Room tabs | Map of USB endpoint numbers to exact discovered aliases. |
| `ids` | Driver parser | Reverse lookup (lowercase alias to `in<n>` / `out<n>` / `usb<n>`; combined TRX adds `<alias> rx`). |
| `problems` | `NHD problems` debug | Replaced on each discovery run; command/ack errors append deduplicated entries (unknown/empty `group:<name>` included). |
| `endpointsOnline` | Room tabs | Online endpoint IDs from `devicelist is ...` (combined TRX expands to both `in<n>` and `out<m>`). |
| `rebooting` | Room tabs (Service page P7, ADR 0025) | Keys are `"controller"` and/or endpoint IDs (`"in<n>"`, `"out<n>"`), all mapped to `true` (empty `{}` when nothing is rebooting). Set from `system will reboot now` / `the following device will reboot now:` acks (combined TRX sets both `in<n>` and `out<m>`). Endpoint keys clear only when a `devicelist` lists the endpoint after it was seen absent from a `devicelist` since the ack, or when listed in a `devicelist` at least `REBOOT_CLEAR_MS` ms (default `90000`) after the ack (preventing stale polls from clearing it early and fast reboots from sticking). `"controller"` stays `true` while offline and clears on Watchdog `Back online`. |
| `groups` | Room tabs, Zones UI (ADR 0025) | Console display groups from `config get devicejsonstring` (Sec 13.1, Appendix A). Excludes TX endpoints and `"ungrouped"`; combined TRX resolves via `<alias> rx`. Each group's `out<n>` array is sorted by `group.sequence` ascending (tie-broken by output number) and deduplicated. Committed atomically on closing `]` (or immediately for single-line JSON). |
| `routes.video` | `nhd-matrix-ui`, `nhd-videowall-ui` | Values are `"in<n>"`, `"null"`, or the raw alias if unknown. |
| `routes.audio`, `routes.usb` | Room tabs | Same value format as `routes.video`. |
| `displayPower`, `sinkPower`, `audioMute`, `inputPort` | Room tabs | Updated from controller command acks; no separate GET exists for CEC/inputPort. |
| `displayPowerAt` | `nhd-home-ui` | Ms epoch (`$millis()`) written on every `config set device cec onetouchplay\|standby` echo for that output (API 8.1), even when `displayPower` does not change. Also emitted as `nhd.displayPowerAt.out<n>` on `-> NHD State Changed`. |
| `videowallOutputs` | `nhd-matrix-ui`, `nhd-videowall-ui` | Fallback flat map of decoder numbers (`"1": true`) belonging to any video wall, committed at the blank-line end of `vw get`. |
| `videowalls.<wall>.scenes` | `nhd-videowall-ui` | Staged during `scene get` and committed on the blank-line end. |
| `videowalls.<wall>.wscenes` | Room tabs | Staged during `wscene2 get` and committed on the blank-line end. |
| `videowalls.<wall>.active` | `nhd-matrix-ui`, `nhd-videowall-ui` | Success acks only (no active-scene query exists). |
| `videowalls.<wall>.lscreens` | `nhd-matrix-ui`, `nhd-videowall-ui` | Staged during `vw get` and committed on the blank-line end; also updated by `vw change` acks. |
| `videowalls.<wall>.outputs` | `nhd-matrix-ui`, `nhd-videowall-ui` | Decoder numbers (`"1": true`) reported on `Row n:` lines for that wall; committed on the blank-line end of `vw get`. |
| `videowalls.<wall>.lscreenOutputs` | `nhd-matrix-ui`, `nhd-videowall-ui` | Maps each `<scene>_<lscreen>` key to the decoder numbers (`{ "<outNum>": true }`) its `Row n:` lines cover; committed on the blank-line end of `vw get`. |
| `videowalls.<wall>.windows` | Room tabs | Only meaningful while `active.type` is `"wscene"`; activating a wscene clears it. |

**Parser working state (`global.nhd_parser`).** Internal cursors and discovery staging live in a separate sibling global object (`matrixSection`, `vwSection`, `serialOpen`, `serialGot`, `serialLen`, `rebootOpen`, `rebootMeta`, `discovered`) per [ADR 0022](../../../docs/adr/0022-parser-working-state-separate-global.md). `Route by keyword` keeps all rules pure regex so lines remain strictly FIFO; multi-line `scene get`, `wscene2 get`, `vw get` and `config get devicejsonstring` body lines buffer in core `join` nodes and commit to `global.nhd` in one write on the blank line (or closing `]` for `devicejsonstring`) ending each reply. `notify serialinfo` preserves `rawLine` (stripping at most one leading `>` Telnet prompt so device `>` and whitespace remain verbatim), buffers in its own core `join` node while `global.nhd_parser.serialOpen` is `true`, and flushes to `-> NHD Received` when `infolen` is reached, on the next `notify` or poll/reply header, or after 250 ms quiet (reset on deploy). `the following device will reboot now:` sets `global.nhd_parser.rebootOpen` synchronously in `Reboot boundary?` before `Route by keyword`, captures known alias lines into `global.nhd.rebooting` and `global.nhd_parser.rebootMeta` (`{ ackAt, seenOffline }`), and closes on `system will reboot now`, blank/multi-word/JSON lines, `Start serialinfo`, any unknown single token, socket loss, or deploy. Room tabs and components never read `global.nhd_parser`.

## Video Walls

Walls, scenes, logical screens and windows are addressed by **name** (set in NetworkHD Console); sources are **endpoint numbers**, resolved to the discovered alias like every other numbered command.

- **Names:** `msg.wall`, `msg.scene`, plus `msg.lscreen` or `msg.window`. The flow reads `<wall>-<scene>` on the first `-` and `<scene>_<lscreen>` on the last `_`, so **wall names must not contain `-`**.
- **Sources:** `msg.input` is the `n` of `IN<n>`.
- **Unknown names:** a wall or scene missing from the lists the controller reported (`scene get`, `wscene2 get`), a blank logical screen or window name, or an input with no alias goes to `global.nhd.problems` (shown on `NHD problems`) and nothing is sent.
- **Several walls:** one controller can host several walls. Each keeps its own entry in `global.nhd.videowalls`, its own `active`, logical screens and windows, and its own state-changed topics; the driver test runs two walls (`OfficeVW`, `LobbyVW`) side by side.
- **Failures:** a `failure` ack, `failure: <reason>`, or `<name> does not exist` goes to `global.nhd.problems` with the reason.

### State

- **`active`** comes only from success acks, because the controller has no active-scene query. It is empty until the flow itself activates a scene, and it does not notice a scene recalled from elsewhere.
- **`lscreens`, `outputs`, `lscreenOutputs` and `videowallOutputs`** are buffered while `global.nhd_parser.vwSection` is `"vw"` and committed together in one write on the blank line ending `vw get`. During a `vw get`, neither `global.nhd` nor `-> NHD State Changed` exposes emptied or partial state. After `scene active` succeeds the flow re-queries through `NHD Poll Now`, because activation resets the logical screens to the scene's defaults.
- **`scenes` and `wscenes`** are buffered the same way during `scene get` and `wscene2 get` and committed on their blank-line end.
- **UI component usage:** `nhd-matrix-ui` reads `videowalls.<wall>.{active, lscreens, lscreenOutputs, outputs}` (falling back to `videowallOutputs`) to hide only decoders covered by an active Logical Screen. `nhd-videowall-ui` reads `videowalls.<wall>.{scenes, active, lscreens, lscreenOutputs, outputs}` (falling back to `videowallOutputs` on single-wall systems) to list Logical Screens followed by uncovered wall decoders for Split-mode routing.
- **`windows`** is only meaningful while `active.type` is `"wscene"`. Activating a wscene clears the wall's windows without per-window messages. Windows opened elsewhere are not visible: there is no window query.
- **TX aliases** in replies are stored as `in<n>` through `global.nhd.ids`; an alias the discovery does not know is stored as sent.
- **State-changed topics** (through `Only real changes`): `nhd.videowallOutputs` (`{ "<outNum>": true }`), `nhd.videowall.<wall>.active` (`{type, name}`), `nhd.videowall.<wall>.lscreen.<scene>_<lscreen>` (`"in<n>"` or the alias) and `nhd.videowall.<wall>.window.<window>` (the window object, `null` when closed).

### Positions

Positions pass through exactly as the API defines them for each command. Nothing is converted.

- **Windows** (`wscene2 window open` and `adjust`: `msg.x`, `msg.y`, `msg.h`, `msg.v`) are **zero-indexed**: the top-left display is `x = 0`, `y = 0`; `h` and `v` are the window size in displays (Sec 10.2).
- **`scene set`** (`msg.x`, `msg.y`) is **1-based (confirmed on hardware)**, unlike windows (the API example is `scene set OfficeVW-Splitmode 1 2 source1`); `0` or a position past the wall answers `unknown command`. `scene set` saves to the scene only and does not apply until the scene is activated; it only works for decoders outside a logical screen (Sec 10.1).

### Test controls

The `NHD Video Wall (test)` group (purple, below the generated test groups) has one button per link in: activate scene, activate wscene, `vw change` to IN1 and IN2, `scene set 1 1` to IN1, re-query, and the window sequence on `win1` (open `0 0 2 2` IN1, change to IN2, adjust `0 0 1 1`, move top, close). It reads its targets from the four `NHD_VW_*` env vars.

### Hardware to confirm

- `wscene2 window adjust`: the API lists the size as `<H> <W>` and calls `W` the vertical size; the driver sends `<H> <V>` in that order.
- Confirmed on hardware (NHD-500-RX, 2026-12-17): `scene active` acks `scene active <w>-<s> success`; an unknown name answers `<name> does not exist`; `wscene2 active` failure is `failure: <reason>`; `wscene2 window ...` echoes the command plus `success` or `failure`; `vw change` acks `videowall <w>-<s>_<l> tx connect to <TX>`. See the style guide's quirks table.

## Q-SYS parity (reference only)

The Q-SYS NetworkHD plugin (1.2.1.0, `docs/reference/qsys-networkhd-1.2.1.0/`) is a reference list, not this driver's scope. Each of its features has a verdict in [Scope](#scope).

| Feature | API section | Verdict |
| --- | --- | --- |
| Combined TRX alias `IN<n>OUT<m>-<in-name>-<out-name>` (2.2.0, ADR 0007) | 3.7, 13.2 | In, built |
| Analog audio routing (`matrix audio2 set`) | 6.3, 7.2 | Out |
| Audio return, ARC (`matrix audio3 set`, ARC query) | 6.3, 13.3 | Out |
| TX and RX audio settings beyond RX analog volume and mute | 7.2, 9.1 | Out |
| IR and serial per endpoint (send, listen) | 6.5, 6.6, 8.2, 12.2 | In, built (not proven on hardware) |
| CEC per endpoint beyond on and standby (raw `cec`, listen) | 8.2, 12.1, 12.2 | In, built (not proven on hardware) |
| Reboot per endpoint and controller | 5.1 | In, built (not proven on hardware) |
| Multiview (single encoder, preset and custom layouts, PiP, queries) | 11, 13.5 | In (2.6.0) |
| Image preview | 14 | Non-goal |

## Sizing the Single Tab (`generate.py`)

Node-RED cannot hide or show canvas nodes dynamically at runtime from environment variables. The driver's runtime logic (discovery, command builders, polling, parser) already handles any matrix size. To size the manual test control groups on the single `NHD-CTL-PROv2 Control` tab to your exact rack without adding a second tab, run `generate.py` (or the `just` recipes):

```bash
# Generate a 2x5 (no USB) single-tab flow file
just nhd-generate 2 5 0 /tmp/nhd-2x5.json

# Generate and deploy directly to local Node-RED for a live controller (git stays clean)
just nhd-deploy 2 5 0 192.0.2.10 true

# Regenerate the committed 2x2x1 baseline driver
python3 drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 2 --usb 1 --out drivers/networkhd/nhd-ctl/nhd-ctl.json
```

When `--usb 0` is passed, the USB routing group is omitted completely. The `NHD Reboot Commands`, `NHD IR, Serial and CEC Commands`, `NHD Video Wall Commands (by name)` and `NHD Video Wall (test)` groups are fixed-size core groups: they are not sized by the matrix and survive regeneration (`CORE_GROUP_NAMES`); the generator only places the test group below the generated rows.

The setup wizard at `/setup-wizard/` does not size groups. It deploys the stored `nhd-ctl.json` unchanged and only sets the tab env vars `NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS` and `DEBUG_RAW`. Use `generate.py` when you want sized test groups.

## Hardware Verification

Verified v2.0.0 on live `NHD-500-TX`, `NHD-510-TX`, and `NHD-500-RX` hardware (`2x5` matrix): alias discovery, nested `routes.video` / `routes.audio` polling, multi-output All-Media routing, audio breakaway routing and clearing, `sinkpower on|off`, and analog audio `volume up` / `mute` / `unmute`.

Video wall support (2.1.0) is proven on the simulator only (`just driver-test nhd-ctl`, wall `OfficeVW`); the command acks follow the replies measured on an NHD-500 (2026-12-17); a full live run of every command is pending. The list replies (`scene get`, `wscene2 get`, `vw get`, including the empty ones and the leading space on the names line) were measured on one, and the simulator reproduces them. See "Hardware to confirm" under Video Walls.

## Multiple Units

To control a second NetworkHD controller in the same Site flow, import a copy with fresh node IDs and rename the `NHD` prefix (`NHD2_IP`, `NHD2_INPUTS`, `NHD2_OUTPUTS`, `global.nhd2`, and all `NHD ...` link names).

## Testing

```bash
python3 tools/validate_flow.py --driver drivers/networkhd/nhd-ctl/nhd-ctl.json
just driver-test nhd-ctl
```
