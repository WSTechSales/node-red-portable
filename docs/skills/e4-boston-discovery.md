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
   The same single-token/prefix pattern still exists outside E4 Boston in
   `drivers/networkhd/nhd-ctl/nhd-ctl.json`, `sites/lock-demo/flows/lock-demo.json`,
   and `palette/node-red-setup-wizard/lib/nhd-probe.js` (also check the
   combined `in<n>out<m>` regex in the first two and in `nhd-probe.js`).
2. **No alias lines (review 2, Q6).** Before a fresh deploy, run
   `runtime/nr sim set nhd-ctl aliases '{}'`. After seven seconds the simulator
   had received `config get name`, yet `discovered` was empty and `problems`
   was absent. The three-second trigger throttles requests. Only a reply
   starts the 500 ms timer that finishes collection. Test recovery by restoring
   the full fixture and firing Discover again.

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
| 5 | Discovery tests read `global.nhd.problems`. Also observe the `NHD problems` node itself for red `<n> problem(s)` and green `endpoints ok` after recovery. | Q8 |
| 6 | `c669619` added filtered video and USB replies and a Mocha test. Since `48229de`, EC-HOME waits for the simulator poll to confirm the second route. Its remaining injected lines set up the partial and cleared states. | Covered |
| 7 | The [simulator command table](../../palette/node-red-device-sim/README.md#nr-sim-usage) documents whole-key replacement. Make the test-only scope explicit so callers know to supply the complete alias fixture. | Q9 |
