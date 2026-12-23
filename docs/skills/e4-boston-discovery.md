# Checking E4 Boston discovery

Q2 traced the seven items in the 2026-12-16 post-merge review against
`79e0377`. Use the [E4 flow](../../sites/e4-boston/flows/e4-boston.json)
and the `E4_ALIASES` fixture in [test.sh](../../sites/e4-boston/test.sh).
Run probes in a scratch container with all three device tabs pointed at simulators.
The physical CameraUSB rename stays with Q1.

## Reproduce the two discovery failures

1. **Aliases with spaces (review 1, Q5).** Add a sixth TX with alias
   `IN3-West Hall` to the five valid entries. Keeping both expected inputs
   prevents a count mismatch from masking the bug. Previously,
   `Collect hostname → alias` matched only a single token (`\S+`) and silently
   dropped the line, leaving `problems` empty. Fixing only collection is not
   enough: `Classify each alias` used `^(in|out|usb)(\d+)(?:-|$)/i`, which
   matches the `IN3-` prefix and would treat `IN3-West Hall` as a valid input.
   Capture the trimmed remainder (`(\S.*?)`) in `Collect hostname → alias` and
   forbid whitespace (`^(in|out|usb)(\d+)(?:-\S*)?$/i`) in
   `Classify each alias`, then confirm `DISC-SPACE` in `test.sh` asserts the
   hostname-specific problem, no `IN3` mapping, and intact valid endpoints.
   The same single-token/prefix pattern previously existed outside E4 Boston;
   Q10 tightened both the regular and combined `in<n>out<m>` regexes in
   `drivers/networkhd/nhd-ctl/nhd-ctl.json`,
   `sites/lock-demo/flows/lock-demo.json` (regenerated from `generate.py`
   at `2x5x0`), and `palette/node-red-setup-wizard/lib/nhd-probe.js`.
2. **No alias lines (review 2, Q6 — fixed on E4 Boston).** Before a fresh deploy, run
   `runtime/nr sim set nhd-ctl aliases '{}'`. Previously, the three-second trigger only
   throttled requests and only a reply started the 500 ms timer that finished collection,
   so after seven seconds `discovered` was empty and `problems` was absent (or stale).
   E4 now taps `Pace (2 msg/s)` (after pacing, before the wait can be starved by
   queued commands) through `Discovery command?` (`msg.topic == "NHD: config get name"`)
   -> `-> NHD Discover Sent` -> `NHD Discover Sent` -> `Clear discovered aliases`
   (`global.nhd.discovered = {}`) -> `Wait for alias lines (2.5s)`
   (`trigger`, `duration: 2500`, `extend: true`, `op1type: nul`, `op2type: pay`) ->
   `No alias lines?` (`switch` on
   `$count($keys($globalContext("nhd.discovered"))) = 0`) ->
   `Report no endpoints discovered` (`global.nhd.problems = ["no endpoints discovered"]`)
   -> `-> NHD Problems Changed`.
   Do **not** route the timeout through `Classify each alias`: that chain overwrites
   `global.nhd.endpoints` and `global.nhd.ids` with empty maps and emits synthetic
   count mismatches (`found 0 input(s)...`). Because the timeout also fires on
   periodic rediscovery (and redeploys keep in-memory context), wiping the map on an
   unanswered `config get name` violates the reply-derived state rule in `docs/agents/flow-work.md`.
   Reporting only `"no endpoints discovered"` keeps the last confirmed
   `endpoints`/`ids` intact on periodic rediscovery and leaves them unset on a true
   cold start; the next valid discovery replaces them from real replies and clears
   the problem.
   `Collect hostname → alias` also sends `msg.reset = true` via `Cancel no-reply timer`
   so the first alias line cancels the pending timer immediately. `Clear discovered aliases`
   also triggers `Cancel collection timer` (`msg.reset = true` ->
   `Wait until the lines stop (0.5s)`), and `Has alias lines?`
   (`$count($keys($globalContext("nhd.discovered"))) > 0`) guards `Classify each alias`.
   Together those close the back-to-back pacer race where two `config get name` commands
   leave `Pace (2 msg/s)` 500 ms apart (after the 3 s collapse window resets behind queued
   commands): the second discovery cannot leave the first discovery's 500 ms timer to
   classify `{}` and wipe confirmed `endpoints`/`ids`.
   When idle, a silent discovery fires at ~3.0 s after deploy (`0.5 s` startup delay +
   `2.5 s`) and completes inside the 3 s collapse window.
   `DISC-PERIODIC-SILENT` / `DISC-PERIODIC-CLEAR`, `DISC-BACK-TO-BACK`, and
   `DISC-EMPTY` / `DISC-EMPTY-CLEAR` in `test.sh` verify unanswered periodic rediscovery,
   back-to-back paced discoveries (first answered, second silent), and silent startup
   deploy (all keep the confirmed map and clear after restoring `E4_ALIASES`).
   Q10 ported this silent-discovery flow and the split JSONata rules into
   `drivers/networkhd/nhd-ctl/nhd-ctl.json` (keeping combined TRX alias
   support in `Classify each alias` across 9 named rules, each <= 200 chars)
   and regenerated `sites/lock-demo/flows/lock-demo.json`'s `drv_nhd_tab`.

