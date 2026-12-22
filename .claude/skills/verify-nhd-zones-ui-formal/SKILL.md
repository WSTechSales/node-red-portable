---
name: verify-nhd-zones-ui-formal
description: "Check NHD Zones UI (components/nhd-zones-ui.json, node avcomp_nzu_fn) pending expectations, timeouts, source and zone hold exclusivity, wall decoder exclusion, feedback completeness, grounded paging, power scoping, and timer hygiene after component or contract changes."
disable-model-invocation: true
---

# Formally Verify `nhd-zones-ui`

## Invariants

Derived from `components/README.md`, the `nhd-zones-ui` subflow `info` (v1.0.0), ADR 0021, ADR 0024, and ADR 0025:

1. **I1 — Pending lifecycle (confirm, timeout, never outlive):** Every `pendingRoutes` and `pendingPower` entry is backed by one active timer (`EXPECT_TIMEOUT_MS`), clears on the first matching refresh (cancelling its timer), clears on timeout (reverting feedback to device state), and never outlives its timeout or a superseding expectation on the same output. Online pending state overrides differing device state; offline state drops status `2` highlights and shows `"Offline"`.
   - *Harm if broken:* source or power buttons stay stuck showing an unconfirmed state, or timers leak after rapid taps.
2. **I2 — Hold exclusivity (sources and zones):**
   - A source hold (`HOLD_MS`) emits Output 2 (`clear: { output, stream: "all" }`) at most once per Push, only when the source was lit at Push (`litAtPush`), remains lit at expiry, and `online !== false`. It clears only matching displays in the active target and never also emits Output 1 (`route`). Holding an unlit source emits neither Clear nor Route. Release before `HOLD_MS` cancels the timer and routes all displays in the active target. Changing zone, display, page, source page, or refreshing away the source or zone cancels stale source holds.
   - A zone hold (`HOLD_MS`) emits `page: DISPLAYS_PAGE` on that zone card at most once per Push (setting P9 Whole zone, page 1) and cancels `srcHolds` and other `zoneHolds`. Release before `HOLD_MS` selects the zone on P3 without emitting `page`. Zone paging or removing the zone cancels stale zone holds.
   - *Harm if broken:* holding a lit source also routes it on release, holding an unlit source routes or clears unexpectedly, or a stale hold clears displays or flips pages after a switch.
3. **I3 — Complete feedback messages and valid statuses:** Every Output 5 item carries `path`, string `text1`, string `text2`, string `value`, and valid numeric `status`. Arrow buttons (`_Z_PREV`/`_Z_NEXT`, `_D_PREV`/`_D_NEXT`, `_SRC_PREV`/`_SRC_NEXT`) leave `text1` blank, show `<page>/<pages>` in `text2`, and use status `1` or `2`. Card slots (`_Z*`, `_D*`, `_SRC*`) use status `1`, `2`, or `3` (`3` only when empty with blank strings). Power buttons (`_DISP_ON`, `_DISP_OFF`, `_ZONE_ON`, `_ZONE_OFF`) use status `1` or `2`. `payload.page` appears only on a held zone card opening `DISPLAYS_PAGE`. Lit source tiles show `on <c> of <t> · hold: clear` (multi-display) or `hold: clear` (single display).
   - *Harm if broken:* Synergy panels render blank or stale fields, wrong status styles, missing counts, or unexpected page flips during refreshes.
4. **I4 — Grounded paging and output shape:** **All Displays** is always first (`_Z1` on page 1); **Whole zone** is always first (`_D1` on page 1). Every group exists in `global.<PREFIX>.groups` with at least one valid non-excluded output in `endpoints.outputs`. Every display belongs to `endpoints.outputs` and the active zone. Every page index stays within `[0, pages - 1]`. Emitted `output` is a positive integer for a single display or a non-empty array of positive integers for multiple displays.
   - *Harm if broken:* the panel shows phantom zones or displays, or sends empty or malformed output lists.
