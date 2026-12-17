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
Own container and port, and a manifest directory holding only the lock-screen manifest (`runtime/nr panels` copies every non-`.panel.json` file in `<site>/panels`, and `components/examples/` also holds flows).
```bash
export NR_CONTAINER=nrp-verify-lock NR_PORT=18903 NR_DATA="$(mktemp -d /tmp/nr-lock-data.XXXXXX)"
M="$(mktemp -d /tmp/nr-lock-site.XXXXXX)"; mkdir "$M/panels"; cp components/examples/lock-screen.json "$M/panels/"
./runtime/nr start
python3 tools/validate_flow.py components/examples/lock-screen-example.json --panel components/examples/lock-screen.json   # 0 errors, 4 warnings
./runtime/nr panels "$M"; ./runtime/nr deploy components/examples/lock-screen-example.json; ./runtime/nr reset
press() { for k in "$@"; do ./runtime/nr press 1 "LOCK$k" 30 >/dev/null; done; sleep 0.3; }
press 1_K1 1_K2 1_K3 1_K4 1_ENTER; ./runtime/nr state        # lastPage P4
```
Sample PINs: Room 1 `1234` opens P4, Room 2 `5678` opens P5; keypad paths are `LOCK1_*` and `LOCK2_*`. Expected, read from `runtime/nr state`:
- Correct PIN: `lastPage` is `P4` (Room 1) or `P5` (Room 2), and `LOCK<n>_PIN` text1 is cleared. While typing, `LOCK<n>_PIN` text1 shows one `•` per digit.
- Three wrong PINs (`1111` + ENTER, after `reset`): `LOCK1_PIN` text2 shows `Wrong PIN, 2 left`, then `Wrong PIN, 1 left`, then `lastPage` is `P1` and the entry and message are cleared.
- Two keypads independent: type `12` on Room 1, then `5678` + ENTER on Room 2: `lastPage` is `P5`, `LOCK1_PIN` still shows `••`. Finish `34` + ENTER on Room 1: `lastPage` becomes `P4`. A wrong PIN on Room 2 changes only `LOCK2_PIN`.
Cleanup: `./runtime/nr stop; podman rm -f "$NR_CONTAINER"; rm -rf "$NR_DATA" "$M"`.

Component unit tests: `components/test/lock-screen_spec.js` (under `tests/check.sh`).

## Gotchas
- The lock screen PIN comes from the tab env vars `LOCK1_PIN` and `LOCK2_PIN`; PINs live in the flow file by design.
- The panel exposes no pageFlip button to P4 or P5, so only the flow can open them. `lastPage` in `runtime/nr state` is the page the flow last requested.
- `/panel-standin/` is a local stand-in, not a physical SYN-TP10-B touch panel.
- Always run `./runtime/nr reset` before a test sequence so prior feedback state does not mask a missing update.
