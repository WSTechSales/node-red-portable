# NHD-CTL-PROv2 Control Driver

Back to [Control drivers](../../README.md) and [README](../../../README.md). See also [Setup wizard](../../../palette/node-red-setup-wizard/README.md).

- **Category:** `networkhd`
- **Flow:** `nhd-ctl.json` (`Driver version: 2.2.0`, node-ID prefix `drv_nhd_`)
- **Transport:** TCP `:23` (raw Telnet, no login)
- **API document:** `api/NetworkHD_API_v6.7.pdf`
- **Simulator profile:** `nhd-ctl`
- **Embedded components:** `Watchdog` (`components/watchdog.json`)

## Environment Variables

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `NHD_IP` | `str` | `NHD-IP-NOT-SET` | NHD-CTL-PROv2 IP address |
| `NHD_INPUTS` | `num` | `2` | Expected number of `IN<n>...` TX/TRX endpoints |
| `NHD_OUTPUTS` | `num` | `2` | Expected number of `OUT<n>...` RX/TRX endpoints |
| `DEBUG_RAW` | `bool` | `false` | Enable raw controller reply logging on `NHD raw replies` |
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
  - `NHD: Route input → output` (`msg.input`, `msg.output` number or array, optional `msg.stream` = `"all"` | `"video"` | `"audio"`)
  - `NHD: Clear output` (`msg.output` number or array, optional `msg.stream` = `"all"` | `"video"` | `"audio"`)
  - `NHD: USB n → input` (`msg.usb`, `msg.input`)
  - `NHD: Clear USB n` (`msg.usb`)
  - `NHD: Display on output` / `NHD: Display standby output` (`msg.output` number or array)
  - `NHD: Sink power output` (`msg.output` number or array, `msg.power` = `"on"` | `"off"`)
  - `NHD: Analog volume output` (`msg.output`, `msg.action` = `"up"` | `"down"` | `"mute"` | `"unmute"`)
  - `NHD: Video source switch input` (`msg.input`, `msg.source` = `"hdmi"` | `"usb-c"`)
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
- **Link in `NHD Discover`:** triggers a 3 s-collapsed discovery (`config get name`, `scene get`, `wscene2 get`).
- **Link out `-> NHD State Changed`:** emits `{ topic, payload }` on `nhd.online`, `nhd.endpointsOnline`, `nhd.routes.video.out<n>`, `nhd.routes.audio.out<n>`, `nhd.routes.usb.usb<n>`, `nhd.displayPower.out<n>`, `nhd.sinkPower.out<n>`, `nhd.audioMute.out<n>`, `nhd.inputPort.in<n>`, `nhd.videowall.<wall>.active`, `nhd.videowall.<wall>.lscreen.<scene>_<lscreen>`, `nhd.videowall.<wall>.window.<window>`.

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
| `config get devicelist`, `config get name` | Sec 13.1, 13.2 |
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

## Video Walls

Walls, scenes, logical screens and windows are addressed by **name** (set in NetworkHD Console); sources are **endpoint numbers**, resolved to the discovered alias like every other numbered command.

- **Names:** `msg.wall`, `msg.scene`, plus `msg.lscreen` or `msg.window`. The flow reads `<wall>-<scene>` on the first `-` and `<scene>_<lscreen>` on the last `_`, so **wall names must not contain `-`**.
- **Sources:** `msg.input` is the `n` of `IN<n>`.
- **Unknown names:** a wall or scene missing from the lists the controller reported (`scene get`, `wscene2 get`), a blank logical screen or window name, or an input with no alias goes to `global.nhd.problems` (shown on `NHD problems`) and nothing is sent.
- **Several walls:** one controller can host several walls. Each keeps its own entry in `global.nhd.videowalls`, its own `active`, logical screens and windows, and its own state-changed topics; the driver test runs two walls (`OfficeVW`, `LobbyVW`) side by side.
- **Failures:** a `failure` ack, `failure: <reason>`, or `<name> does not exist` goes to `global.nhd.problems` with the reason.

### State

```
global.nhd.videowalls = {
  "<wall>": {
    scenes:   [..],                                      // scene get
    wscenes:  [..],                                      // wscene2 get
    active:   { type: "scene"|"wscene", name },          // from success acks only
    lscreens: { "<scene>_<lscreen>": "in<n>" | alias },  // vw get + vw change ack
    windows:  { "<window>": { input, x, y, h, v, layer? } }  // wscene2 window acks
  }
}
```

