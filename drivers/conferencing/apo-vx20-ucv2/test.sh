#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../../.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FLOW_SRC="$SCRIPT_DIR/apo-vx20-ucv2.json"

NR_CONTAINER="${NR_CONTAINER:-nrp-drv-apo-test}"
NR_PORT="${NR_PORT:-18894}"
NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-apo-data.XXXXXX")"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-apo-work.XXXXXX")"
export NR_CONTAINER NR_PORT NR_DATA
STARTED=0

cleanup() {
  set +e
  if [ "$STARTED" -eq 1 ]; then
    "$NR" sim stop all >/dev/null 2>&1 || true
    "$NR" stop >/dev/null 2>&1 || true
    ENGINE="${CONTAINER_ENGINE:-}"
    if [ -z "$ENGINE" ]; then
      if command -v podman >/dev/null 2>&1; then ENGINE="podman"; elif command -v docker >/dev/null 2>&1; then ENGINE="docker"; fi
    fi
    if [ -n "$ENGINE" ]; then
      "$ENGINE" rm -f "$NR_CONTAINER" >/dev/null 2>&1 || true
    fi
  fi
  rm -rf "$WORK_DIR" "$NR_DATA"
}
trap cleanup EXIT

python3 "$REPO_ROOT/tools/validate_flow.py" --driver "$FLOW_SRC"

"$NR" start >/dev/null
STARTED=1
"$NR" sim stop all >/dev/null 2>&1 || true
"$NR" sim start apo-vx20 >/dev/null

SIM_HOST="$(python3 -c 'import json,sys; print([s["host"] for s in json.loads(sys.argv[1]) if s["name"]=="apo-vx20"][0])' "$("$NR" sim list)")"

TMP_FLOW="$WORK_DIR/apo-vx20-sim.json"
python3 - "$FLOW_SRC" "$TMP_FLOW" "$SIM_HOST" <<'PY'
import json, sys
src, dst, host = sys.argv[1:4]
flow = json.load(open(src))
for n in flow:
    if n.get("type") == "tab":
        for e in n.get("env", []):
            if e.get("name") == "APO_IP":
                e["value"] = host
json.dump(flow, open(dst, "w"))
PY

"$NR" deploy "$TMP_FLOW" >/dev/null

wait_apo() {
  local expr="$1" tries=0 raw="" val=""
  while [ "$tries" -lt 25 ]; do
    raw="$(python3 -c '
import sys, urllib.request
try:
    with urllib.request.urlopen(sys.argv[1], timeout=3) as r:
        sys.stdout.write(r.read().decode("utf-8"))
except Exception:
    pass
' "http://127.0.0.1:${NR_PORT}/context/global/apo?store=default")"
    if [ -n "$raw" ]; then
      val="$(python3 -c '
import json, sys
d = json.loads(sys.argv[1])
v = json.loads(d["msg"]) if "msg" in d else d
print(json.dumps(v))
' "$raw" 2>/dev/null || true)"
      if [ -n "$val" ] && python3 -c 'import json,sys; g=json.loads(sys.argv[1]); sys.exit(0 if eval(sys.argv[2]) else 1)' "$val" "$expr" 2>/dev/null; then
        return 0
      fi
    fi
    sleep 1
    tries=$((tries + 1))
  done
  printf 'FAIL apo-vx20-ucv2: condition %s not met (last=%s)\n' "$expr" "$val" >&2
  exit 1
}

wait_apo 'g.get("online") is True and g.get("cameraMode") is not None'
printf 'PASS apo-vx20-ucv2 startup poll + online\n'

INJ_ID="$(python3 -c 'import json,sys; print([n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")=="Gallery"][0])' "$FLOW_SRC")"
python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/${INJ_ID}"

wait_apo 'g.get("cameraMode") == "INDIVIDUALS_GALLERY"'
printf 'PASS apo-vx20-ucv2 camera mode Gallery\n'
printf 'DRIVER TEST PASS: apo-vx20-ucv2\n'
