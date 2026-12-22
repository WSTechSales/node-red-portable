---
name: verify-nhd-videowall-ui-formal
description: "Check NHD Video Wall UI (components/nhd-videowall-ui.json, node avcomp_nvu_fn) target-first P4-P6 behaviour, P5 tap-vs-hold, pending expectations, hold-to-clear exclusivity, feedback completeness, grounded paging, and timer hygiene after component or contract changes."
disable-model-invocation: true
---

# Formally Verify `nhd-videowall-ui`

## Invariants

Derived from `components/README.md`, the `nhd-videowall-ui` subflow `info` (v3.0.0), ADR 0005, ADR 0021, and ADR 0025:

1. **I1 — Pending lifecycle (confirm, timeout, never outlive):** Every pending expectation (`pendingScene`, `pendingLscreens`, `pendingRoutes`) is backed by one active timer (`EXPECT_TIMEOUT_MS`), clears on the first refresh whose device state matches `expected` (cancelling its timer), clears on timeout (reverting feedback to device state), and never outlives its timeout or a superseding expectation on the same key. Pending clears (`expected: null`) confirm only when both `num === null && alias === null`, so raw unknown aliases keep pending active. Online pending state overrides differing device state; offline state hides active/selected/lit highlights.
   - *Harm if broken:* buttons stay stuck showing an unconfirmed wall scene or source, confirm a clear while an unknown alias is still routed, or leak timers after rapid presses.
2. **I2 — Source hold-to-clear & release exclusivity (ADR 0025):** Holding a lit source (`HOLD_MS`) on a display target emits Output 4 (`clear: { output, stream: "all" }`) at most once per Push and never also emits Output 3 (`route`) or Output 2 (`lscreen`). Holding an unlit source on a display target or any source on a Logical Screen does nothing (neither clear nor route on Release). A Release before `HOLD_MS` cancels the hold timer and routes the active target (Output 2 for Logical Screen, Output 3 for display) only when `wall`, `p6Scene`, `activeTarget`, and input are valid. Target selection, target/source paging, `_SCENES`, wall taps, scene taps/holds, route changes away from `entry.inNum`, and any view change altering `wall`, `p6Scene`, `targetKey`, `srcPage`, or the slot's input cancel or suppress stale `srcHolds`.
   - *Harm if broken:* holding a display to clear it also routes right after, holding an unlit source or Logical Screen clears or routes unexpectedly, or a cancelled hold later clears a display on another scene or target.
3. **I3 — Complete feedback messages and valid statuses:** Every Output 5 item carries `path` and `payload` with string `text1`, string `text2`, string `value`, and valid numeric `status`. Arrow buttons (`_W_PREV`/`_W_NEXT`, `_SC_PREV`/`_SC_NEXT`, `_TG_PREV`/`_TG_NEXT`, `_SRC_PREV`/`_SRC_NEXT`) leave `text1` blank, set `text2` to `<page>/<pages>`, and use status `1` (enabled) or `2` (disabled). Card slots use status `1`, `2`, or `3` (`3` only when empty with blank strings). P4 wall cards show each wall's active scene (`"No active scene"` when unknown, `"Offline"` when offline), never `viewedScene`. P5 scene cards show `"Active"` (status `2`) when active online, `"hold to recall"` (status `1`) when inactive online, or `"Offline"` (status `1`). P6 source cards show `"hold: clear"` iff online, lit, and targeting a display; otherwise `"IN<n>"` (or `"Offline"`). `payload.page` (`ROUTE_PAGE`) appears only on `_W<s>` Push or `_SC<s>` Release before `HOLD_MS`, never on refresh, scene hold, or `_SCENES`.
   - *Harm if broken:* Synergy touch panels render blank/stale fields, wrong `hold: clear` prompts on Logical Screens, wrong active-scene labels on P4, or unexpected page jumps.
4. **I4 — Grounded paging and selection:** Every non-empty card belongs to the current `global.<PREFIX>` state, every page index stays within `[0, pages - 1]`, `viewedScene` always belongs to `view.scenes` (or `null`), and `selectedTarget` always belongs to `view.targets` (or `null`).
   - *Harm if broken:* the panel displays or targets a wall, scene, or display that disappeared after a state shrink or wall switch.
5. **I5 — Timer hygiene (idle & finalize):** Every live timer in the virtual timer table belongs to a current `pendingScene`, `pendingLscreens`, `pendingRoutes`, or unfired `sceneHolds`/`srcHolds` entry. Zero active timers remain once pending entries confirm or expire and holds end, and zero active timers or pending/hold entries remain after `finalize()`.
   - *Harm if broken:* orphaned timers fire after node stop/redeploy or while idle, sending unwanted commands or feedback.
