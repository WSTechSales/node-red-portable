# Building and verifying `nhd-service-ui` and `nhd-home-ui`

Lessons from Q40 (`components/nhd-service-ui.json`, `components/nhd-home-ui.json`, 1.0.0, [ADR 0025](../adr/0025-zones-first-nhd-panel.md)).

## Contract decisions to carry into Q41 and the `displayPowerAt` follow-up

1. **Use `NHD: Display on output` / `NHD: Display standby output` (API 8.1), not `NHD Send CEC` (API 8.2).** `nhd-ctl` 2.5.0 drops `cec "<hex>" <alias>` echoes at `Route by keyword` rule 16 (`wires[16] = []`) and `api/NetworkHD_API_v6.7.pdf` has no power-on hex code. `config set device cec onetouchplay|standby` needs no hex, matches `nhd-zones-ui`, and parses echoes into `nhd.displayPower`.
2. **Do not infer CEC acks from `global.nhd.displayPower`.** A display already `"on"` would appear acknowledged without an echo. `nhd-home-ui` records `sentAt = Date.now()` at send time and checks `global.<PREFIX>.displayPowerAt["out<n>"]` strictly at the 15 s deadline (`ACK_TIMEOUT_MS`, a timer, not an event, so `rbe` / `Only real changes` cannot mask repeat presses). The `nhd-ctl` follow-up publishes `displayPowerAt["out<n>"] = $millis()` on every `onetouchplay|standby` echo regardless of whether the state changed.
3. **Accept 1970 epochs for `onlineSince` (Q43).** SYN-CTL clocks can read 1970, so validate `typeof value === "number" && Number.isFinite(value) && value >= 0` (never `> 1700000000000`) and clamp elapsed durations to `Math.max(0, Date.now() - value)`.
4. **Banner 2 s hold works offline.** `NHD_HOME_STATUS` must emit `page: SERVICE_KEYPAD_PAGE` (`P8`) even when `online !== true`, because users need P7 Service to reboot an offline controller.
5. **Controller stays `Rebooting m:ss` while offline.** During `config set reboot`, `nhd-ctl` keeps `global.nhd.rebooting.controller === true` while `online === false`. `nhd-service-ui` keeps rendering `Rebooting m:ss` (status `2`) for the **Controller** category and target while offline, and suppresses new reboot holds while offline.
6. **Shown snapshot includes target membership (Q39 lesson).** In `nhd-service-ui`, `state.shown.ids` stores `target.id + "[" + target.ids.join(",") + "]"` so silent changes to an `All …` tile or Console group membership force a redraw on Push and cancel active holds rather than rebooting unseen endpoints. In `nhd-home-ui`, `state.shown` stores `{ online, outKey }`.
7. **Always use `send()`, not `receive()`, on `helper` nodes in Mocha specs.** `node-red-node-test-helper`'s `helper` input node only forwards messages downstream through `inNode.send(...)`; `inNode.receive(...)` logs `node.helper.receive` and never invokes wired subflows.
8. **Use depth-keyed `visited` (`Map<hash, minDepth>`) in formal-verifier DFS.** A plain `Set` skips revisiting a state reached earlier at a deeper depth when reached again shallower, silently shrinking bounded exploration (e.g., 22 vs 181 transitions in `verify_nhd_service_ui.mjs`).
9. **Test timer-based ack checks with `TICK_MS > ACK_TIMEOUT_MS` (or predicate wait).** With `TICK_MS = 60` and `ACK_TIMEOUT_MS = 150`, a tick emit satisfies a generic `waitForEmit` before the ack deadline fires. Wait on `text2 !== "Waiting..."` for deadline assertions.
10. **Watch for masked mutations in `--self-test`.** Multi-layer guards (Push + `reconcileHolds` + expiry in `nhd-service-ui`, or `state.shown` + `online !== true` in `nhd-home-ui`) mask single-site mutations unless the combined guard is mutated or the suite tests the inner guard directly.

## Q41 wiring summary

- **P1 (`nhd-home-ui`):** wire `NHD_HOME_STATUS` (`Push` + `Release`), `NHD_HOME_DISP_ON` (`Push`), `NHD_HOME_DISP_OFF` (`Push`), and `NHD State Changed` into the subflow; Output 1 -> `NHD: Display on output`, Output 2 -> `NHD: Display standby output`, Output 3 -> `ui feedback`.
- **P7 (`nhd-service-ui`):** wire `NHD_SVC_CAT_PREV`/`_NEXT`, `_CAT1..5` (`Push`), `_TGT_PREV`/`_TGT_NEXT`, `_TGT1..6` (`Push` + `Release`), optional `_BACK` (`Push`), and `NHD State Changed` into the subflow; Output 1 -> `NHD Reboot`, Output 2 -> `ui feedback`. Gate P7 behind `LOCK2` on P8.