- **`active`** comes only from success acks, because the controller has no active-scene query. It is empty until the flow itself activates a scene, and it does not notice a scene recalled from elsewhere.
- **`lscreens`** is refreshed by `vw get` in every poll. After `scene active` succeeds the flow re-queries through `NHD Poll Now`, because activation resets the logical screens to the scene's defaults.
- **`global.nhd.videowallOutputs`** and **`global.nhd.videowalls.<wall>.outputs`** map output numbers (`"1": true`, ...) discovered from `Row n:` lines in `vw get` (resolved through `global.nhd.ids`, including combined TRX `<alias> rx` keys) and emit `nhd.videowallOutputs` on `-> NHD State Changed`. Matrix UI components use `videowallOutputs` to hide video wall decoders from standard output routing, and Video Wall UI uses per-wall `outputs` for Split-mode per-display routing.
- **`windows`** is only meaningful while `active.type` is `"wscene"`. Activating a wscene clears the wall's windows without per-window messages. Windows opened elsewhere are not visible: there is no window query.
- **TX aliases** in replies are stored as `in<n>` through `global.nhd.ids`; an alias the discovery does not know is stored as sent.
- **State-changed topics** (through `Only real changes`): `nhd.videowall.<wall>.active` (`{type, name}`), `nhd.videowall.<wall>.lscreen.<scene>_<lscreen>` (`"in<n>"` or the alias) and `nhd.videowall.<wall>.window.<window>` (the window object, `null` when closed).

### Positions

Positions pass through exactly as the API defines them for each command. Nothing is converted.

- **Windows** (`wscene2 window open` and `adjust`: `msg.x`, `msg.y`, `msg.h`, `msg.v`) are **zero-indexed**: the top-left display is `x = 0`, `y = 0`; `h` and `v` are the window size in displays (Sec 10.2).
- **`scene set`** (`msg.x`, `msg.y`) is **1-based (confirmed on hardware)**, unlike windows (the API example is `scene set OfficeVW-Splitmode 1 2 source1`); `0` or a position past the wall answers `unknown command`. `scene set` saves to the scene only and does not apply until the scene is activated; it only works for decoders outside a logical screen (Sec 10.1).

### Test controls

The `NHD Video Wall (test)` group (purple, below the generated test groups) has one button per link in: activate scene, activate wscene, `vw change` to IN1 and IN2, `scene set 1 1` to IN1, re-query, and the window sequence on `win1` (open `0 0 2 2` IN1, change to IN2, adjust `0 0 1 1`, move top, close). It reads its targets from the four `NHD_VW_*` env vars.

### Hardware to confirm

- `wscene2 window adjust`: the API lists the size as `<H> <W>` and calls `W` the vertical size; the driver sends `<H> <V>` in that order.
- Confirmed on hardware (NHD-500-RX, 2026-12-17): `scene active` acks `scene active <w>-<s> success`; an unknown name answers `<name> does not exist`; `wscene2 active` failure is `failure: <reason>`; `wscene2 window ...` echoes the command plus `success` or `failure`; `vw change` acks `videowall <w>-<s>_<l> tx connect to <TX>`. See the style guide's quirks table.

## Q-SYS parity

What the Q-SYS NetworkHD plugin (1.2.1.0, `docs/reference/qsys-networkhd-1.2.1.0/`) covers that this driver does not yet, with the feature built in 2.2.0 marked done. The rest is not built.

| Feature | API section | Status |
| --- | --- | --- |
| Combined TRX alias `IN<n>OUT<m>-<in-name>-<out-name>`: discovery registers one TRX or TRXF endpoint as both `IN<n>` and `OUT<m>` (2.2.0, decided in ADR 0007) | 3.7, 13.2 | done |
| Analog audio routing (`matrix audio2 set`) | 6.3, 7.2 | planned |
| Audio return, ARC (`matrix audio3 set`, ARC query) | 6.3, 13.3 | planned |
| TX and RX audio settings: mute, volume, audio source (`config set device audiosource`) beyond the RX analog volume and mute already sent | 7.2, 9.1 | planned |
| IR and serial per endpoint (send, serial settings) | 6.5, 6.6, 8.2 | planned |
| CEC proxy commands per endpoint beyond display on and standby | 8.1 | planned |
| Reboot per endpoint and controller | 5.1 | planned |
| Multiview (single encoder, preset and custom layouts, PiP, queries) | 11, 13.5 | planned |
| Image preview | 14 | planned |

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

When `--usb 0` is passed, the USB routing group is omitted completely. The `NHD Video Wall Commands (by name)` and `NHD Video Wall (test)` groups are fixed-size core groups: they are not sized by the matrix and survive regeneration (`CORE_GROUP_NAMES`); the generator only places the test group below the generated rows.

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
