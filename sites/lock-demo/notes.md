# Site Notes

- Site: lock-demo
- Rooms: Lock Demo Room (one touch panel, one NetworkHD system)
- Node ID prefix for the room tab: `ldm_`. The NHD tab keeps the generator's `drv_nhd_` IDs.

## Devices

| Model | Prefix | Env var | Firmware | API doc |
| --- | --- | --- | --- | --- |
| NHD-CTL-PROv2 (Driver `nhd-ctl` 2.2.0, generated 2 inputs, 5 outputs, no USB) | NHD | `NHD_IP` = `192.0.2.10` (NHD tab) | not recorded | `api/NetworkHD_API_v6.7.pdf` |
| SYN-TP10-B touch panel | none | none | not recorded | none |

The NHD tab also sets `NHD_INPUTS=2`, `NHD_OUTPUTS=5`, `NHD_VW_WALL=TestVW`, `NHD_VW_SCENE=Combined`, `NHD_VW_LSCREEN=Full` and `NHD_VW_WSCENE=Windows`. The four `NHD_VW_*` variables only feed the driver's video wall test buttons. The room tab sets `LOCK1_PIN=1234` (see Secrets below).

Endpoint numbers and the aliases the NHD must carry (set in NetworkHD Console):

| Number | Alias | Role |
| --- | --- | --- |
| IN1 | `IN1-Media` | Media source |
| IN2 | `IN2-BYOD` | BYOD source |
| OUT1 | `OUT1-TL` | Top left display |
| OUT2 | `OUT2-TR` | Top right display |
| OUT3 | `OUT3-BL` | Bottom left display |
| OUT4 | `OUT4-BR` | Bottom right display |
| OUT5 | `OUT5` | Fifth output |

## Panels

| Panel name | Manifest file | tpId | Notes |
| --- | --- | --- | --- |
| Lock demo | panels/lock-demo.json | "1" | P1 Home, P2 Lock, P3 Routing. Source: `panels/lock-demo.panel.json`. |

Pages and paths:

- **P1 Home:** a title and Routing (PIN required). Routing is a local `pageFlip` to P2 with a blank path.
- **P2 Lock:** `LOCK1_PIN` (display), `LOCK1_K1`..`LOCK1_K9`, `LOCK1_DEL` (tap or hold) and `LOCK1_BACK`. Digit four submits. Status 2 shows errors and the 30 s lockout after three strikes. Back and lockout return to P1.
- **P3 Routing:** `P3B1`..`P3B5` are IN1 to OUT1..OUT5 (Media), `P3B6`..`P3B10` are IN2 to OUT1..OUT5 (BYOD). Status 1 = not routed, 2 = routed. `LOCK1_RELOCK` returns to P1 through `LOCK1_PIN` feedback. New command IDs use `lux_`.
- Nothing on P1 or P2 flips to P3. Only the Lock screen component sends `P3`.

Confirm 600 ms Delete, 20 s idle clear, countdown and page feedback on hardware. Back and Lock also flip locally to P1. Verify that their Push events still reach the component and restore the prompt.

## Commands

| Device | Command | API source (document + section) | Notes |
| --- | --- | --- | --- |
| NHD | `matrix set <in alias> <out alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. One per route button press, for example `matrix set IN2-BYOD OUT5`. The NHD tab turns `msg.input` and `msg.output` into the discovered aliases. |
| NHD | `config get name` | Sec 13.2 | documented. Discovery on connect, 0.5 s after deploy and every 5 min. |
| NHD | `matrix video get <out aliases>`, `matrix audio get <out aliases>` | Sec 13.3 | documented. Polling, collapsed to once per 3 s. |
| NHD | `config get devicelist` | Sec 13.1 | documented. Polling. |
| NHD | `scene get`, `wscene2 get`, `vw get` | Sec 13.4 | documented. Discovery and polling for the driver's video wall support. The demo does not use video walls. |

The NHD tab also carries the driver's generated test buttons (route, clear, CEC, sink power, volume, video walls). Nothing in the demo presses them. Their commands are in `drivers/networkhd/nhd-ctl/README.md`, "Commands Sent".

## Secrets

`LOCK1_PIN=1234` is stored as a tab variable on `Lock Demo Room`, so it travels with every export. The owner approved this: a PIN is an access code, not a device secret. Change it in the tab properties. Before deploying, replace the example `NHD_IP` on the NHD tab with the NetworkHD controller address in your local flow. Keep the real address out of Git. The `nodeRed.host` setting in `env.json` selects the SYN-CTL and does not override `NHD_IP`.

## Open items

- Confirm on the real NetworkHD that the aliases above exist. An endpoint with no discovered alias sends nothing and shows on **NHD problems**, and its buttons stay at status 1.
- Confirm the Expect timeout. `Feedback: Routing` uses the default 8000 ms. A real `matrix set` is followed by a poll, so a button should reach status 2 well inside that.
- OUT5 has no position suffix, so its buttons read `Media → OUT5` and `BYOD → OUT5`. Rename the alias and the labels together if the owner wants a name.
- `matrix set` routes video and audio together (stream `all`). The demo has no audio breakaway.
- Pushing the `.wtp` to the panel and importing the flow onto the SYN-CTL are the owner's steps.

## Confirmed on hardware (2026-12-17)

Lock screen 2.0.0 on the SYN-CTL-FL10 and a SYN-TP10-B: wrong PIN, unlock with 1234 to Routing, Back clears a partial entry (the page-flip button's Push reaches the flow), and the 600 ms Delete hold feels right.
