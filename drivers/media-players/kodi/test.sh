#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../../.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FLOW_SRC="$SCRIPT_DIR/kodi.json"

NR_CONTAINER="${NR_CONTAINER:-nrp-drv-kodi-test}"
NR_PORT="${NR_PORT:-18895}"
NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-kodi-data.XXXXXX")"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-kodi-work.XXXXXX")"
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
"$NR" sim start kodi >/dev/null

SIM_INFO="$("$NR" sim list)"
SIM_HOST="$(python3 -c 'import json,sys; print([s["host"] for s in json.loads(sys.argv[1]) if s["name"]=="kodi"][0])' "$SIM_INFO")"
SIM_PORT="$(python3 -c 'import json,sys; print([s["port"] for s in json.loads(sys.argv[1]) if s["name"]=="kodi"][0])' "$SIM_INFO")"

TMP_FLOW="$WORK_DIR/kodi-sim.json"
python3 - "$FLOW_SRC" "$TMP_FLOW" "ws://${SIM_HOST}:${SIM_PORT}/jsonrpc" <<'PY'
import json, sys
src, dst, url = sys.argv[1:4]
flow = json.load(open(src))
for n in flow:
    if n.get("type") == "tab":
        for e in n.get("env", []):
            if e.get("name") == "KODI_URL":
                e["value"] = url
json.dump(flow, open(dst, "w"))
PY

"$NR" deploy "$TMP_FLOW" >/dev/null

wait_kodi() {
  local expr="$1" tries=0 raw="" val=""
  while [ "$tries" -lt 20 ]; do
    raw="$(python3 -c '
import sys, urllib.request
try:
    with urllib.request.urlopen(sys.argv[1], timeout=3) as r:
        sys.stdout.write(r.read().decode("utf-8"))
except Exception:
    pass
' "http://127.0.0.1:${NR_PORT}/context/global/kodi?store=default")"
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
  printf 'FAIL kodi: condition %s not met (last=%s)\n' "$expr" "$val" >&2
  exit 1
}

wait_kodi 'g.get("online") is True and g.get("volume") is not None'
printf 'PASS kodi startup poll + online\n'

INJ_ID="$(python3 -c 'import json,sys; print([n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")=="Play Test File"][0])' "$FLOW_SRC")"
python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/${INJ_ID}"

sleep 2
SHOW="$("$NR" sim show kodi)"
python3 -c '
import json, sys
log = json.loads(sys.argv[1]).get("log", [])
found = any(e.get("dir") == "in" and "Player.Open" in str(e.get("text", "")) for e in log)
sys.exit(0 if found else 1)
' "$SHOW"
printf 'PASS kodi Player.Open\n'
printf 'DRIVER TEST PASS: kodi\n'