## Editing tips

- Keep `ensure_ascii=True` when rewriting `sites/e4-boston/flows/e4-boston.json`,
  `drivers/networkhd/nhd-ctl/nhd-ctl.json`, or `sites/lock-demo/flows/lock-demo.json`
  from Python so existing `\u2192` and `\u2019` escapes on untouched nodes do not churn the diff.
- When regenerating `sites/lock-demo/flows/lock-demo.json`'s `drv_nhd_tab` with
  `drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 5 --usb 0`, preserve both
  `drv_nhd_tab.env` and cross-tab `links` on `drv_nhd_tab` nodes referencing other tabs
  (`drv_nhd_034`, `drv_nhd_043`, `drv_nhd_059`, `drv_nhd_064`, `drv_nhd_vw_p_state_out`).
- In `drivers/networkhd/nhd-ctl/test.sh`, test watchdog reply-silence timeout
  (`TIMEOUT_MS=3000`, `offline – no reply 3 s`) against a Node.js TCP server started
  inside `$NR_CONTAINER` on `127.0.0.1` port `0` so it is reachable inside the container
  network namespace on both podman and docker. After restarting the `nhd-ctl` simulator,
  re-seed `all`/`video`/`audio`/`usb`/`sinkpower`/`cec`/`videowall` as well as `aliases`
  (`seed_nhd_state`), or `matrix ... get` returns bare RX names that fall into `NHD unparsed / errors`.

## Split discovery change rules (Q7)

`Classify each alias` (`e4d8803172172405`) and `Compare counts with NHD_INPUTS / NHD_OUTPUTS` (`e4d16f285e2414bd`) are split into short named `change` rules (<200 characters each) within the same node IDs:

- **Classify each alias:** `discoveredEntries` -> `aliasMatches` (whitespace-forbidding `IN`/`OUT`/`USB` regex) -> `hostMatches` (allows versioned hostnames like `TXv2`/`RXv2`) -> `roleItems` -> `items`. Wrap `$each(...)` and array mappings in `[...]` so 0 entries yields `[]` and 1 entry stays an array instead of collapsing to a single object.
- **Compare counts:** `inFound`, `inEnv`, `inWant`, `pIn`, then `outFound`, `outEnv`, `outWant`, `pOut`, then `pCount` (`[pIn, pOut]`). Check `$exists(inWant)` / `$exists(outWant)` rather than truthiness so `"0"` is treated as a valid count, while blank, whitespace, or non-numeric env vars report `NHD_INPUTS is not set` / `NHD_OUTPUTS is not set`. When a count matches, the `pIn` / `pOut` rule evaluates to `undefined` and `[pIn, pOut]` omits it.

