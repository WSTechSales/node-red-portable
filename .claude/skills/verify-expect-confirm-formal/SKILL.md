---
name: verify-expect-confirm-formal
description: "Formally verify the expect-confirm Node-RED subflow state machine (components/expect-confirm.json, node avcomp_ec_fn) by exhaustively checking all reachable event and timer interleavings up to bounded depth."
disable-model-invocation: true
---

# Formally Verify `expect-confirm` State Machine

## Target & Harm

- **Target:** `components/expect-confirm.json`, function node `avcomp_ec_fn` (`Expect-confirm state machine`).
- **Property:** Under any interleaving of `expect`, `state`, and timer expirations, the UI never displays stale device state while an expectation is pending, never leaks or fires a superseded timer, always confirms early on matching state, and always falls back to the latest real state on timeout.
- **Harm if broken:** Touch panel buttons show wrong AV input/power/mute feedback, stay stuck in `pending: true`, or revert to an outdated value after a rapid second press.

## Tool & Scope

- **Tool:** Exhaustive bounded trace model checker in Node.js ([scripts/verify_expect_confirm.mjs](scripts/verify_expect_confirm.mjs)) executing the **real** `initialize`, `func`, and `finalize` JavaScript extracted from `components/expect-confirm.json` against a deterministic virtual timer table. (Chosen because Node.js is already required by `components/`, and no TLA+/SMT solver is installed in this environment.)
- **Bounds:**
  - All reachable sequences up to **5 steps** on 1 key (`k1`) and 2 values (`v1`, `v2`), including `expect`, `state`, and active `timeout` firings.
  - All reachable sequences up to **3 steps** on 2 keys (`k1`, `k2`) and 2 values (`v1`, `v2`) to verify per-key isolation and multi-key status counts.
- **Out of scope:** Wall-clock timer drift, `DEFAULT_TIMEOUT_MS` env parsing edge cases, and non-JSON-serializable payloads.

## Coverage Record

- **Covered file:** `components/expect-confirm.json` (`avcomp_ec_fn`: `initialize`, `func`, `finalize`)
- **Sync commit:** `6df65c4`

Only advance the sync commit after confirming `verify_expect_confirm.mjs` still matches `avcomp_ec_fn` and passes.

## How to Run

From `Projects/node-red-portable`:

```bash
node .claude/skills/verify-expect-confirm-formal/scripts/verify_expect_confirm.mjs
```

- **Pass:** Prints `PASS: Checked <N> reachable traces ... with 0 violations.` and exits `0`.
- **Fail:** Prints `COUNTEREXAMPLE FOUND:` with the minimal JSON trace and invariant violation, and exits `1`.
  - If you intentionally changed `expect-confirm.json`'s contract, update the reference model in `scripts/verify_expect_confirm.mjs` and bump the sync commit.
  - Otherwise, fix the bug in `components/expect-confirm.json` (and re-run `cd components && npm test`).
