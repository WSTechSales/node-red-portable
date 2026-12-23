# lock-demo

Back to [README](../../README.md). See also [Site template](../_template/README.md).

A demo Site for the touch panel stand-in. The panel opens on Home (P1) with the NHD status banner, **Control** (`LOCK1_OPEN`), and **Displays On** / **Displays Off**. **Control** opens the PIN keypad (P2), and PIN `1234` opens the NetworkHD routing UI (P3 Zones, P9 Zone displays, P4 Video Walls, P5 Scenes, P6 Wall Routing) driving a system with 2 inputs and 5 outputs. Holding the Home status banner for 2 s opens the Service PIN keypad (P8, `LOCK2`), and PIN `5678` opens P7 Service. Three wrong PINs return to Home.

- `flows/lock-demo.json`: the `NHD-CTL-PROv2 Control` tab (generated, 2 inputs, 5 outputs, no USB, `nhd-ctl` 2.5.1) and the `Lock Demo Room` tab.
- `panels/lock-demo.panel.json`: the 9-page panel source (126 unique button paths; every page <= 18 buttons). `panels/lock-demo.json` is the generated manifest.
- `notes.md`: devices, panel pages, commands and assumptions.

## Scope

lock-demo is the **Reference site** (ADR 0024). It shows every **In** feature of the NHD driver that a panel user touches, plus the **Lock screen**, and nothing else. Multi-device room modes belong to E4 Boston.

**In:** the 9-page panel in [ADR 0025](../../docs/adr/0025-zones-first-nhd-panel.md) with source-first routing from [ADR 0026](../../docs/adr/0026-source-first-routing.md): P1 Home, P2 Control keypad, P3 Zones, P9 Zone displays, P4 Video Walls, P5 Scenes, P6 Wall Routing, P7 Service and P8 Service keypad. All 9 pages are built and wired (`nhd-zones-ui` 2.0.0, `nhd-videowall-ui` 4.0.0, `nhd-home-ui` 1.0.0, `nhd-service-ui` 1.0.0, `lock-screen` 2.3.0).

**Out:** IR and serial sends and listens. Their codes belong to whatever device is attached, so the driver's test controls and the simulator prove them. Multiview stays a placeholder tab until a Multiview decoder is proven on the bench, and then gets its own page (Synergy Designer has no 10-page limit).

**Exit criteria**

- `tests/check.sh` prints `CHECK PASS`, and `sites/lock-demo/test.sh` passes.
- A recorded bench pass for each page ([`bench.md`](bench.md)), noted in `notes.md` and marked with a bench tag (ADR 0027).
- The generated NHD tab matches the driver (ADR 0023).

`env.json` and the `.wtp` files are gitignored. See `sites/_template/README.md` for the build steps.
