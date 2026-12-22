---
name: verify-nhd-videowall-ui-formal
description: "Check the NHD Video Wall UI for P4 wall navigation, P5 scene gestures, P6 source-first routing, feedback, paging, stale slots and timers."
disable-model-invocation: true
---

# Formally verify nhd-videowall-ui

## Invariants

The contract comes from [the component README](../../../components/README.md#nhd-video-wall-ui), the subflow description, and ADRs 0005, 0021, 0025 and 0026.

1. **I1. Pending feedback expires or confirms.** Each pending scene, Logical screen and display route owns one timer. Matching device state cancels it. A clear confirms only when both input number and raw alias are absent. A timeout restores device feedback. A superseded timer cannot erase a newer expectation.
2. **I2. Each output press has one outcome.** A short tap with a visible selected input emits one Logical screen change on port 2 or display route on port 3. At `HOLD_MS`, a display can emit one clear on port 4 even without a selection. The device route must still match the displayed source. A Logical screen ignores holds. Release after expiry never routes. Two different outputs can have concurrent gestures. Input selection, paging and local exits cancel outstanding output presses.
3. **I3. Feedback is complete.** Each path receives `status`, `text1`, `text2` and `value`. Cards use 1 for idle, 2 for active and 3 for empty. Arrows have blank `text1`, page counts, and status 1 for enabled or 2 for disabled. P4 shows the active scene. P5 shows `Active` or `hold to recall`. P6 names each output's source, lights the selected input and lights all matching outputs. Offline cards show `Offline` without highlights.
4. **I4. Selections and pages stay in bounds.** The viewed scene and selected input must still exist. Selection starts empty and survives paging. A selected input outside the visible list cannot light outputs or route. Returning restores its highlights.
5. **I5. Timers belong to live entries.** Only pending expectations and active gestures may own timers. Finalization removes every timer and entry.
6. **I6. Navigation never recalls a scene.** Wall Push and short scene tap open `ROUTE_PAGE`. A scene hold recalls in place. A scene tap or recall cancels overlapping gestures. P4 follows the active scene while P6 can show a different scene. Local exits reset the input without emitting `page`.
7. **I7. Outputs are exclusive.** Logical screens come first. No display covered by one appears separately. Routes use discovered inputs.
8. **I8. State stays local.** Only node-context key `state` is allowed. The component reads global device state and never writes it or uses flow context.
9. **I9. Act only on the last drawn slots.** Compare a Push to `state.shown`. A changed slot redraws without acting. A change in either card during a gesture suppresses that gesture, including a changed Logical screen membership, scene, selected alias or display route.

## Tool and scope

[The verifier](scripts/verify_nhd_videowall_ui.mjs) executes the real `initialize`, `func` and `finalize` in Node.js with a virtual clock. It explores traces to depth four, or three for deliberate mutations. The state key includes the last drawn snapshot and held slots.

- Suite 1 uses a Split wall with three displays and two inputs. It interleaves input selection, two output presses and releases, output paging, Scenes, route changes and timer callbacks.
- Suite 2 starts on Main with two walls and three scenes. It interleaves a wall tap, two scene presses and releases, scene paging, active scene changes and timers.
- Suite 3 uses a Hybrid wall with one Logical screen covering two displays, two uncovered displays and one visible input slot. It exercises the same output gestures with input paging, offline transitions and route changes.
- Suite 4 fixes the 799 and 800 ms hold boundary and the 7999 and 8000 ms expectation boundary. It also checks overlapping gestures, silent slot changes, hidden selection, repeated routing, raw aliases, stale callbacks, shrink, foreign paths and the single-wall fallback.

Run the Node-RED specs with `cd components && npm test`. The virtual clock cannot verify runtime jitter, real touch events or panel rendering.

## Coverage record

- Covered file is `components/nhd-videowall-ui.json`, node `avcomp_nvu_fn`, version 4.0.0.
- Sync commit is Q55, source-first P6 under ADR 0026.

## How to run

From the repository root, run both checks.

```bash
just test-videowall-ui-formal
just test-videowall-ui-formal --self-test
```

The default run is part of `tests/check.sh`. The self-test must catch all 46 deliberate breaks. An optional JSON path selects another trusted export.

On failure, replay the reported trace against the component contract. Fix the component for a real violation. Change the verifier only for a contract change, a model error or a stale mutation. Advance the sync record after both runs pass.
