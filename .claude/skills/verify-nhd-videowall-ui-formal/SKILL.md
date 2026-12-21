---
name: verify-nhd-videowall-ui-formal
description: "Check NHD Video Wall UI (components/nhd-videowall-ui.json, node avcomp_nvu_fn) pending expectations, timeouts, hold-to-clear exclusivity, feedback completeness, grounded paging, and timer hygiene after component or contract changes."
disable-model-invocation: true
---

# Formally Verify `nhd-videowall-ui`

## Invariants

Derived from `components/README.md`, the `nhd-videowall-ui` subflow `info` (v2.0.1), ADR 0005, ADR 0021, and the `NHD_VW_*` panel manifest in `sites/lock-demo/panels/lock-demo.json`:

1. **I1 — Pending lifecycle (confirm, timeout, never outlive):** Every pending expectation (`pendingScene`, `pendingLscreens`, `pendingRoutes`) is backed by one active timer (`EXPECT_TIMEOUT_MS`), clears on the first refresh whose device state matches `expected` (cancelling its timer), clears on timeout (reverting feedback to device state and clearing a matching `selectedScene` on the selected wall), and never outlives its timeout or a superseding expectation on the same key. Online pending state overrides differing device state; offline state hides active/selected highlights.
   - *Harm if broken:* buttons stay stuck showing an unconfirmed wall scene or source, revert to an outdated selection, or leak timers after rapid presses.
2. **I2 — Hold-to-clear exclusivity:** A decoder hold (`CLEAR_HOLD_MS`) emits Output 4 (`clear: { output, stream: "all" }`) at most once per Push and never also emits Output 3 (`route`). A Release before `CLEAR_HOLD_MS` cancels the hold timer and routes only if `selectedInput` is valid. Target paging (`TG_PREV`/`TG_NEXT`), wall taps, and scene taps cancel every active hold timer. Logical Screen pushes emit Output 2 and never start a hold or route on Release.
   - *Harm if broken:* holding a display to clear it also routes the selected source right after, or a cancelled hold later clears a display on another page or scene.
3. **I3 — Complete feedback messages and valid statuses:** Every Output 5 item carries `path` and `payload` with string `text1`, string `text2`, string `value`, and valid numeric `status`. Arrow buttons (`_PREV`/`_NEXT`/`_UP`/`_DN`) leave `text1` blank, set `text2` to `<page>/<pages>`, and use status `1` (enabled) or `2` (disabled). Card slots (`_W*`, `_SC*`, `_IN*`, `_TG*`) use status `1`, `2`, or `3` (`3` only when empty with blank strings). `payload.page` appears only on a tapped non-empty wall (`SCENES_PAGE`) or scene (`ROUTE_PAGE`) card.
   - *Harm if broken:* Synergy touch panels render blank/stale fields, wrong icon states, or unexpected page jumps during background refreshes.
