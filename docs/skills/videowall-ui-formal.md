# Formal Verification of `nhd-videowall-ui`

Lessons from building `.claude/skills/verify-nhd-videowall-ui-formal/` (Q23, decided in the 2026-12-21 grill Q5 to test cost before doing `nhd-matrix-ui`).

## Cost and runtime (measured)

On Node.js `v26.15.1` running the real `initialize`, `func`, and `finalize` from `components/nhd-videowall-ui.json` against a virtual clock and timer table with state-hash DFS deduplication:

- **Default run (in `tests/check.sh`):** 3,465 transitions across 727 states (`hold`: 2,330/493 at depth ≤ 5, `scene`: 366/75 at depth ≤ 4, `hybrid`: 736/159 at depth ≤ 4, `boundaries`: 33 checks) in **~2.3 s**.
- **With `--self-test` (34 deliberate mutations):** **~6.2 s** extra (**~8.5 s** total).

For a 477-line stateful UI component, bounded virtual-timer verification is cheap enough to run on every relevant commit in `tests/check.sh` and gives strong confidence without installing TLA+ or SMT tools.

## Real bug found and fixed (Q28)

`verify_nhd_videowall_ui.mjs` originally found an I2 bug in `components/nhd-videowall-ui.json` v2.0.1 (`Q28`):

- Push `TG1` while it is a decoder target (`Split`) -> `state.holds[1]` starts an 800 ms hold timer for that decoder.
- External refresh changes `active` so `TG1` becomes a Logical Screen (`Combined`) or empty.
- Push `TG1` again -> lines 378 (`!target`) and 385 (`target.mode === "lscreen"`) returned early without cancelling `state.holds[1]`.
- At `CLEAR_HOLD_MS`, the stale hold timer fired `clear` on the old decoder. (Releasing without a second Push also emitted `route` for the old decoder.)

Fixed in `nhd-videowall-ui` v2.0.2 by recording `{ wall, scene, targetPage }` on each hold entry, reconciling `state.holds` against the computed view inside `computeView()` (covering refresh, pending timeouts, `Push`, `Release`, and hold expiry in one place), and guarding the hold timeout callback with `if (state.holds[targetSlot] !== entry) return;`. The I2 check now runs by default in `tests/check.sh`.

## Testing timer-only `Push` events in `node-red-node-test-helper`

On a decoder target, `Push` starts a hold timer without emitting feedback or status. Mutating `globalCtx.set("nhd", ...)` on the synchronous line right after `sendPanel("NHD_VW_TG1", "Push")` races with Node-RED's async delivery, so the `Push` sees the *new* scene and falsely passes negative assertions. Queue a same-scene `sendRefresh("sync")` right after the `Push` and `await waitForEmit(...)` as a FIFO barrier before mutating `globalCtx`.

## Pitfalls for the next verifier (e.g., `nhd-matrix-ui`)

- **Cross-realm `assert.deepStrictEqual`:** objects created inside `node:vm` have a different `Object.prototype` than host objects, so compare individual fields or shallow-spread `{ ...obj }` rather than `deepStrictEqual` on raw sandbox objects.
- **Self-test catches shallow suite gaps:** starting Suite 2 on `Lobby` (1 scene) left `scenePage` and `pendingScene` timers mostly unreachable at depth 3–4 in `--self-test` quick mode. Starting directly on the multi-scene wall and adding shrink-while-on-page-2 checks caught `pendingScene` and `clampPage` mutations immediately.
- **Out-of-range slots act as refreshes:** `slotOf` returns `0` for `W9` (when `WALL_SLOTS < 9`), so line 363 treats both foreign prefixes and out-of-range slots as refresh triggers that emit feedback.
- **Stale-callback guards need a direct hook:** because a correct virtual `clearTimeout` prevents superseded timers from firing, testing the defensive `if (state.pending* !== entry) return;` guards requires a `fireTimerUnchecked(id)` helper that simulates an already-queued Node.js callback.

## v3.0.0 target-first lessons (Q39)

