# Site Notes

- Site: lock-demo
- Rooms: Lock Demo Room (one touch panel, one NetworkHD system)
- Node ID prefix for the room tab: `ldm_` (existing lock keypad), `nhdui_` (paged P3 Matrix UI, `LOCK1_K0`, P4-P6 Video Wall controller/subflow), `nhdui2_` (`LOCK1_OPEN`, P3 `NHD_BACK`), `nhdui3_` (P6 `Route display` link out), `nhdui4_` (6-page Video Wall wizard buttons, `Clear display` link out, and P4/P5/P6 Back hold-to-lock), `vwgrp_` (split P4/P5/P6 group headers and comments). The NHD tab keeps the generator's `drv_nhd_` IDs.

## Devices

| Model | Prefix | Env var | Firmware | API doc |
| --- | --- | --- | --- | --- |
| NHD-CTL-PROv2 (Driver `nhd-ctl` 2.5.0, generated 2 inputs, 5 outputs, no USB) | NHD | `NHD_IP` = `192.0.2.10` (NHD tab) | not recorded | `api/NetworkHD_API_v6.7.pdf` |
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
| Lock demo | panels/lock-demo.json | "1" | 6 pages, 75 buttons: P1 Home, P2 Lock (large 0–9 keypad), P3 Displays (paged matrix), P4 Walls, P5 Scenes, P6 Wall Routing. Built by `tools/nhd_panel_layout.py`. Source: `panels/lock-demo.panel.json`. |

Pages and paths:

- **P1 Home (2 buttons):** a title banner (`P1_TITLE`, decorative) and a large `Routing` button (`LOCK1_OPEN`, local `pageFlip` to P2). When locked, opens P2 PIN keypad; when unlocked, `lock-screen` v2.3.0 jumps straight to P3.
- **P2 Lock (13 buttons):** full safe-frame 10-inch keypad (`[92, 24, 1244, 732]`): `LOCK1_PIN` display banner (display-only, `ui feedback` only), `LOCK1_K1`..`LOCK1_K9` and `LOCK1_K0` (372×130 px, 68 pt digits), `LOCK1_BACK` (flips to P1), and `LOCK1_DEL` (tap deletes one digit, hold 600 ms clears all). Styled with WyreStorm Support Hub `--ws-*` tokens and Synergy Designer SVG icons.
- **P3 Displays (18 buttons):** inside the background-safe frame. Shared top bar: `NHD_BACK` (tap returns to P1 without locking; hold 600 ms sends `LOCK1_RELOCK` to lock and return to P1), active `Displays` mode tab (`P3_MODE_DISP`, decorative), `Video Wall` mode tab (`P3_MODE_VW`, local flip to P4), and `Multiview` mode tab (`P3_MODE_MV`, decorative placeholder). Left column Inputs (`NHD_IN_UP`, `NHD_IN1`..`NHD_IN4`, `NHD_IN_DN`), right 2×3 grid Outputs (`NHD_OUT_PREV`, `NHD_OUT1`..`NHD_OUT6`, `NHD_OUT_NEXT`). Driven by `nhd-matrix-ui` v1.3.0. Automatically excludes decoders covered by an active Logical Screen (`global.nhd.videowallOutputs`). Tap output to route, hold 800 ms to clear (`matrix set null`).
- **P4 Walls (12 buttons):** step 1 of the `nhd-videowall-ui` v2.0.2 wizard. Top bar: `NHD_VW_BACK_W` (tap returns to P3, hold 600 ms sends `LOCK1_RELOCK`), `P4_MODE_DISP` (local flip to P3), `P4_MODE_VW` (active, decorative), `P4_MODE_MV` (decorative). Paged 2×3 wall grid: `NHD_VW_W_PREV`, `NHD_VW_W1`..`NHD_VW_W6`, `NHD_VW_W_NEXT`.
- **P5 Scenes (12 buttons):** step 2 of the `nhd-videowall-ui` v2.0.2 wizard. Top bar: `NHD_VW_BACK_SC` (tap returns to P4, hold 600 ms sends `LOCK1_RELOCK`), `P5_MODE_DISP` (local flip to P3), `P5_MODE_VW` (local flip to P4), `P5_MODE_MV` (decorative). Paged 2×3 scene grid: `NHD_VW_SC_PREV`, `NHD_VW_SC1`..`NHD_VW_SC6`, `NHD_VW_SC_NEXT`.
- **P6 Wall Routing (18 buttons):** step 3 of the `nhd-videowall-ui` v2.0.2 wizard. Top bar: `NHD_VW_BACK_TG` (tap returns to P5, hold 600 ms sends `LOCK1_RELOCK`), `P6_MODE_DISP` (local flip to P3), `P6_MODE_VW` (local flip to P4), `P6_MODE_MV` (decorative). Left column Inputs (`NHD_VW_IN_UP`, `NHD_VW_IN1`..`NHD_VW_IN4`, `NHD_VW_IN_DN`), right 2×3 grid Targets (`NHD_VW_TG_PREV`, `NHD_VW_TG1`..`NHD_VW_TG6`, `NHD_VW_TG_NEXT`), showing active scene Logical Screens (`vw change`) alongside uncovered individual wall displays (`matrix set`, tap to route, hold to clear).
- Every button carries a unique non-empty Component ID. Both P3 and P4–P6 use instant optimistic feedback (`8000 ms` timeout), and `NHD Poll Now` debounces polls to 2 s.
- Nothing on P1 or P2 flips to P3–P6. Only the Lock screen component sends `P3`.