5. **I5 — Timer hygiene (idle & finalize):** Every live timer in the virtual timer table maps 1:1 to a live `pendingRoutes`, `pendingPower`, or unfired `zoneHolds`/`srcHolds` entry. Zero active timers remain once pending entries and holds finish, and zero active timers or map entries remain after `finalize()`.
   - *Harm if broken:* orphaned timers fire after node stop or redeploy, sending unwanted commands or feedback.
6. **I6 — Wall decoder & manual exclusion (ADR 0025):** Decoders in any video wall (`videowalls.<wall>.outputs`, `videowalls.<wall>.lscreenOutputs.*`, `videowallOutputs`) or `EXCLUDE_OUTPUTS` never appear in any zone, **All Displays**, P9 display list, or any emitted route/clear/power command, regardless of active scene. Groups with no remaining valid decoders are omitted. Until the first `vw get` publishes wall membership (`videowallOutputs` object, or `outputs`/`lscreenOutputs` on every wall in `videowalls`), zones and All Displays stay empty (`Loading...`) and all routing, clearing, zone holds, and power commands are suppressed.
   - *Harm if broken:* a wall display is routed both on its wall and in a zone.
7. **I7 — Display vs Zone power and Back scoping:** `_DISP_ON`/`_DISP_OFF` target only the active selection (single display on P9 when selected, else whole zone). `_ZONE_ON`/`_ZONE_OFF` always target all non-wall displays in the active zone even while a single display is selected on P9. `_BACK` resets to whole zone on P3, cancels holds, and never emits `page`.
   - *Harm if broken:* Zone On/Off misses displays in the zone, or returning from P9 leaves a single display selected on P3.
8. **I8 — Single-object node state (ADR 0021):** Internal state uses only node-context key `"state"`, with zero writes to `global` context and no `flow` context access.
   - *Harm if broken:* multiple component instances collide or violate ADR 0021 encapsulation.

## Tool & Scope

- **Tool:** Bounded exhaustive interleaving checker in Node.js ([scripts/verify_nhd_zones_ui.mjs](scripts/verify_nhd_zones_ui.mjs)) executing the real `initialize`, `func`, and `finalize` extracted from `components/nhd-zones-ui.json` against a deterministic virtual clock and timer table.
- **Bounds:**
  - **Source hold / tap / clear / unlit / timeout / paging (Suite 1):** depth ≤ 4 over a 2-display zone with `SRC1`/`SRC2` Push/Release, `SRC_NEXT`, route refreshes (`in1`/`in2`/`null`), and active timer firings.
  - **Zone tap / hold / P9 / Display vs Zone power / Back (Suite 2):** depth ≤ 4 over `All Displays` + `Lobby` + `Patio` with `Z1`/`Z2` Push/Release, `D2`/`D3` Push, `DISP_ON`/`ZONE_OFF`/`BACK`, power/online refreshes, and active timer firings.
  - **Boundaries & edges (Suite 3):** exact `HOLD_MS` (799 ms vs 800 ms) and `EXPECT_TIMEOUT_MS` (7999 ms vs 8000 ms), unlit source becoming lit while held (`litAtPush`), lit source turning unlit while held, wall decoder exclusion across Split/Combined/fallback/`EXCLUDE_OUTPUTS`, `__all__` collision safety, superseded timers, stale queued callbacks (`fireTimerUnchecked`), zone/display removal and page-shrink clamping, foreign prefix / out-of-range slot refreshes, non-Push events, empty systems, and idle convergence.
- **Out of scope:** Real Node-RED runtime timer jitter, concurrent multi-instance flows, and real touch panel rendering. Run `cd components && npm test` for Node-RED integration checks and verify panel hardware behavior separately.

## Coverage Record

- **Covered file:** `components/nhd-zones-ui.json` (`avcomp_nzu_fn`: `initialize`, `func`, `finalize`, v1.0.0)
- **Sync commit:** `Q38`

## How to Run

From the repository root:

```bash
# Default check (also run by tests/check.sh):
node .claude/skills/verify-nhd-zones-ui-formal/scripts/verify_nhd_zones_ui.mjs

# Prove every invariant catches deliberate mutations of the real code:
node .claude/skills/verify-nhd-zones-ui-formal/scripts/verify_nhd_zones_ui.mjs --self-test
```

An optional JSON path selects another export. Only run trusted Function code.
