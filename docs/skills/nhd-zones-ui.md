# Wiring and testing nhd-zones-ui 2.0.0

Q54 implements [ADR 0026](../adr/0026-source-first-routing.md). Follow the [component wiring table](../../components/README.md#nhd-zones-ui) when Q56 updates the site.

## Panel wiring

- Share `NHD_Z_SRC*` on P3 and P9 (or, as in `lock-demo` Q56 to keep every Component ID unique per ADR 0019, use `NHD_Z9_SRC*` on P9 with a change node translating `NHD_Z9_` to `NHD_Z_` into the single instance and fanning out `NHD_Z_SRC*` feedback to both nodes). Wire Push only on the input grid. Wire both outputs of `push_release` on every zone and display tile. A missing Release turns every tap into a hold and can clear a whole zone.
- The component opens P9 itself. The panel performs the other page flips. Wire P9 Back and map every P3 exit to `NHD_Z_BACK` as well as its normal destination. A local flip alone leaves the prior input selected. Keep a single instance for the shared grid.
- Display power follows the last P9 action and names its scope. Zone power names the open Console group. Check the two lines on the panel, especially long names and partial counts.
- Pass the filtered numbers through to the driver. The driver expands a raw Console group to include its wall decoders. Wait for known wall membership before enabling gestures. An empty `videowallOutputs` object is a valid completed discovery.
- Q56 needs to set the three visible slot counts and recount P9 buttons. The component defaults are independent of panel size.

## Gesture checks

A device can change between a draw and Push, between Push and Release, or before the timer runs. Keep `state.shown` tied to emitted feedback. Save the action identity on Push and recompute it on completion. A stable group name alone cannot detect changed members. An optimistic label can hide a real route change. Keep the previous reply with the pending route. The old reply and a confirmation of the value already drawn let the hold continue. A switch to a third source cancels it.

Test a Whole zone hold alongside a tap on a member already showing the selected input. A comparison of labels alone misses that overlap. Test two held P3 zones as well. Only the first hold may open P9.

In the Node-RED specs, send a refresh and wait for its feedback after a timer-only Push before changing the global object. Otherwise asynchronous delivery can make the Push see the new state. Copy arrays across VM boundaries before strict comparison.

Run `just test-zones-ui-formal --self-test` when editing the function. Its short search cannot reach every route followed by confirmation. Keep direct cases for confirmed routes, separate Display and Zone power, pending feedback masking a silent change, and callbacks that were already queued when cancelled.
