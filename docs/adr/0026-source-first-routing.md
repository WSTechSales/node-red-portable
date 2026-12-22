# Source-first routing on the NHD panel: pick the input, then the outputs

Supersedes the routing pattern in [ADR 0025](0025-zones-first-nhd-panel.md). The pages, zones, video wall handling, Service page and Lock screens in ADR 0025 stay. Decided by Ryan on 2026-12-22 after testing the target-first pages on the bench.

Every routing page (P3 Zones, P9 Zone displays, P6 Wall Routing) uses one pattern:

- Inputs are on the left, outputs on the right. An output is a zone, a display in a zone, a **Logical screen** or a wall display.
- Tap an input to select it. It stays selected until another input is tapped or the page is left.
- With an input selected, tap an output to route it. Each tap routes one output, so one input can go to several outputs in a row.
- Outputs that already show the selected input are lit. Every output tile names its current source underneath. A zone shows a count, such as `on 2 of 3`.
- Hold a display or wall display for 800 ms to clear it. A **Logical screen** has no clear.
- On P3, holding a zone opens P9, as before. Clear a whole zone by holding **Whole zone** on P9.
- A tap on an output with no input selected does nothing.

The rule from Q39 still holds: a press acts only on what the panel last drew.

| Page | Left | Right |
| --- | --- | --- |
| P3 Zones | Inputs | Zones, **All Displays** first. Hold a zone to open P9. |
| P9 Zone displays | Inputs | **Whole zone**, then each display. **Display On** / **Display Off** and **Zone On** / **Zone Off** stay. |
| P6 Wall Routing | Inputs | Logical screens, then wall displays no Logical screen covers. **Scenes** in the top bar opens P5. |

P4 Video Walls and P5 Scenes keep their ADR 0025 behaviour.

Reason: Ryan found pick-the-input-first faster on the panel. Most routing sends one source to several displays, and source-first does that with one input tap and one tap per output.

## Considered Options

- **Keep target-first (ADR 0025):** rejected after the bench test.
- **Clear the selection after each route:** rejected. Sending one input to several outputs would need the input tapped again each time.
- **Hold the lit input to clear (ADR 0025's rule):** rejected. With inputs on the left, clearing belongs on the output being cleared.
- **A "No source" tile:** still rejected, as in ADR 0025.

## Consequences

- `nhd-zones-ui` goes to 2.0.0 and `nhd-videowall-ui` to 4.0.0. Both are breaking changes to their panel wiring. Their specs and formal verifiers change with them (ADR 0024).
- `tools/nhd_panel_layout.py` moves inputs to the left on P3, P9 and P6, and lock-demo is rewired and regenerated.
- The P9 18-button budget is recounted for the new layout.
