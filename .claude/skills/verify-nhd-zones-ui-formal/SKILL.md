---
name: verify-nhd-zones-ui-formal
description: "Check source-first P3 and P9 routing, output holds, last-draw guards, power, wall exclusion, feedback and timer cleanup in nhd-zones-ui."
disable-model-invocation: true
---

# Verify NHD Zones UI 2.0.0

Run these commands at the repository root.

```bash
just test-zones-ui-formal
just test-zones-ui-formal --self-test
```

The [checker](scripts/verify_nhd_zones_ui.mjs) executes the real `initialize`, `func` and `finalize` of `avcomp_nzu_fn` in a Node.js VM with a virtual clock. A positional path selects another trusted component export. The default run is part of `tests/check.sh`. Self-test injects one break at a time into the same code. A missing mutation site, an uncaught break or an unexpected runtime exception fails the check.

## Invariants

These checks follow the [component contract](../../../components/README.md#nhd-zones-ui) and ADRs 0021, 0024, 0025 and 0026.

1. **I1. Pending feedback**. An action starts one expectation per affected decoder. Matching replies, supersession and timeout remove the previous timer. Differing replies leave the expectation in force. A raw unknown source alias cannot confirm a clear. After timeout the display reverts to the device reply.
2. **I2. Source-first gestures**. Input Push only selects. A tap routes the selected visible input once in group order, with no route before selection. Selection survives routes. A P3 hold opens P9 and resets selection. P9 holds clear one display or every member of Whole zone, even without selection. Release after a hold does nothing. Overlapping gestures cannot clear a route just sent.
3. **I3. Feedback**. Every draw includes each path once with a complete payload. Selected inputs and matching outputs light up, partial zones count matches, and output labels describe current sources. Empty slots use status 3. Arrows show the page count. Only a held zone sends a page change.
4. **I4. Paging and output shape**. All Displays and Whole zone come first. Bounds shrink with discovery. Commands carry one decoder number or a non-empty array. An input paged out of sight cannot route. Paging back restores its selection.
5. **I5. Timer cleanup**. The virtual timer table corresponds one-to-one with `holds`, `pendingRoutes` and `pendingPower`. Finalize empties all three. Already queued callbacks cannot act on a replacement entry.
6. **I6. Wall exclusion**. Unknown or partial membership blocks actions. Every zone excludes all wall and manually excluded decoders. A group named `__all__` remains distinct from All Displays.
7. **I7. Power and exits**. Display power follows the last P9 output routed or cleared. Zone power always covers the open group. Back cancels holds and resets selection and power scope without emitting a page change.
8. **I8. Context**. Only the node-context key `state` is written. Global state is read-only. The VM provides no flow context.
9. **I9. Last draw**. A changed slot, alias, zone membership, route under a P9 hold or unavailable device cannot redirect a gesture. Silent changes exercise Push, Release and expiry separately. A refresh between Push and expiry must cancel stale holds.

## Bounds

The checker explores traces up to four events deep on each page and deduplicates states at each depth. Both start with Media selected. P9 starts in Lobby. The events cover source changes, input paging, two zone slots or three display slots, Push and Release, Back, state refresh, live timers and P9 power. Self-test shortens the search to depth two.

Both runs include fixed cases for 799/800 ms, 7999/8000 ms, simultaneous presses, stale callbacks, page shrinkage, changed and removed endpoints, wall discovery, unknown aliases and foreign paths. Use `cd components && npm test` for real Node-RED delivery. The VM cannot prove panel rendering, device pacing or hardware timing.
