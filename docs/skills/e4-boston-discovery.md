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

## Other review items

| Review | Finding | Disposition |
| --- | --- | --- |
| 3 | The JSONata expressions in `Classify each alias` and `Compare counts with NHD_INPUTS / NHD_OUTPUTS` measured 510 and 618 characters. Preserve the versioned hostnames and blank-count handling from `fe3202d` when splitting them. | Q7 |
| 4 | In Node-RED 4.0.9, two three-command polls over the same TCP connection, more than three seconds apart, produced no extra `config get name`. The `sit` write path in `31-tcpin.js` emits green on connection, and subsequent writes reuse the socket. | No extra gate needed |
| 5 | Discovery tests read `global.nhd.problems`. Also observe the `NHD problems` node itself for red `<n> problem(s)` and green `endpoints ok` after recovery. | Q8 |
| 6 | `c669619` added filtered video and USB replies and a Mocha test. Since `48229de`, EC-HOME waits for the simulator poll to confirm the second route. Its remaining injected lines set up the partial and cleared states. | Covered |
| 7 | The [simulator command table](../../palette/node-red-device-sim/README.md#nr-sim-usage) documents whole-key replacement. Make the test-only scope explicit so callers know to supply the complete alias fixture. | Q9 |
