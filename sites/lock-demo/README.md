# lock-demo

Back to [README](../../README.md). See also [Site template](../_template/README.md).

A demo Site for the touch panel stand-in. The panel opens on Home (P1). Routing goes to the PIN keypad (P2), and PIN `1234` opens the 7-page NetworkHD UI (P3 Zones, P9 Zone displays, P4 Video Walls, P5 Scenes, P6 Wall Routing) driving a system with 2 inputs and 5 outputs. Three wrong PINs return to Home.

- `flows/lock-demo.json`: the `NHD-CTL-PROv2 Control` tab (generated, 2 inputs, 5 outputs, no USB) and the `Lock Demo Room` tab.
- `panels/lock-demo.panel.json`: the 7-page panel source (85 unique button paths; 93 placements with the 8 shared P3/P9 source tiles). `panels/lock-demo.json` is the generated manifest.
- `notes.md`: devices, panel pages, commands and assumptions.

## Scope

lock-demo is the **Reference site** (ADR 0024). It shows every **In** feature of the NHD driver that a panel user touches, plus the **Lock screen**, and nothing else. Multi-device room modes belong to E4 Boston.

**In:** the zones-first panel in [ADR 0025](../../docs/adr/0025-zones-first-nhd-panel.md): P1 Home, P2 Control keypad, P3 Zones, P9 Zone displays, P4 Video Walls, P5 Scenes, P6 Wall Routing, P7 Service and P8 Service keypad. Today's panel is the 7-page layout above (P3/P9 and P4–P6 wired; P7/P8 and the Home status banner pending).

**Out:** IR and serial sends and listens. Their codes belong to whatever device is attached, so the driver's test controls and the simulator prove them. Multiview stays a placeholder tab until a Multiview decoder is proven on the bench, and then gets its own page (Synergy Designer has no 10-page limit).

**Exit criteria**

- `tests/check.sh` prints `CHECK PASS`, and `sites/lock-demo/test.sh` passes.
- A recorded bench pass for each page (`runtime/nr synctl watch`), noted in `notes.md`.
- The generated NHD tab matches the driver (ADR 0023).

`env.json` and the `.wtp` files are gitignored. See `sites/_template/README.md` for the build steps.
