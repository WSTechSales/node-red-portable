---
name: verify-nhd-service-ui-formal
description: "Check NHD Service UI (components/nhd-service-ui.json, node avcomp_nsu_fn) 3 s hold-to-reboot safety, never-tap guarantee, Rebooting m:ss timers, offline controller reboot handling, shown-snapshot protection, feedback completeness, grounded paging, and timer hygiene."
disable-model-invocation: true
---

# Formally Verify `nhd-service-ui`

## Invariants

Derived from `components/README.md`, `components/nhd-service-ui.json` (v1.0.0), ADR 0021, ADR 0024, and ADR 0025:

1. **I1 — Never reboot on tap; 3 s hold exclusivity:** Releasing `_TGT<s>` before `HOLD_MS` (default `3000`) never emits Output 1 (`reboot`). A single Push emits Output 1 at most once at `HOLD_MS`, and never while `online === false` or the target is already rebooting.
2. **I2 — Rebooting state derived only from `global.<PREFIX>.rebooting`:** Sending Output 1 never sets `rebootSince` or shows `Rebooting m:ss`. Active targets show `Rebooting m:ss` (status `2`) strictly while an endpoint in `target.ids` has `global.<PREFIX>.rebooting[id] === true`. `Controller` keeps showing `Rebooting m:ss` even while `global.<PREFIX>.online === false`.
3. **I3 — Complete feedback and valid statuses:** Every Output 2 item carries `path`, string `text1`, string `text2`, string `value`, and valid numeric `status` (`1`/`2` on arrows and active cards, `3` only on empty cards with blank strings). Arrows leave `text1` blank and show `<page>/<pages>` in `text2`.
4. **I4 — Grounded categories, targets, and output shape:** All 5 ADR 0025 categories exist in order (`Controller`, `All endpoints`, `Encoders`, `Decoders`, `Zones`). Multi-target categories lead with an `All …` tile when non-empty. Zones use `group:<name>` for individual zones; `controller` is never mixed with endpoints; arrays are non-empty. Every page index stays within `[0, pages - 1]`.
5. **I5 — Timer hygiene (idle & finalize):** Every live timer maps to an active `tgtHolds` entry or `tickTimer` (which runs iff `state.rebootSince` is non-empty). Zero timers remain once holds cancel/expire and `rebooting` clears, and zero timers or entries remain after `finalize()`.
6. **I6 — Shown snapshot safety (Q39 lesson):** Every `CAT<s>` and `TGT<s>` Push checks `state.shown.ids`; if state changed silently (including group membership or `All …` contents), the press redraws and emits nothing. Hold expiry re-verifies the slot identity and target membership.
7. **I7 — Single-object node state (ADR 0021):** Only node-context key `"state"` is used, with zero writes to `global` context and no `flow` context access.

## How to Run

From the repository root:

```bash
# Default check (also run by tests/check.sh):
node .claude/skills/verify-nhd-service-ui-formal/scripts/verify_nhd_service_ui.mjs

# Prove invariants catch deliberate mutations:
node .claude/skills/verify-nhd-service-ui-formal/scripts/verify_nhd_service_ui.mjs --self-test
```