Confirm 600 ms Delete, 20 s idle clear, countdown and page feedback on hardware. Back and Lock also flip locally to P1. Verify that their Push events still reach the component and restore the prompt.

## Commands

| Device | Command | API source (document + section) | Notes |
| --- | --- | --- | --- |
| NHD | `matrix set <in alias> <out alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on tap of an output slot on P3 Displays or an uncovered wall display on P6 Wall Routing. |
| NHD | `matrix set null <out alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on 800 ms hold-press of an output slot on P3 Displays or an uncovered wall display on P6 Wall Routing. |
| NHD | `scene active <wall>-<scene>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on tap of a scene slot on P5 Scenes (skipped if already active). |
| NHD | `vw change <wall>-<scene>_<lscreen> <in alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on tap of a logical screen slot on P6 Wall Routing (routes currently selected input). |
| NHD | `config get name` | Sec 13.2 | documented. Discovery on connect, 0.5 s after deploy and every 5 min. |
| NHD | `config get devicejsonstring` | `api/NetworkHD_API_v6.7.pdf` Sec 13.1, Appendix A | documented (format unconfirmed on hardware). Discovery of Console display groups into `global.nhd.groups` (sequence order, excluding TX and `ungrouped`). |
| NHD | `matrix video get <out aliases>`, `matrix audio get <out aliases>` | Sec 13.3 | documented. Polling, debounced to 2 s. |
| NHD | `config get devicelist` | Sec 13.1 | documented. Polling. |
| NHD | `config set reboot` | `api/NetworkHD_API_v6.7.pdf` Sec 5.1 | documented (unconfirmed on hardware). Exposed via `NHD Reboot` link in (`msg.endpoint = "controller"`). Sets `global.nhd.rebooting.controller = true` until Watchdog `Back online`. |
| NHD | `config set device reboot <TX\|RX...>` | `api/NetworkHD_API_v6.7.pdf` Sec 5.1 | documented (unconfirmed on hardware). Exposed via `NHD Reboot` link in (`msg.endpoint` = `"in<n>"`, `"out<n>"`, `"group:<name>"`, or array). Sets `global.nhd.rebooting.<ep> = true` until seen online again in `devicelist`. |
| NHD | `scene get`, `wscene2 get`, `vw get` | Sec 13.4 | documented. Discovery and polling for P4–P6 Video Wall wizard. |

The NHD tab also carries the driver's generated test buttons (route, clear, CEC, sink power, volume, video walls). Nothing in the demo presses them. Their commands are in `drivers/networkhd/nhd-ctl/README.md`, "Commands Sent".

## Secrets

`LOCK1_PIN=1234` is stored as a tab variable on `Lock Demo Room`, so it travels with every export. The owner approved this: a PIN is an access code, not a device secret. Change it in the tab properties. The committed flow keeps `NHD_IP` on the `192.0.2.10` documentation placeholder; set the real NetworkHD controller address under `tabEnv.NHD_IP` in the gitignored `sites/lock-demo/env.json` (copy `env.example.json`). `runtime/nr synctl deploy lock-demo` injects `tabEnv` in memory and never alters the committed flow (ADR 0020). `nodeRed.host` selects the SYN-CTL and does not override `NHD_IP`.

## Open items

- Confirm on the real NetworkHD that the aliases above exist. An endpoint with no discovered alias sends nothing and shows on **NHD problems**, and its buttons stay at status 1.
- Confirm the Expect timeout. `Feedback: Routing` uses the default 8000 ms. A real `matrix set` is followed by a poll, so a button should reach status 2 well inside that.
- OUT5 has no position suffix, so its buttons read `Media → OUT5` and `BYOD → OUT5`. Rename the alias and the labels together if the owner wants a name.
- `matrix set` routes video and audio together (stream `all`). The demo has no audio breakaway.
- Pushing the `.wtp` to the panel and importing the flow onto the SYN-CTL are the owner's steps.

## Confirmed on hardware (2026-12-17)

Lock screen 2.0.0 on the SYN-CTL-FL10 and a SYN-TP10-B: wrong PIN, unlock with 1234 to Routing, Back clears a partial entry (the page-flip button's Push reaches the flow), and the 600 ms Delete hold feels right.