- **Separate `activeScene` from `viewedScene`:** In 2.x, tapping a scene always recalled it, so `selectedScene` only filled in when the device's `active` scene was unknown. In 3.0.0 (ADR 0025), tapping an inactive scene on P5 opens P6 for *that* scene without recalling it, while P4 must continue showing the wall's real `active` scene (never `viewedScene`). Keep `wallActiveScene(wall, videowalls, online)` strictly distinct from `state.viewedScene`, and clear `state.viewedScene = null` on P4 wall tap, P5 hold recall, or scene removal.
- **Holding an unlit source or Logical Screen still starts a timer:** Match `nhd-zones-ui` (`srcHolds` with `litAtPush`). Starting the `HOLD_MS` timer ensures `Release` after `HOLD_MS` does nothing instead of unexpectedly routing, and checking `entry.litAtPush` plus `activeTarget.mode === "display"` and `effectiveRoute(...) === entry.inNum` at expiry prevents clearing a Logical Screen or a newly switched source.
- **Equivalent mutant check in `--self-test`:** Dropping `liveView.activeTarget.mode !== "display"` alone was masked by `effectiveRoute(videoRoutes, online, undefined) !== entry.inNum` on the next line. Mutate the combined guard in `--self-test` so the Logical Screen no-clear invariant is directly proven.
- **Q41 wiring reminders:** Rename `IN_SLOTS` -> `SRC_SLOTS` (default `6`), `CLEAR_HOLD_MS` -> `HOLD_MS` (default `800`), move targets to the left (`TARGET_SLOTS` default `4`), add `Release` on `_SC1..n`, move `Release` from `_TG1..m` to `_SRC1..k`, rename `_IN_UP`/`_IN_DN`/`_IN*` to `_SRC_PREV`/`_SRC_NEXT`/`_SRC*`, and wire `_SCENES` (`Push`) on P6's local flip to P5. Confirm on hardware whether `vw change <wall>-<scene>_<lscreen> <TX>` works live on an inactive scene when a user taps an inactive scene card on P5 to open P6.
- **Overlapping scene holds on P5:** When a scene tap (Release before `HOLD_MS`) opens P6, call `clearAllHolds()` rather than `clearHoldMap("srcHolds")` so another held scene card's timer cannot fire later and recall a different scene behind P6. Exercise both `SC1` and `SC2` in the formal verifier's scene suite to catch overlapping gestures.
- **Check latest device route on hold-to-clear expiry:** Checking `effectiveRoute` (which returns the optimistic pending value) lets a hold on an unconfirmed `IN1` clear `OUT1` even after a refresh reports `OUT1` switched to `IN2`. Check `parseRouteValue(liveView.videoRoutes["out" + outNum]).num === entry.inNum` at hold expiry instead, and pass `null` (not `undefined`) for unknown-active-scene fixtures in JS helpers with default parameters so the default does not mask the case.
- **Two fingers on P6 sources:** a hold on the lit source and a tap on another source can overlap. A route sent on `Release` cancels every other source hold, or the held source clears the route the tap just sent. Depth 3 cannot reach the four-step sequence, so a fixed boundary case (`1b`) covers it for `--self-test`.
- **Selected target paged off P6:** sources stay unlit while the selected target is off the shown target page, because a source press there acts on nothing. The feedback derives lit state from `state.shown`, so the tiles and the press guard cannot disagree.
- **Current verifier runtime (v3.0.0, Node.js `v26.15.1`):** 2,595 transitions across 606 states in **~1.9 s**, plus 36 deliberate mutations in **~11 s**.

## Source-first routing in 4.0.0 (Q55)

- With one input selected, taps on different outputs are independent. Key the timers by output slot. Consume a press at expiry even when a Logical screen ignores the hold. A second finger can tap another output without cancelling the first. Selecting an input cancels outstanding output gestures.
- Capture the selected input slot and alias separately from the output. To prove the input guard, rename IN2 during a tap on a display showing IN1. If the display already shows IN2, the new source label changes its output snapshot too. That second guard masks a missing input check. For a silent reorder before Push, check for an immediate redraw and zero timers. A check on Release alone misses a stale timer that armed and then cancelled.
- Include the scene and sorted member numbers in an output snapshot. A Logical screen can keep its name and source while its decoder set changes. At hold expiry compare the device route with the displayed route, including unknown aliases. Optimistic feedback alone cannot authorize a clear.
- A route now takes three events (input Push, output Push, output Release). The depth-three mutation run needs a separate confirmation step to catch a broken pending timer. The fixed paging case confirms both a Logical screen and a display.
- Q56 must send every P6 local exit to the component. Use `_SCENES` for Scenes and `_BACK_TG` for Back and other exits. Otherwise an output hold can fire on the next page. See the [wiring table](../../components/README.md#migrating-from-3x-to-400).
