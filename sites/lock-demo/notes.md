# Site Notes

- Site: lock-demo
- Rooms: Lock Demo Room (one touch panel, one NetworkHD system)
- Node ID prefix for the room tab: `ldm_` (existing lock keypad), `nhdui_` (paged P3 Matrix UI, `LOCK1_K0`, P4-P6 Video Wall group/subflow), `nhdui2_` (`LOCK1_OPEN`, P3 `NHD_BACK`), `nhdui3_` (P6 `Route display` link out), `nhdui4_` (6-page Video Wall wizard buttons, `Clear display` link out, and P4/P5/P6 Back hold-to-lock). The NHD tab keeps the generator's `drv_nhd_` IDs.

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
| Lock demo | panels/lock-demo.json | "1" | P1 Home, P2 Lock (large 0–9 keypad), P3 Routing (paged matrix), P4 Video Wall (paged scenes/inputs/logical screens). Built by `tools/nhd_panel_layout.py`. Source: `panels/lock-demo.panel.json`. |

Pages and paths:

- **P1 Home:** a title banner and a large `Routing` button (`LOCK1_OPEN`, local `pageFlip` to P2). When locked, opens P2 PIN keypad; when unlocked, `lock-screen` v2.2.0 jumps straight to P3.
- **P2 Lock:** full safe-frame 10-inch keypad (`[92, 24, 1244, 732]`): `LOCK1_PIN` display banner, `LOCK1_K1`..`LOCK1_K9` and `LOCK1_K0` (372×130 px, 68 pt digits), `LOCK1_BACK` (flips to P1), and `LOCK1_DEL` (tap deletes one digit, hold 600 ms clears all). Styled with WyreStorm Support Hub `--ws-*` tokens and Synergy Designer SVG icons.
- **P3 Displays (Individual Screens):** 17 buttons inside the background-safe frame. Shared top bar: `NHD_BACK` (tap returns to P1 without locking; hold 600 ms sends `LOCK1_RELOCK` to lock and return to P1), active `Displays` mode tab (`#2dffd8` mint), inactive `Video Wall` mode tab (local flip to P4). Left column Inputs (`NHD_IN_UP`, `NHD_IN1`..`NHD_IN4`, `NHD_IN_DN`), right 2×3 grid Outputs (`NHD_OUT_PREV`, `NHD_OUT1`..`NHD_OUT6`, `NHD_OUT_NEXT`). Automatically excludes decoders reported in `global.nhd.videowallOutputs` (`vw get` `Row n:` lines). Tap output to route, hold 800 ms to clear (`matrix set null`).
- **P4 Video Wall:** 18 buttons inside the background-safe frame. Shared 84 px top bar: `NHD_VW_BACK` (high-contrast slate; tap returns to P3 Displays, hold 600 ms locks to P1), inactive `Displays` mode tab (`P4_MODE_DISP`), active `Video Wall` mode tab (`P4_MODE_VW`, `#2dffd8` mint), and `NHD_VW_WALL` interactive wall switcher (`Switch wall (1/N)` when 2+ walls exist). Three columns: Scenes (`NHD_VW_SC_UP`, `NHD_VW_SC1`..`2`, `NHD_VW_SC_DN`), Inputs (`NHD_VW_IN_UP`, `NHD_VW_IN1`..`3`, `NHD_VW_IN_DN`), and Logical Screens / Split Displays (`NHD_VW_LS_UP`, `NHD_VW_LS1`..`3`, `NHD_VW_LS_DN`). In Combined mode (scenes with logical screens), column 3 sends `vw change`; in Split mode (scenes with no logical screens), column 3 lists that wall's individual decoders and sends `matrix set`. Every button carries a unique non-empty Component ID. Both P3 and P4 use instant optimistic feedback (`8000 ms` timeout) and a 500 ms `NHD Poll Now` collapse.
- Nothing on P1 or P2 flips to P3 or P4. Only the Lock screen component sends `P3`.

Confirm 600 ms Delete, 20 s idle clear, countdown and page feedback on hardware. Back and Lock also flip locally to P1. Verify that their Push events still reach the component and restore the prompt.

## Commands

| Device | Command | API source (document + section) | Notes |
| --- | --- | --- | --- |
| NHD | `matrix set <in alias> <out alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on tap of an output slot on P3 Routing (routes currently selected input). |
| NHD | `matrix set null <out alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 6.1 | documented. Sent on 800 ms hold-press of an output slot on P3 Routing. |
| NHD | `scene active <wall>-<scene>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on tap of a scene slot on P4 Video Wall. |
| NHD | `vw change <wall>-<scene>_<lscreen> <in alias>` | `api/NetworkHD_API_v6.7.pdf` Sec 10.1 | documented. Sent on tap of a logical screen slot on P4 Video Wall (routes currently selected input). |
| NHD | `config get name` | Sec 13.2 | documented. Discovery on connect, 0.5 s after deploy and every 5 min. |
| NHD | `matrix video get <out aliases>`, `matrix audio get <out aliases>` | Sec 13.3 | documented. Polling, collapsed to once per 3 s. |
| NHD | `config get devicelist` | Sec 13.1 | documented. Polling. |
| NHD | `scene get`, `wscene2 get`, `vw get` | Sec 13.4 | documented. Discovery and polling for P4 Video Wall. |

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