To verify blank count guards in a scratch container, deploy a temporary copy of `e4-boston.json` with `NHD_INPUTS` set to `""` and `NHD_OUTPUTS` set to `"   "` (or `"abc"`) with `type: "str"` (or removed entirely), run discovery, and confirm `global.nhd.problems` contains `"NHD_INPUTS is not set"` and `"NHD_OUTPUTS is not set"` without JSONata errors. Leaving `type: "num"` with a blank value causes Node-RED to evaluate it as `0` before JSONata runs.

## Other review items

| Review | Finding | Disposition |
| --- | --- | --- |
| 3 | The JSONata expressions in `Classify each alias` and `Compare counts with NHD_INPUTS / NHD_OUTPUTS` measured 513 (510 before Q5) and 618 characters. Split into named change rules under 200 characters each, preserving versioned hostnames and blank-count handling from `fe3202d`. | Q7 (done) |
| 4 | In Node-RED 4.0.9, two three-command polls over the same TCP connection, more than three seconds apart, produced no extra `config get name`. The `sit` write path in `31-tcpin.js` emits green on connection, and subsequent writes reuse the socket. | No extra gate needed |
| 5 | Discovery tests read `global.nhd.problems`. `test.sh` now also observes the `NHD problems` node status through Node-RED's `/comms` WebSocket (`red` `<n> problem(s)` and `green` `endpoints ok`). | Q8 |
| 6 | `c669619` added filtered video and USB replies and a Mocha test. Since `48229de`, EC-HOME waits for the simulator poll to confirm the second route. Its remaining injected lines set up the partial and cleared states. | Covered |
| 7 | The [simulator command table](../../palette/node-red-device-sim/README.md#nr-sim-usage) and API row now state explicitly that `nr sim set` changes in-memory test data only (not saved profiles, `running.json`, flows, or hardware) and replaces the whole top-level key without merging—so pass the complete `aliases` map when testing, since omitted entries disappear until `sim set`, `sim reset`, or restart. | Q9 (done) |

## Observing node status over `/comms`

Node-RED 4.0.9 publishes node statuses over the unauthenticated admin WebSocket `ws://127.0.0.1:<NR_PORT>/comms`:

- Send a loopback `Host: 127.0.0.1:<NR_PORT>` header; `runtime/settings.js` rejects non-loopback `Host` headers.
- After upgrading, send `{"subscribe":"status/<node-id>"}`. Node-RED (`runtime/lib/api/comms.js`) immediately replays the retained status and delivers live updates in JSON arrays of `{"topic":"status/<node-id>","data":{"text":"...","fill":"...","shape":"..."}}` (batched every 50 ms in `editor-api/lib/editor/comms.js`).
- The RFC 6455 `Sec-WebSocket-Accept` GUID is `258EAFA5-E914-47DA-95CA-C5AB0DC85B11`.
- `nhd_status_wait` in `sites/e4-boston/test.sh` uses a minimal Python stdlib WebSocket client (no extra host dependency) and looks up the `NHD problems` debug node ID dynamically from `sites/e4-boston/flows/e4-boston.json`.
- `Summarise problems` reports the full `global.nhd.problems` length, so invalid discovery fixtures that drop or mis-classify endpoints also include cascading gap and count-mismatch entries: `DISC-MISMATCH` reports `4 problem(s)` (2 mismatches + 2 counts), `DISC-UNREC` reports `3 problem(s)` (2 unrecognised + 1 count), `DISC-TRX` reports `2 problem(s)` (extra `IN3`/`OUT3`), and `DISC-UNKNOWN` reports `4 problem(s)` (`IN1` unrecognised + `IN1` gap + count mismatch + `no alias for IN1`).
