# Zones-first NHD panel: pick the target, then the source

> **Routing pattern superseded by [ADR 0026](0026-source-first-routing.md)** (source-first, 2026-12-22). Pages, zones, video walls, Service and Lock screens below still apply.

The NHD panel routes by **Zone** first. A **Zone** is a NetworkHD Console display group, read from `config get devicejsonstring` (API v6.7, 13.2 and Appendix A). The panel lists zones, then video walls, then single displays inside a zone. Decided by Ryan in the 2026-12-22 maintenance grill, from the page-by-page review of lock-demo.

Every routing page uses one pattern:

- Select a target on the left: a zone, a display in a zone, a **Logical screen**, or a wall display.
- Tap a source in the grid on the right to route the target.
- A source tile is lit when the target shows it. A zone shows a count, such as `on 2 of 3`.
- Hold a lit source to clear the displays that show it. The tile says `hold: clear`. A hold on an unlit source does nothing. A **Logical screen** has no clear.

Pages for lock-demo (9 pages; Synergy Designer has no 10-page limit, Ryan 2026-12-22):

| Page | Purpose |
| --- | --- |
| P1 Home | Status banner (NHD online or offline, and how long the driver has seen it online). Hold the banner for 2 s to open P8. **Control** opens P2. **Displays On** and **Displays Off** send CEC on or standby to every decoder. The button shows the decoders the NHD did not acknowledge within 15 s. |
| P2 Control keypad | **Lock screen** `LOCK1`, called mode. **Back** returns to the calling page. Delete's second line says `hold: clear all`. |
| P3 Zones | Zones on the left, with **All Displays** first. Sources on the right. Hold a zone to open P9. |
| P9 Zone displays | **Whole zone**, then each display, on the left. Sources and **Display On** / **Display Off** on the right. **Zone On** / **Zone Off** in the top bar. |
| P4 Video Walls | Unchanged layout. A card shows the active scene. Tap a wall to open P6. |
| P5 Scenes | Tap a scene to open P6 for it. Hold a scene for 800 ms to recall it. Inactive scene cards say `hold to recall`. |
| P6 Wall Routing | Logical screens, then wall displays no Logical screen covers, on the left. Sources on the right. **Scenes** in the top bar opens P5. |
| P7 Service | Categories on the left: Controller, All endpoints, Encoders, Decoders, Zones. Reboot targets on the right, an **All …** tile first. Every reboot is a 3 s hold. A tile shows `Rebooting… m:ss` until its endpoint answers again. |
| P8 Service keypad | **Lock screen** `LOCK2`, with its own PIN `LOCK2_PIN`. |

Decoders that belong to a video wall are not in any zone on the panel. A display is routed in its zone or on its wall, never both.

Reason: the old panel had two routing patterns (a source-first matrix on P3 and a 3-step wizard on P4 to P6), no groups, no display power, a hidden hold-to-clear, and wall displays that appeared on P3 or not depending on the active scene.

## Considered Options

- **A dedicated "No source" tile to clear:** rejected by Ryan. It takes a grid slot and reads as a source.
- **Hold the target to clear:** rejected. On P3, holding a zone opens its displays.
- **Tap the lit source again to clear:** rejected. One stray tap would blank a room.
- **Keep the source-first matrix and add groups to it:** rejected. Groups need a target-first page, and two patterns are harder to learn than one.
- **Touch App zones defined outside Console:** out of scope. The NHD API knows only Console display groups.

## Consequences

- `nhd-matrix-ui` is replaced by a zones component for P3 and P9. It gets no formal verifier of its own. Its replacement gets one (ADR 0024).
- `nhd-videowall-ui` gets a major version for the P4 to P6 changes.
- A Service component drives P7. Reboot on any panel sits behind a **Lock screen** (AGENTS.md).
- A Multiview page is added later as page 10. Synergy Designer has no 10-page limit (Ryan, 2026-12-22), although the vendor plugin docs say 10.
- "Did not acknowledge" means the NHD did not echo the command. It does not mean the display failed to turn on. The NHD reports nothing about the display itself here.
