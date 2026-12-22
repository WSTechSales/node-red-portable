# Building and verifying `nhd-zones-ui`

Lessons from Q38 (`components/nhd-zones-ui.json`, 1.0.0, [ADR 0025](../adr/0025-zones-first-nhd-panel.md)).

## Design choices to remember when wiring Q41

1. **Key Console groups as `group:<name>` internally.** **All Displays** uses `"__all__"`. Prefixing Console groups with `"group:"` guarantees a Console group literally named `__all__` cannot collide with **All Displays** (and sorts alphabetically after uppercase letters in standard JS `.sort()`).

2. **Exclude wall decoders unconditionally before emitting `output`.** Unlike `nhd-matrix-ui` 1.3.0 (which hid only active Logical Screen decoders), ADR 0025 excludes every decoder in `videowalls.<wall>.outputs`, `videowalls.<wall>.lscreenOutputs.*`, `videowallOutputs`, and `EXCLUDE_OUTPUTS` regardless of active scene. Because `nhd-ctl` expands `"group:<name>"` to every decoder in the raw Console group, `nhd-zones-ui` sends explicit filtered decoder numbers (a number for one display, an array for multiple) so wall decoders are never routed or powered from P3 or P9.

3. **Unlit source holds need a timer to suppress Release.** Starting a `HOLD_MS` timer with `litAtPush: false` makes holding an unlit source genuinely do nothing (neither Clear at `HOLD_MS` nor Route on Release afterwards). Requiring `litAtPush === true` at hold expiry also prevents an external refresh from turning a held unlit button into an unexpected Clear.

4. **Wire `NHD_Z_BACK` on P9's local Back flip.** `NHD_Z_BACK` resets `page` to `"zones"` and `selectedDisplay` to `null` (cancelling `srcHolds`/`zoneHolds`) without emitting `page`, so returning to P3 immediately switches the shared `_SRC*` grid back to targeting the whole zone instead of the last single display selected on P9.

5. **Output ports match `nhd-ctl` link ins directly.** Port 0 `Route`, Port 1 `Clear`, Port 2 `Display on`, Port 3 `Display off`, Port 4 `Feedback` (array of 24 items with default slot counts `4/4/6`), Port 5 status.

## Testing & verifier notes

- **Cross-realm array prototype in Mocha:** `node:assert/strict` `deepEqual` rejects `node-red-node-test-helper` sandbox arrays compared to host array literals. Clone `Array.isArray(msg.output) ? [...msg.output] : msg.output` inside test helper listeners before asserting.
- **Simultaneous pending-route expirations in virtual clock tests:** When one tap sets pending timers for multiple outputs at `t = 0`, `tick(ms)` fires them sequentially and emits one feedback array per timer. Check `exp.feedback.at(-1)` against the post-tick state (or fire timers individually with `fireTimer`) so the first intermediate emission is not compared against the final state.
- **Formal verifier `--self-test`:** Runs 1,723 transitions across 479 states in ~1.2 s and catches 34 deliberate mutations in ~6.1 s. Testing a silent zone reorder (`Alpha` inserted before `Lobby` at `Z2`) and a silent zone fallback (`Lobby` removed while holding `SRC1`) gave `reconcileHolds`, `zoneHoldMatchesView`, and `srcHoldMatchesView` direct teeth.
- **Gate on known wall membership before first `vw get`:** `nhd-ctl` starts discovery at 0.5 s and polling (`vw get`) at 3 s, committing `nhd.videowallOutputs` as `{}` (empty object) even when no walls exist. Treating `undefined` as "no wall decoders" lets a tap between 0.5 s and 3 s route a wall decoder from P3. Checking `isPlainObject(nhd.videowallOutputs)` (or `outputs`/`lscreenOutputs` on every wall entry) suppresses zones, routing, clearing, zone holds, and power until wall membership arrives.
- **Preserve raw unknown source aliases:** `nhd-ctl` stores undiscovered source aliases verbatim in `global.nhd.routes.video`. Use `parseRouteValue(raw)` returning `{ num, alias }` so P9 displays raw aliases verbatim (not `"Unrouted"`) and pending clears (`expected: null`) confirm only when both `num` and `alias` are `null`.
