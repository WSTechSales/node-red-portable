# Event-driven waits in component specs

Lessons from Q27 (`components/test/wait_helpers.js`, `components/test/nhd-matrix-ui_spec.js`, `components/test/nhd-videowall-ui_spec.js`).

## Why fixed `wait(20)` fails on slow runners

`node-red-node-test-helper` delivers messages asynchronously through Node-RED's router. On a slow macOS runner or a contended single core, `await wait(20)` resolves before Node-RED finishes processing the input or dispatching every element of the `emitFeedback()` array. Assertions then see `undefined` (first refresh) or stale previous-selection state (for example `LobbyWall`'s `["Main", "Laptop", 1]` instead of `MainWall`'s `["Full", "Media", 1]`).

## Pattern to follow

Use `components/test/wait_helpers.js` (not named `*_spec.js`, so Mocha's `test/*_spec.js` glob ignores it):

1. **Snapshot counts before sending the stimulus.** Call `const before = mark()` before `sendRefresh()` or `sendPanel(...)`, then `await waitForEmit(before, "<what was awaited>", expected)`.
2. **Wait for the full batch, not a single path.** Node-RED delivers array outputs in order, so checking only `received.byPath.X` can race with sibling slots still in transit. Wait until `feedback` advances by `count * fbPerEmit`, `status` advances by `count`, and any expected output port (`route`, `clear`, `scene`, `lscreen`, `pages`) advances by its expected count. Call `waiter.notify()` in every helper node `.on("input", ...)` listener so resolution is immediate with zero polling.
3. **Read defaults from `template.env`.** Use `readEnvDefaults(template)` so slot counts (`IN_SLOTS`, `OUT_SLOTS`, `WALL_SLOTS`, `SCENE_SLOTS`, `TARGET_SLOTS`) and timeouts (`CLEAR_HOLD_MS`, `EXPECT_TIMEOUT_MS`) stay in sync with the component JSON without duplicated magic numbers.
4. **Keep `waitFor`'s ceiling below Mocha's suite timeout.** `createWaiter()` defaults to a 2000 ms ceiling and rejects with `Timed out after 2000 ms waiting for <label>`. Set `this.timeout(10000)` on `describe(...)` so that descriptive error fires instead of Mocha's generic 2000 ms timeout and multi-step tests tolerate slow runners.
5. **Reserve fixed `wait(...)` for hold durations and negative assertions.** Intentional short taps (`Push -> wait(holdMs) -> Release`) keep their hold delay. Assertions that nothing is sent (empty slot, release after hold, cancelled hold, cleared confirmation timer, unloaded timer) wait for the component's own timeout constant plus `NO_SEND_MARGIN_MS` (100 ms), never 20 ms.

## Reproducing timing flakes locally

Pin Mocha and two busy loops to one core and lower Mocha's priority, keeping `--timeout 10000` so `helper.startServer()` in `"before all"` is not starved:

```bash
cd components
taskset -c 2 sh -c 'while :; do :; done' & b1=$!
taskset -c 2 sh -c 'while :; do :; done' & b2=$!
trap 'kill $b1 $b2 2>/dev/null || true; wait $b1 $b2 2>/dev/null || true' EXIT
taskset -c 2 nice -n 5 ./node_modules/.bin/mocha test/nhd-videowall-ui_spec.js --exit --timeout 10000
```

Three busy loops with `nice -n 19` starves `"before all"` startup and hides the real assertion races. With two busy loops and `nice -n 5`, Q27 reproduced 1/30 (videowall, including the CI line) and 0/30 (matrix) before the change, and 30/30 each after.
