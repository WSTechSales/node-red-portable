# Stand-in Touch Panel Interaction

## Sub-features
- Loading site panel manifests (`runtime/nr panels sites/<site>`)
- Button press / release / slide events (`runtime/nr press`, `runtime/nr event`)
- Panel feedback inspection (`runtime/nr state`, `/panel-standin/`)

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

## Gotchas
- `/panel-standin/` is a local stand-in, not a physical SYN-TP10-B touch panel.
- Always run `./runtime/nr reset` before a test sequence so prior feedback state does not mask a missing update.
