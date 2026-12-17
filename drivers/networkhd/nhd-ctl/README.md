# NHD-CTL-PROv2 Control Driver

- **Category:** `networkhd`
- **Flow:** `nhd-ctl.json` (`Driver version: 2.0.0`, node-ID prefix `drv_nhd_`)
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

## Endpoint Alias Convention

Set aliases in NetworkHD Console as `IN<n>...` (TX/TRX), `OUT<n>...` (RX/TRX), and `USB<n>...` (TX/RX/TRX), e.g. `IN1-PRESENT`, `OUT1-MAIN`, `USB1-Camera`. Discovery (`config get name`) runs on connect, 0.5 s after deploy, and every 5 min, storing aliases in `global.nhd.endpoints`.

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
- **Link in `NHD Poll Now`:** triggers a 3 s-collapsed poll (`matrix video get`, `matrix audio get`, `matrix usb get`, `config get devicelist`).
- **Link in `NHD Discover`:** triggers a 3 s-collapsed `config get name` discovery.
- **Link out `-> NHD State Changed`:** emits `{ topic, payload }` on `nhd.online`, `nhd.endpointsOnline`, `nhd.routes.video.out<n>`, `nhd.routes.audio.out<n>`, `nhd.routes.usb.usb<n>`, `nhd.displayPower.out<n>`, `nhd.sinkPower.out<n>`, `nhd.audioMute.out<n>`, `nhd.inputPort.in<n>`.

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

## Sizing the Single Tab (`generate.py`)

Node-RED cannot hide or show canvas nodes dynamically at runtime from environment variables. The driver's runtime logic (discovery, command builders, polling, parser) already handles any matrix size. To size the manual test control groups on the single `NHD-CTL-PROv2 Control` tab to your exact rack without adding a second tab, run `generate.py` (or the `just` recipes):

```bash
# Generate a 2x5 (no USB) single-tab flow file
just nhd-generate 2 5 0 /tmp/nhd-2x5.json

# Generate and deploy directly to local Node-RED for a live controller (git stays clean)
just nhd-deploy 2 5 0 192.168.20.100 true

# Regenerate the committed 2x2x1 baseline driver
python3 drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 2 --usb 1 --out drivers/networkhd/nhd-ctl/nhd-ctl.json
```

When `--usb 0` is passed, the USB routing group is omitted completely.

The setup wizard at `/setup-wizard/` does not size groups. It deploys the stored `nhd-ctl.json` unchanged and only sets the tab env vars `NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS` and `DEBUG_RAW`. Use `generate.py` when you want sized test groups.

## Hardware Verification

Verified v2.0.0 on live `NHD-500-TX`, `NHD-510-TX`, and `NHD-500-RX` hardware (`2x5` matrix): alias discovery, nested `routes.video` / `routes.audio` polling, multi-output All-Media routing, audio breakaway routing and clearing, `sinkpower on|off`, and analog audio `volume up` / `mute` / `unmute`.

## Multiple Units

To control a second NetworkHD controller in the same Site flow, import a copy with fresh node IDs and rename the `NHD` prefix (`NHD2_IP`, `NHD2_INPUTS`, `NHD2_OUTPUTS`, `global.nhd2`, and all `NHD ...` link names).

## Testing

```bash
python3 tools/validate_flow.py --driver drivers/networkhd/nhd-ctl/nhd-ctl.json
just driver-test nhd-ctl
```
