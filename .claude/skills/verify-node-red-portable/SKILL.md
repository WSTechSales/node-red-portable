---
name: verify-node-red-portable
description: "Verify node-red-portable end-to-end: launch an isolated Node-RED container, run doctor checks, validate/deploy flows, drive the /panel-standin/ UI (including the lock screen), the /setup-wizard/, in-container device simulators, driver tests and panel build, capture evidence, and clean up. Use when proving flow changes, runtime/nr changes, or palette/simulator changes."
disable-model-invocation: true
---

# Verify node-red-portable

Scripted end-to-end verification for `node-red-portable` (Node-RED 4.0.9 container + `/panel-standin/` touch panel UI + in-container device simulators + `tools/validate_flow.py`).

Every command below runs from the `Projects/node-red-portable` root unless noted otherwise.

## Isolation rules

- **Always** isolate verification runs with `NR_CONTAINER`, `NR_PORT`, and a temporary `NR_DATA` directory so you never overwrite the user's `runtime/data/` or running `node-red-portable` container.
- Never run two verification instances against the same `NR_CONTAINER` or `NR_PORT`.
- `tests/verify.sh` already enforces isolation (`NR_CONTAINER=node-red-portable-verify`, default `NR_PORT=18890`, fresh `mktemp -d` `NR_DATA`).

## 1. Launch

For the full isolated end-to-end suite (recommended baseline), run:

```bash
bash tests/verify.sh --force
```

To launch an isolated instance manually for custom flow/site testing:

```bash
export NR_CONTAINER="node-red-portable-manual-verify"
export NR_PORT=18891
export NR_DATA="$(mktemp -d /tmp/nr-manual-data.XXXXXX)"
mkdir -p "$NR_DATA/panels"
./runtime/nr start
```

Ready means `./runtime/nr start` exits `0` and `http://127.0.0.1:${NR_PORT}/settings` returns valid JSON. If testing a site with panel manifests, load them before driving:

```bash
./runtime/nr panels sites/<site-name>
```

## 2. Doctor

Run this read-only check before driving (and if anything looks off):

```bash
./runtime/nr status
curl -fsS --connect-timeout 2 --max-time 2 "http://127.0.0.1:${NR_PORT}/settings" >/dev/null
curl -fsS --connect-timeout 2 --max-time 2 "http://127.0.0.1:${NR_PORT}/panel-standin/" >/dev/null
```

Confirm:
- `Container: ${NR_CONTAINER} (running ...)` is shown.
- `/settings` returns HTTP 200 JSON.
- `/panel-standin/` returns HTTP 200 HTML.

## 3. Drive

1. **Validate the flow first** (static check):
   ```bash
   python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json
   # Or for a standalone Control driver:
   python3 tools/validate_flow.py --driver drivers/<category>/<model>/<model>.json
   ```
2. **Control driver simulator harnesses & panel sources:**
   ```bash
   just driver-test <model>           # runs drivers/*/<model>/test.sh in an isolated container
   just driver-test-all               # runs every driver simulator harness
   just nhd-deploy 2 5 0 <ip> true    # generates & deploys a sized single-tab NHD flow
   ./runtime/nr panel build <site>    # validates & builds .wtp (or .preview.wtp) + manifest
   ./runtime/nr panel import <file.wtp> <site>
   ```
3. **Start device simulator(s)** if testing without physical hardware:
   ```bash
   ./runtime/nr sim profiles
   ./runtime/nr sim start <profile> <sim-name>
   ```
4. **Deploy the flow**:
   ```bash
   ./runtime/nr deploy sites/<site>/flows/<name>.json
   ```
5. **Drive the touch panel** (real user path via `/panel-standin/` API or `runtime/nr`):
   ```bash
   ./runtime/nr reset
   ./runtime/nr press <TPID> <PATH> [HOLD_MS]
   # Or explicit push/release/slide events:
   ./runtime/nr event <TPID> <PATH> Push
   ./runtime/nr event <TPID> <PATH> Release
   ```

## 4. Evidence

Capture both the **action** and the **resulting state** (panel feedback + simulator/device side effects):

```bash
EVIDENCE_DIR="tests/evidence/manual-$(date +%Y%m%d-%H%M%S)"
mkdir -p "$EVIDENCE_DIR"
./runtime/nr state > "$EVIDENCE_DIR/panel-state.json"
./runtime/nr sim show <sim-name> > "$EVIDENCE_DIR/sim-state.txt"
./runtime/nr logs > "$EVIDENCE_DIR/container.log"
```

Proof standards:
- Exercise the real user path (`/panel-standin/` or `runtime/nr press`/`event`), never internal Node-RED context setters.
- Verify both visible panel feedback (`runtime/nr state`) and device-side effects (`runtime/nr sim show <name>`).
- Do not delete `tests/evidence/` during cleanup; evidence must survive teardown.

## 5. Cleanup

Stop only the container and simulators you started, and remove only your temporary `NR_DATA`:

```bash
./runtime/nr sim stop all || true
./runtime/nr stop || true
podman rm -f "$NR_CONTAINER" 2>/dev/null || docker rm -f "$NR_CONTAINER" 2>/dev/null || true
rm -rf "$NR_DATA"
```

Never kill processes by broad name (`pkill node` or `pkill podman`).

## Feature Map

See [features/README.md](features/README.md) for the mapped user-facing features and per-feature verification recipes.