6. **I6 — P4/P5 tap opens P6 without recalling; P5 hold recalls in place (ADR 0025):** Tapping `_W<s>` opens `ROUTE_PAGE` directly (no Output 1) and clears `viewedScene`, `selectedTarget`, and all holds. Tapping `_SC<s>` (Release before `HOLD_MS`) never sends Output 1 (`scene`) and emits `page: ROUTE_PAGE` for that scene (setting `viewedScene` when inactive, `null` when active). Holding `_SC<s>` (`HOLD_MS`) sends Output 1 `{ wall, scene }` in place (no `page`), sets `pendingScene`, clears `viewedScene` and `selectedTarget`, and cancels other `sceneHolds` and all `srcHolds`. Scene reorder, scene removal, wall switch, or scene paging cancels stale `sceneHolds`.
   - *Harm if broken:* tapping a scene accidentally resets a live Split-mode wall, holding a scene jumps away before showing it active, or a stale hold recalls the wrong scene after a reorder.
7. **I7 — Target exclusivity & input validity:** Decoders covered by `p6Scene`'s Logical Screens never appear as display targets in the same view, and Outputs 2 and 3 never emit with an invalid or missing input.
   - *Harm if broken:* the same display is controlled twice (Logical Screen and raw decoder), or invalid route commands hit the controller.
8. **I8 — Single-object node state (ADR 0021):** Internal state uses only node-context key `"state"`, with zero writes to `global` context and no `flow` context access.
   - *Harm if broken:* multiple component instances collide or violate the ADR 0021 encapsulation rule.
9. **I9 — Presses act only on what the panel drew:** every W, SC, TG or SRC Push acts on the slot identity in the last emitted feedback (`state.shown`), or only redraws. A source press acts only when the selected target is visible on the shown target page, a route's output and input equal the shown target and slot, and a hold clears only a source that was lit when pressed. A selected target paged off P6 lights no source.
   - *Harm if broken:* a press routes, recalls or clears something the user never saw on screen.

## Tool & Scope

- **Tool:** Bounded exhaustive interleaving checker in Node.js ([scripts/verify_nhd_videowall_ui.mjs](scripts/verify_nhd_videowall_ui.mjs)) executing the real `initialize`, `func`, and `finalize` extracted from `components/nhd-videowall-ui.json` against a deterministic virtual clock and timer table.
- **Bounds:**
  - **Source hold / tap / clear / timeout / paging (Suite 1):** depth ≤ 4 over 1 wall (`Split`, 3 decoders, `TARGET_SLOTS=2`, `SRC_SLOTS=2`, 2 inputs) with `SRC1` Push/Release, `SRC2` Push, `TG2`, `TG_NEXT`, `SCENES`, route refreshes (`in1`/`in2`/`null`), and any active timer firing; `finalize()` checked at depth 0, every 250 transitions, and max depth.
  - **Wall / scene tap vs hold / timeout (Suite 2):** depth ≤ 4 starting on `Main` (`WALL_SLOTS=2`, `SCENE_SLOTS=2`, 2 walls, 3 scenes on `Main`) with `W1`, `SC1` Push/Release, `SC2` Push/Release, `SC_NEXT`, refreshes (`Combined`/`Split`/`undefined`), and any active timer firing.
  - **Hybrid mixed Logical Screen / display / offline (Suite 3):** depth ≤ 4 (`TARGET_SLOTS=2`, `SRC_SLOTS=1`, 1 Logical Screen covering `{1,2}` + uncovered decoders `{3,4}`) with `TG1`/`TG2`, `SRC_NEXT`, `SRC1` Push/Release, online/offline refreshes, and any active timer firing.
  - **Boundaries & edges (Suite 4):** exact `HOLD_MS` (799 ms vs 800 ms) on both P6 lit sources and P5 scenes, `EXPECT_TIMEOUT_MS` (7999 ms vs 8000 ms), unlit and Logical Screen source holds doing nothing, raw unknown source alias keeping pending clear active, silent scene reorder/removal cancelling `sceneHolds`, route changes before `HOLD_MS` suppressing clear, same-decoder scene change cancelling `srcHolds`, defensive stale callback guards, removed `viewedScene` cleanup, wall tap resetting `viewedScene`, shrink clamping, foreign prefix / out-of-range refresh, and single-wall `videowallOutputs` fallback.
- **Out of scope:** Real Node-RED runtime timer jitter, concurrent multi-instance flows, and real touch panel rendering. Run `cd components && npm test` for Node-RED integration behavior and verify panel behavior on hardware separately.

## Coverage Record

- **Covered file:** `components/nhd-videowall-ui.json` (`avcomp_nvu_fn`: `initialize`, `func`, `finalize`, v3.0.0)
- **Sync commit:** `Q39` (target-first 3.0.0 per ADR 0025; previously `Q28` v2.0.2)

Only advance the sync commit after confirming `verify_nhd_videowall_ui.mjs` still matches `avcomp_nvu_fn` and passes.

## How to Run

From the repository root:

```bash
# Default check (also run by tests/check.sh):
node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs

# Prove every invariant has teeth (36 deliberate mutations of the real code):
node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs --self-test
```

An optional JSON path selects another export. Only run trusted Function code.

- **Real bug vs modeling error:** On failure, replay the printed `trace` step by step against `components/nhd-videowall-ui.json` and the invariants above. If the component violates the documented contract, keep the invariant and fix the component (or file a bug). Only update the checker when an intended contract change alters an invariant or a mutation string becomes stale — then re-run `--self-test` and advance the sync commit.
