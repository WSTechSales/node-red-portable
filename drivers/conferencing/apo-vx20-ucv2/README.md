# APO-VX20-UCv2 Control Driver

Back to [Control drivers](../../README.md) and [README](../../../README.md).

- **Category:** `conferencing`
- **Flow:** `apo-vx20-ucv2.json` (`Driver version: 1.0.0`, node-ID prefix `drv_apo_`)
- **Transport:** TCP `:23` (raw Telnet, no login)
- **API document:** `api/APO-VX20-UC_v2_API_1.1.pdf`
- **Simulator profile:** `apo-vx20`
- **Embedded components:** `Watchdog` (`components/watchdog.json`)

## Environment Variables

| Variable | Type | Default | Description |
| --- | --- | --- | --- |
| `APO_IP` | `str` | `APO-IP-NOT-SET` | APO-VX20-UCv2 IP address |
| `DEBUG_RAW` | `bool` | `false` | Enable raw bar reply logging on `APO raw replies` |

## Link Contract

- **Link in `APO Telnet`:** `msg.payload` = APO command string without CR/LF (paced at `1 msg/s`).
- **Link in `APO Poll Now`:** runs all 10 status GETs paced at `1 msg / 2.5 s`.
- **Action link ins:** `Camera: Manual Framing (APO)`, `Camera: Auto Framing (APO)`, `Camera: Speaker Tracking (APO)`, `Camera: Presenter Tracking (APO)`, `Camera: Gallery (APO)`, `Camera: Preset 1 (APO)`, `Volume: Up (APO)`, `Volume: Down (APO)`.
- **Link out `-> APO State Changed`:** emits `{ topic, payload }` on `apo.online`, `apo.power`, `apo.cameraMode`, `apo.preset`, `apo.volume`, `apo.audioOutput`, `apo.micSource`, `apo.inputSignal.<in>`, `apo.outputConnected.<out>`, `apo.byodEnabled`, `apo.osd.<elem>`, `apo.autoStandby`, `apo.output.<out>`.

## Hardware Quirks

See `docs/style-guide.md` Known device quirks (`GET STANDBY` returns `OFF` when awake; `SET SW GUIDE OUT1` / `SET SW IN1 OUT1` / `GET SW OUT1` are hardware-verified undocumented commands; commands must not exceed `1 msg/s`).

## Multiple Units

To control a second APO-VX20-UCv2 in the same Site flow, import a copy with fresh node IDs and rename the `APO` prefix (`APO2_IP`, `global.apo2`, and all `APO ...` link names).

## Testing

```bash
python3 tools/validate_flow.py --driver drivers/conferencing/apo-vx20-ucv2/apo-vx20-ucv2.json
just driver-test apo-vx20-ucv2
```
