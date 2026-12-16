# Isolated E2E Verification Suite

## Sub-features
- Isolated container lifecycle (`node-red-portable-verify` on port `18890`)
- Automated `Launch -> Doctor (before) -> Drive -> Evidence -> Doctor (after) + Cleanup`
- Compressed evidence archive in `tests/evidence/`

## How to get to it (user POV)
An engineer runs `bash tests/verify.sh` to prove the container runtime, panel stand-in, and fixture flow work end-to-end without affecting their working `runtime/data/`.

## Driving it with tests/verify.sh
```bash
bash tests/verify.sh --force
```
Observable end state: stdout ends with `VERIFY PASS` and prints `Send this file back: tests/evidence/<archive>.tar.gz` (or `.zip`), which remains on disk after container cleanup.

## Gotchas
- If a previous `node-red-portable-verify` container is still running, `tests/verify.sh` fails unless `--force` is passed.
- Uses `tests/fixtures/verify-flow.json` as its baseline fixture.