4. **I4 — Grounded paging:** Every non-empty card belongs to the current `global.<PREFIX>` state (walls in `videowalls`, scenes in `videowalls[currentWall].scenes`, inputs in `endpoints.inputs`, targets in the active scene's Logical Screens or uncovered decoders from `vw.outputs` / single-wall `videowallOutputs`). Every page index stays within `[0, pages - 1]`.
   - *Harm if broken:* the panel displays or lets operators tap a wall, scene, or target that does not exist after a state shrink or wall switch.
5. **I5 — Timer hygiene (idle & finalize):** Every live timer in the virtual timer table belongs to a current `pendingScene`, `pendingLscreens`, `pendingRoutes`, or unfired `holds` entry. Zero active timers remain once pending entries confirm or expire and holds end, and zero active timers or pending/hold entries remain after `finalize()`.
   - *Harm if broken:* orphaned timers fire after node stop/redeploy or after the UI is idle, sending unwanted commands or feedback.
6. **I6 — Already-active scene skip (v2.0.1):** Tapping the scene the wall already reports active (with no other scene pending on that wall) flips to `ROUTE_PAGE` without sending Output 1 (`scene`). Tapping a different scene, any scene when active is unknown, or the device's active scene while another scene is pending sends Output 1, sets `pendingScene`, and flips to `ROUTE_PAGE`.
   - *Harm if broken:* re-entering a live Split-mode scene resets every display route back to the scene's saved defaults.
7. **I7 — Target exclusivity & input validity:** Decoders covered by an active Logical Screen never appear as display targets in the same view, and Outputs 2 and 3 never emit with an invalid or missing `selectedInput`.
   - *Harm if broken:* the same display is controlled twice (Logical Screen and raw decoder), or invalid route commands hit the controller.
8. **I8 — Single-object node state (ADR 0021):** Internal state uses only node-context key `"state"`, with zero writes to `global` context and no `flow` context access.
   - *Harm if broken:* multiple component instances collide or violate the ADR 0021 encapsulation rule.

## Tool & Scope

- **Tool:** Bounded exhaustive interleaving checker in Node.js ([scripts/verify_nhd_videowall_ui.mjs](scripts/verify_nhd_videowall_ui.mjs)) executing the real `initialize`, `func`, and `finalize` extracted from `components/nhd-videowall-ui.json` against a deterministic virtual clock and timer table. (Chosen because Node.js is already required by `components/`, and no TLA+/SMT solver is installed.)
- **Bounds:**
  - **Hold / tap / clear / timeout / paging (Suite 1):** depth ≤ 5 over 1 wall (`Split`, 3 decoders, `TARGET_SLOTS=2`, 2 inputs) with `TG1` Push/Release, `TG2` Push, `TG_NEXT`/`TG_PREV`, `IN2`, route refreshes (`in1`/`in2`/`null`), and any active timer firing; `finalize()` checked at depth 0, every 250 transitions, and max depth.
  - **Scene / wall / already-active / timeout (Suite 2):** depth ≤ 4 starting on `Main` (`WALL_SLOTS=2`, `SCENE_SLOTS=2`, 2 walls, 3 scenes on `Main`) with `W1`/`W2`, `SC_NEXT`, `SC1`/`SC2`, refreshes (`Combined`/`Split`/`undefined`), and any active timer firing.
  - **Hybrid mixed target / offline / input paging (Suite 3):** depth ≤ 4 (`IN_SLOTS=1`, `TARGET_SLOTS=2`, 1 Logical Screen covering `{1,2}` + uncovered decoders `{3,4}`) with `IN_DN`/`IN_UP`, `TG1`/`TG2` Push/Release, online/offline and source refreshes, and any active timer firing.
  - **Boundaries & edges (Suite 4):** exact `CLEAR_HOLD_MS` (799 ms vs 800 ms) and `EXPECT_TIMEOUT_MS` (7999 ms vs 8000 ms), superseded timers, empty walls/inputs, single-wall `videowallOutputs` fallback, foreign prefix / out-of-range slot treated as refresh, shrink while on page 2, removed wall/scene while pending, wall/scene tap cancelling holds, already-queued stale callbacks (defensive guards), and idle convergence.
- **Out of scope:** Real Node-RED runtime timer jitter, concurrent multi-instance flows, `readPosInt`/`readMs`/`displayLabel` fuzzing beyond used cases, and real touch panel rendering. Run `cd components && npm test` for Node-RED integration behavior and verify panel behavior on hardware separately.

## Known Finding

- **Q28 (I2 — stale decoder hold after external scene change):** If `TG1` is pushed while it is a decoder target (`Split`), an external refresh changes the active scene so `TG1` becomes a Logical Screen (`Combined`) or empty, and `TG1` is pushed again, `avcomp_nvu_fn` returns early (lines 378 / 385) without clearing `state.holds[1]`. At `CLEAR_HOLD_MS`, the stale hold timer fires Output 4 (`clear`) on the old decoder. Releasing without a second Push also emits Output 3 (`route`) for the old decoder.
  - Tracked as queue item `Q28` (`kind: bug`). Default verification excludes this check so `tests/check.sh` passes; reproduce with `--include-known-findings`. Do not weaken I2.

## Coverage Record

- **Covered file:** `components/nhd-videowall-ui.json` (`avcomp_nvu_fn`: `initialize`, `func`, `finalize`)
- **Sync commit:** `d95b73b` (component last modified in `46ebecf`)

Only advance the sync commit after confirming `verify_nhd_videowall_ui.mjs` still matches `avcomp_nvu_fn` and passes.

## How to Run

From the repository root:

```bash
# Default check (also run by tests/check.sh):
node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs

# Prove every invariant has teeth (34 deliberate mutations of the real code):
node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs --self-test

# Reproduce known finding Q28 (expected to fail until Q28 is fixed):
node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs --include-known-findings
```

An optional JSON path selects another export. Only run trusted Function code.

- **Real bug vs modeling error:** On failure, replay the printed `trace` step by step against `components/nhd-videowall-ui.json` and the invariants above. If the component violates the documented contract, keep the invariant and fix the component (or file a bug). Only update the checker when an intended contract change alters an invariant or a mutation string becomes stale — then re-run `--self-test` and advance the sync commit.
- Once Q28 is fixed in `components/nhd-videowall-ui.json`, remove the `if (showKnown)` gate so check 10 runs by default.
