# Stand-in Touch Panel Interaction

## Sub-features
- Loading site panel manifests (`runtime/nr panels sites/<site>`)
- Button press / release / slide events (`runtime/nr press`, `runtime/nr event`)
- Panel feedback inspection (`runtime/nr state`, `/panel-standin/`)
- Lock screen component (`components/lock-screen.json`, example flow `components/examples/lock-screen-example.json`, docs in `components/README.md`)

## How to get to it (user POV)
A user opens `http://127.0.0.1:${NR_PORT}/panel-standin/` in a browser (or drives it via `runtime/nr press`), taps a button, and observes button/slider/text feedback update.

## Driving it with runtime/nr
```bash
./runtime/nr panels sites/<site>
./runtime/nr reset
./runtime/nr press 1 BTN1-1 100
./runtime/nr state
```
Observable end state: `runtime/nr state` shows the expected `ui feedback` values for `TPID` and `PATH`, and `curl -fsS http://127.0.0.1:${NR_PORT}/panel-standin/` serves the panel UI.

## Lock screen scenario
Lock screen 2.0.0. Own container and port, and a manifest directory holding only the lock-screen manifest (`runtime/nr panels` copies every non-`.panel.json` file in `<site>/panels`, and `components/examples/` also holds flows).
```bash
export NR_CONTAINER=nrp-verify-lock NR_PORT=18903 NR_DATA="$(mktemp -d /tmp/nr-lock-data.XXXXXX)"
M="$(mktemp -d /tmp/nr-lock-site.XXXXXX)"; mkdir "$M/panels"; cp components/examples/lock-screen.json "$M/panels/"
./runtime/nr start
python3 tools/validate_flow.py components/examples/lock-screen-example.json --panel components/examples/lock-screen.json   # 0 errors, 6 warnings
./runtime/nr panels "$M"; ./runtime/nr deploy components/examples/lock-screen-example.json; ./runtime/nr reset
k() { local n=$1; shift; for x in "$@"; do ./runtime/nr press 1 "LOCK${n}_K$x" 30 >/dev/null; sleep 0.08; done; sleep 0.4; }
k 1 1 2 3 4; ./runtime/nr state        # lastPage P2
```
`nr press` returns once Push is sent and schedules Release after `HOLD_MS`; sleep past the hold (for example 1.2 s after an 800 ms press) before the next press or read, or later keys land while the button is still held.

Example pages: home keypad P1 (`LOCK1_*`, PIN `1234`) opens P2 Menu; called keypad P3 (`LOCK2_*`, PIN `5678`) opens P4 Room 2 and returns to P2. Expected, read from `runtime/nr state` (`LOCK<n>_PIN` text1 and status):
- Entry: one `•` per digit; digit four submits. Correct PIN: `lastPage` P2 (home) or P4 (called), display back to `Enter PIN`.
- Delete: tap (`press … LOCK1_DEL 30`) removes one digit; hold (`press … LOCK1_DEL 800`, then wait) clears to `Enter PIN`.
- Back and Relock: `LOCK2_BACK` after a partial entry gives `lastPage` P2 and `Enter PIN`; `LOCK1_RELOCK` gives P1, `LOCK2_RELOCK` gives P2.
- Strikes and lockout: three wrong PINs show `Wrong PIN, 2 left`, `Wrong PIN, 1 left` (status 2), then `Too many tries, wait 30 s` counting down; keys are ignored. Home stays put; called sends P2. After 30 s the display is `Enter PIN` and the right PIN opens the page.
- Idle clear: a partial entry returns to `Enter PIN` after 20 s.
- Two keypads independent: `12` on keypad 1, then `5678` on keypad 2 gives P4 while `LOCK1_PIN` still shows `••`; lockout on one does not affect the other.
- `sites/lock-demo` (manifest `sites/lock-demo/panels/lock-demo.json`): `12` + `LOCK1_BACK` gives P1, `1234` gives P3, `LOCK1_RELOCK` gives P1, three wrong PINs lock out on P1.
Cleanup: `./runtime/nr stop; podman rm -f "$NR_CONTAINER"; rm -rf "$NR_DATA" "$M"`.

Component unit tests: `components/test/lock-screen_spec.js` (under `tests/check.sh`). Exhaustive transition checks: `verify-lock-screen-formal`.

## Gotchas
- The lock screen PIN comes from the tab env vars `LOCK1_PIN` and `LOCK2_PIN`; PINs live in the flow file by design.
- The panel has no Local page flip into P2 (from P1) or P4, so only the flow can open them (ADR 0015). `lastPage` in `runtime/nr state` is the page the flow last requested.
- `/panel-standin/` is a local stand-in, not a physical SYN-TP10-B touch panel.
- Always run `./runtime/nr reset` before a test sequence so prior feedback state does not mask a missing update.
