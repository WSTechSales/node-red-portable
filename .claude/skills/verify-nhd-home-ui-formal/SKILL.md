---
name: verify-nhd-home-ui-formal
description: "Check NHD Home UI (components/nhd-home-ui.json, node avcomp_nhu_fn) online/offline uptime banner, 2 s hold to Service keypad, Displays On/Off 15 s displayPowerAt echo ack checks, shown-snapshot protection, and timer hygiene."
disable-model-invocation: true
---

# Formally Verify `nhd-home-ui`

## Invariants

Derived from `components/README.md`, `components/nhd-home-ui.json` (v1.0.0), ADR 0021, ADR 0024, and ADR 0025:

1. **I1 — Banner 2 s hold & offline access:** Releasing `_STATUS` before `BANNER_HOLD_MS` (default `2000`) emits no `page`. Holding `BANNER_HOLD_MS` emits `page: SERVICE_KEYPAD_PAGE` on `_STATUS` exactly once per Push, both online and offline. `page` never appears on refresh, tick, or Displays On/Off.
2. **I2 — 15 s echo acknowledgement from `displayPowerAt` only:** Displays On/Off record `sentAt = Date.now()` and check `global.<PREFIX>.displayPowerAt["out<n>"]` strictly at `ACK_TIMEOUT_MS` (default `15000`). A decoder is acknowledged iff `displayPowerAt["out<n>"]` is a finite number `>= sentAt`; `global.<PREFIX>.displayPower` is never used to infer acknowledgement. Pressing again supersedes the prior pending check.
3. **I3 — Complete feedback and valid statuses:** Output 3 always emits 3 items (`_STATUS`, `_DISP_ON`, `_DISP_OFF`), each with `path`, string `text1`, string `text2`, string `value`, and numeric `status` (`1` or `2`). Valid non-negative 1970 epochs are accepted for `onlineSince` (Q43).
4. **I4 — Output shape & online gating:** Displays On/Off target all discovered decoders (scalar for 1, sorted non-empty array for > 1). Nothing is emitted while `online !== true` or with 0 decoders.
5. **I5 — Timer hygiene (idle & finalize):** Every live timer maps to `bannerHold`, `cecCheck`, or `tickTimer` (which runs iff `online === true` and `onlineSince` is a valid non-negative number). Zero timers remain after `finalize()`.
6. **I6 — Shown snapshot safety (Q39 lesson):** `_DISP_ON` and `_DISP_OFF` Push verify `state.shown` (`online` and `outKey`); silent changes redraw and emit nothing.
7. **I7 — Single-object node state (ADR 0021):** Only node-context key `"state"` is used, with zero writes to `global` context and no `flow` context access.

## How to Run

From the repository root:

```bash
# Default check (also run by tests/check.sh):
node .claude/skills/verify-nhd-home-ui-formal/scripts/verify_nhd_home_ui.mjs

# Prove invariants catch deliberate mutations:
node .claude/skills/verify-nhd-home-ui-formal/scripts/verify_nhd_home_ui.mjs --self-test
```
