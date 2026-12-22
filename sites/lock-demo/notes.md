# Site Notes

- Site: lock-demo
- Rooms: Lock Demo Room (one touch panel, one NetworkHD system)
- Node ID prefix for the room tab: `ldm_` (existing lock keypad), `nhdui_` (LOCK1_K0, P4-P6 Video Wall controller/subflow), `nhdui2_` (`LOCK1_OPEN`, P3 `NHD_BACK`), `nhdui3_` (P6 `Route display` link out), `nhdui4_` (P4-P6 wall/scene/target buttons, `Clear display` link out, and P4/P5/P6 Back hold-to-lock), `vwgrp_` (split P4/P5/P6 group headers and comments), `nhdz_` (P3/P9 `nhd-zones-ui` 1.0.0 controller, zones/displays/shared-sources/power nodes, P6 `NHD_VW_SRC*` and `NHD_VW_SCENES`), `nhdsh_` (P1 `nhd-home-ui` 1.0.0, P7 `nhd-service-ui` 1.0.0 + Back hold-to-relock, P8 `LOCK2` keypad). The NHD tab keeps the generator's `drv_nhd_` IDs.

## Devices

| Model | Prefix | Env var | Firmware | API doc |
| --- | --- | --- | --- | --- |
| NHD-CTL-PROv2 (Driver `nhd-ctl` 2.5.1, generated 2 inputs, 5 outputs, no USB) | NHD | `NHD_IP` = `192.0.2.10` (NHD tab) | not recorded | `api/NetworkHD_API_v6.7.pdf` |
| SYN-TP10-B touch panel | none | none | not recorded | none |

The NHD tab also sets `NHD_INPUTS=2`, `NHD_OUTPUTS=5`, `NHD_VW_WALL=TestVW`, `NHD_VW_SCENE=Combined`, `NHD_VW_LSCREEN=Full` and `NHD_VW_WSCENE=Windows`. The four `NHD_VW_*` variables only feed the driver's video wall test buttons. The room tab sets `LOCK1_PIN=1234` and `LOCK2_PIN=5678` (see Secrets below).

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
| Lock demo | panels/lock-demo.json | "1" | 9 pages, 119 unique button paths (127 placements, every page <= 18 buttons): P1 Home, P2 Lock (LOCK1), P3 Zones, P9 Zone displays, P4 Video Walls, P5 Scenes, P6 Wall Routing, P7 Service, P8 Service Lock (LOCK2). Built by `tools/nhd_panel_layout.py`. Source: `panels/lock-demo.panel.json`. |

Pages and paths:

- **P1 Home (5 buttons):** title banner (`P1_TITLE`, decorative), NHD status banner (`NHD_HOME_STATUS`, `push_release`, driven by `nhd-home-ui` v1.0.0: online/offline + ticking uptime; hold 2 s to open P8, works offline), **Control** (`LOCK1_OPEN`, local `pageFlip` to P2; when locked opens P2 PIN keypad, when unlocked jumps straight to P3), and **Displays On** / **Displays Off** (`NHD_HOME_DISP_ON`, `NHD_HOME_DISP_OFF`, send CEC on/standby to every decoder and report `All acked` or `No ack: OUT<n>, ...` after 15 s using `global.nhd.displayPowerAt` from `nhd-ctl` 2.5.1).
- **P2 Lock (13 buttons):** full safe-frame 10-inch keypad (`[92, 24, 1244, 732]`): `LOCK1_PIN` display banner (display-only, `ui feedback` only), `LOCK1_K1`..`LOCK1_K9` and `LOCK1_K0` (372×130 px, 68 pt digits), `LOCK1_BACK` (flips to P1), and `LOCK1_DEL` (tap deletes one digit, hold 600 ms clears all). Styled with WyreStorm Support Hub `--ws-*` tokens and Synergy Designer SVG icons.
- **P3 Zones (18 buttons):** target-first zone routing driven by `nhd-zones-ui` v1.0.0 (ADR 0025). Shared top bar: `NHD_BACK` (tap returns to P1 without locking; hold 600 ms sends `LOCK1_RELOCK`), active `Zones` tab (`P3_MODE_DISP`, decorative), `Video Wall` tab (`P3_MODE_VW`, local flip to P4), `Multiview` placeholder (`P3_MODE_MV`). Left column Zones (`NHD_Z_Z_PREV`, `NHD_Z_Z1`..`NHD_Z_Z4` `push_release`, `NHD_Z_Z_NEXT`), right 2×3 Sources grid (`NHD_Z_SRC_PREV`, `NHD_Z_SRC1`..`NHD_Z_SRC6` `push_release`, `NHD_Z_SRC_NEXT`). Tap a zone to select, hold 800 ms to open P9; tap a source to route, hold 800 ms on a lit source to clear matching displays.
- **P9 Zone displays (18 buttons; drill-down from P3, shares `NHD_Z_SRC*` with P3):** no mode tabs so the page fits Synergy's 18-button cap. Top bar `NHD_Z_BACK` (local flip to P3; resets internal target to Whole zone), `NHD_Z_ZONE_ON`, `NHD_Z_ZONE_OFF`. Left column Displays (`DISP_SLOTS=3`: `NHD_Z_D_PREV`, `NHD_Z_D1`..`NHD_Z_D3`, `NHD_Z_D_NEXT`: Whole zone then zone displays), right compact 2×3 Sources grid (`NHD_Z_SRC*`) above `NHD_Z_DISP_ON` and `NHD_Z_DISP_OFF`.
- **P4 Video Walls (12 buttons):** driven by `nhd-videowall-ui` v3.0.0 (ADR 0025). Top bar: `NHD_VW_BACK_W` (tap returns to P3, hold 600 ms sends `LOCK1_RELOCK`), `P4_MODE_DISP` (`Zones`, local flip to P3), `P4_MODE_VW` (active, decorative), `P4_MODE_MV` (decorative). Paged 2×3 wall grid: `NHD_VW_W_PREV`, `NHD_VW_W1`..`NHD_VW_W6` (shows active scene; tap opens P6), `NHD_VW_W_NEXT`.
- **P5 Scenes (12 buttons):** top bar `NHD_VW_BACK_SC` (tap returns to P6, hold 600 ms sends `LOCK1_RELOCK`), `P5_MODE_DISP` (local flip to P3), `P5_MODE_VW` (local flip to P4), `P5_MODE_MV` (decorative). Paged 2×3 scene grid: `NHD_VW_SC_PREV`, `NHD_VW_SC1`..`NHD_VW_SC6` (`push_release`: tap opens P6 without recalling, hold 800 ms recalls in place), `NHD_VW_SC_NEXT`.
- **P6 Wall Routing (18 buttons):** top bar `NHD_VW_BACK_TG` (tap returns to P4, hold 600 ms sends `LOCK1_RELOCK`), `P6_MODE_DISP` (local flip to P3), `P6_MODE_VW` (local flip to P4), `NHD_VW_SCENES` (local flip to P5; clears holds). Left column Targets (`NHD_VW_TG_PREV`, `NHD_VW_TG1`..`NHD_VW_TG4` push-only, `NHD_VW_TG_NEXT`), right 2×3 Sources grid (`NHD_VW_SRC_PREV`, `NHD_VW_SRC1`..`NHD_VW_SRC6` `push_release`, `NHD_VW_SRC_NEXT`). Shows Logical Screens then uncovered wall displays; holding a lit source clears a display target and ignores Logical Screens.
- **P7 Service (18 buttons):** driven by `nhd-service-ui` v1.0.0 (ADR 0025), reachable only by unlocking `LOCK2` on P8, with a fail-closed flow-level gate (`flow.lock2Unlocked`, set `true` by `LOCK2` Output 3 `unlocked`/`opened` and `false` by `relock`/`lockout`/`back` and on every deploy by the `Start locked on deploy` inject, because `lock-screen` re-initializes locked while flow context survives a redeploy) checked twice: on every `NHD_SVC_TGT*` Push before it reaches `nhd-service-ui` (so a hold cannot start while locked), and again between `nhd-service-ui` Output 0 and `NHD Reboot` (so a relock during a hold cancels it). Release always reaches the component so it can cancel a hold. Top bar `NHD_SVC_BACK` (`push_release`: Push cancels active holds; tap returns to P1 without locking; hold 600 ms sends `LOCK2_RELOCK` to return to P8), decorative `P7_TITLE` (`Service` / `Hold 3 s to reboot`), `P7_HOME` (local flip to P1). Left column Categories (`NHD_SVC_CAT_PREV`, `NHD_SVC_CAT1`..`NHD_SVC_CAT5`, `NHD_SVC_CAT_NEXT`: Controller, All endpoints, Encoders, Decoders, Zones), right 2×3 Targets grid (`NHD_SVC_TGT_PREV`, `NHD_SVC_TGT1`..`NHD_SVC_TGT6` `push_release`, `NHD_SVC_TGT_NEXT`). Every reboot requires a 3 s hold (`HOLD_MS=3000`); releasing early sends nothing. Active targets show `Rebooting m:ss` from `global.nhd.rebooting` until cleared (`Controller` keeps showing `Rebooting m:ss` while offline).
- **P8 Service Lock (13 buttons):** called-mode `lock-screen` v2.3.0 instance `LOCK2` with its own PIN env var `LOCK2_PIN` (`5678`). Identical geometry to P2 (`LOCK2_PIN`, `LOCK2_K1`..`LOCK2_K9`, `LOCK2_K0`, `LOCK2_BACK` local flip to P1, `LOCK2_DEL` `push_release`).
- Every button carries a unique non-empty Component ID (except `NHD_Z_SRC*`, which is intentionally shared across P3 and P9 with identical type and statuses). Both `nhd-zones-ui` and `nhd-videowall-ui` use instant optimistic feedback (`8000 ms` timeout), and `NHD Poll Now` debounces polls to 2 s.
- Nothing on P1 or P2 flips to P3–P9, and nothing on P8 flips to P7. Only `LOCK1` sends `P3`, only `LOCK2` sends `P7`, and `P8` comes from `nhd-home-ui` after a 2 s banner hold or from `LOCK2` when a P7 Back hold relocks it.

