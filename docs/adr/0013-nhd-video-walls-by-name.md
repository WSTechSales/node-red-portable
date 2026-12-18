# NHD video walls are addressed by name, with state taken from acks

The NHD-CTL-PROv2 driver (2.1.0) takes video wall commands by **name**, not by number: `msg.wall`, `msg.scene`, and `msg.lscreen` or `msg.window`. Walls, scenes, logical screens and windows have no `IN<n>`-style convention, because NetworkHD Console names them freely and the controller reports only those names. Each name is checked against the lists the controller reported (`scene get`, `wscene2 get` in Discovery, `vw get` in the poll), and an unknown wall or scene goes to `global.nhd.problems` with nothing sent, as a missing endpoint alias does. Sources stay numbers (`msg.input`) and resolve through the existing alias lookup, so a room tab still never names an endpoint. Walls must not contain `-` (the flow reads `<wall>-<scene>` on the first `-`, `<scene>_<lscreen>` on the last `_`).

`global.nhd.videowalls.<wall>.active` comes only from success acks, because the API has no active-scene query. It is therefore unknown until the flow itself activates a scene, and a scene recalled by another controller is not seen. Logical screens come from `vw get` and the `vw change` ack; `vw get` `Row n:` lines also record which decoder numbers belong to each wall in `global.nhd.videowallOutputs` (flat map for hiding video wall decoders from standard output routing) and `global.nhd.videowalls.<wall>.outputs` (per-wall map so Split-mode scenes with no logical screens can route individual displays via `matrix set`). Windows come from the `wscene2 window` acks only (there is no window query), and activating a wscene clears them. After `scene active` succeeds the flow re-queries, because activation resets the logical screens.

Note: `NHD Poll Now` (`drv_nhd_057`) was lowered from 3 s to 500 ms to cut post-command confirmation latency; this timing remains pending confirmation on live hardware per [0009](0009-pacing-proven-on-hardware.md).

Positions pass through as the API defines them for each command, with no conversion: windows are zero-indexed, and `scene set` is one-indexed (confirmed on hardware, NHD-500-RX, 2026-12-17).

## Considered Options

- **Numbered walls and scenes (`WALL1`, `SCENE2`) mapped by Discovery:** rejected, because Console already names them, a number would need a convention nobody has set, and a renamed scene would silently change meaning.
- **Poll the active scene:** rejected, because no query exists; guessing it from `vw get` would report a logical screen's source as a scene.
- **Convert positions to one-indexed or zero-indexed for every command:** rejected, because the two commands differ on the device (windows zero-indexed, `scene set` one-indexed, confirmed on hardware) and a silent conversion would hide which convention a caller is using.