Confirm 600 ms Delete, 20 s idle clear, countdown and page feedback on hardware. Back and Lock also flip locally to P1. Verify that their Push events still reach the component and restore the prompt.

## Commands

| Device | Command | API source (document + section) | Notes |
| --- | --- | --- | --- |
| NHD | `matrix set <in alias> <out alias...>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on tap of a source on P3 Zones, P9 Zone displays, or an uncovered wall display on P6 Wall Routing. |
| NHD | `matrix set null <out alias...>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on 800 ms hold of a lit source on P3 Zones, P9 Zone displays, or an uncovered wall display on P6 Wall Routing. |
| NHD | `config set device cec onetouchplay <out alias...>` | `api/NetworkHD_API_v6.7.pdf` Sec 12.1 | documented. Sent by **Displays On** (P1, every decoder) and **Display On** / **Zone On** (P9). |
| NHD | `config set device cec standby <out alias...>` | `api/NetworkHD_API_v6.7.pdf` Sec 12.1 | documented. Sent by **Displays Off** (P1, every decoder) and **Display Off** / **Zone Off** (P9). |
| NHD | `scene active <wall>-<scene>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on 800 ms hold of a scene card on P5 Scenes. |
| NHD | `vw change <wall>-<scene>_<lscreen> <in alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on tap of a source on P6 Wall Routing when a Logical Screen target is selected. |
| NHD | `config get name` | Sec 13.2 | documented. Discovery on connect, 0.5 s after deploy and every 5 min. |
| NHD | `config get devicejsonstring` | `api/NetworkHD_API_v6.7.pdf` Sec 13.1, Appendix A | documented (format unconfirmed on hardware). Discovery of Console display groups into `global.nhd.groups` (sequence order, excluding TX and `ungrouped`). |
| NHD | `matrix video get <out aliases>`, `matrix audio get <out aliases>` | Sec 13.3 | documented. Polling, debounced to 2 s. |
| NHD | `config get devicelist` | Sec 13.1 | documented. Polling. |
| NHD | `config set reboot` | `api/NetworkHD_API_v6.7.pdf` Sec 5.1 | documented (unconfirmed on hardware). Sent by P7 Service **Controller** target (3 s hold) via `NHD Reboot` (`msg.endpoint = "controller"`). Sets `global.nhd.rebooting.controller = true` until Watchdog `Back online`. |
| NHD | `config set device reboot <TX\|RX...>` | `api/NetworkHD_API_v6.7.pdf` Sec 5.1 | documented (unconfirmed on hardware). Sent by P7 Service endpoint/zone/`All …` targets (3 s hold) via `NHD Reboot` (`msg.endpoint` = `"in<n>"`, `"out<n>"`, `"group:<name>"`, or array). Sets `global.nhd.rebooting.<ep> = true` until seen online again in `devicelist`. |
| NHD | `scene get`, `wscene2 get`, `vw get` | Sec 13.4 | documented. Discovery and polling for P4–P6 Video Wall wizard. |

The NHD tab also carries the driver's generated test buttons (route, clear, CEC, sink power, volume, video walls). Nothing in the demo presses them. Their commands are in `drivers/networkhd/nhd-ctl/README.md`, "Commands Sent".

## Secrets

`LOCK1_PIN=1234` (P2 Control keypad) and `LOCK2_PIN=5678` (P8 Service keypad, documented default matching `components/README.md` — change it in the `Lock Demo Room` tab properties or via `tabEnv.LOCK2_PIN` in `env.json`) are stored as tab variables on `Lock Demo Room`, so they travel with every export. The owner approved this: a PIN is an access code, not a device secret. Change them in the tab properties. The committed flow keeps `NHD_IP` on the `192.0.2.10` documentation placeholder; set the real NetworkHD controller address under `tabEnv.NHD_IP` in the gitignored `sites/lock-demo/env.json` (copy `env.example.json`). `runtime/nr synctl deploy lock-demo` injects `tabEnv` in memory and never alters the committed flow (ADR 0020). `nodeRed.host` selects the SYN-CTL and does not override `NHD_IP`.

## Open items

- Confirm on the real NetworkHD that the aliases above exist. An endpoint with no discovered alias sends nothing and shows on **NHD problems**, and its buttons stay at status 1.
- Confirm the Expect timeout. `Feedback: Routing` uses the default 8000 ms. A real `matrix set` is followed by a poll, so a button should reach status 2 well inside that.
- OUT5 has no position suffix, so its buttons read `Media → OUT5` and `BYOD → OUT5`. Rename the alias and the labels together if the owner wants a name.
- `matrix set` routes video and audio together (stream `all`). The demo has no audio breakaway.
- Pushing the `.wtp` to the panel and importing the flow onto the SYN-CTL are the owner's steps.

## Confirmed on hardware (2026-12-17)

Lock screen 2.0.0 on the SYN-CTL-FL10 and a SYN-TP10-B: wrong PIN, unlock with 1234 to Routing, Back clears a partial entry (the page-flip button's Push reaches the flow), and the 600 ms Delete hold feels right.
