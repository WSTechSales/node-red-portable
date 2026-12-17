#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../../.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FLOW_SRC="$SCRIPT_DIR/nhd-ctl.json"

NR_CONTAINER="${NR_CONTAINER:-nrp-drv-nhd-test}"
NR_PORT="${NR_PORT:-18893}"
NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-nhd-data.XXXXXX")"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-drv-nhd-work.XXXXXX")"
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
"$NR" sim start nhd-ctl >/dev/null

# Seed standard IN1/IN2/OUT1/OUT2/USB1 aliases
"$NR" sim set nhd-ctl aliases '{"NHD-510-TX-00000001":"IN1-PRESENT","NHD-500-TXv2-00000002":"IN2-COLLAB","NHD-500-RXv2-00000003":"OUT1-MAIN","NHD-500-RXv2-00000004":"OUT2-COLLAB","NHD-USB-TRX-00000005":"USB1-Camera"}' >/dev/null
"$NR" sim set nhd-ctl all '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","USB1-Camera":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl audio '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl sinkpower '{"OUT1-MAIN":"off","OUT2-COLLAB":"off"}' >/dev/null
"$NR" sim set nhd-ctl cec '{"OUT1-MAIN":"standby","OUT2-COLLAB":"standby"}' >/dev/null

SIM_HOST="$(python3 -c 'import json,sys; print([s["host"] for s in json.loads(sys.argv[1]) if s["name"]=="nhd-ctl"][0])' "$("$NR" sim list)")"

TMP_FLOW="$WORK_DIR/nhd-ctl-sim.json"
python3 - "$FLOW_SRC" "$TMP_FLOW" "$SIM_HOST" <<'PY'
import json, sys
src, dst, host = sys.argv[1:4]
flow = json.load(open(src))
for n in flow:
    if n.get("type") == "tab":
        for e in n.get("env", []):
            if e.get("name") == "NHD_IP":
                e["value"] = host
json.dump(flow, open(dst, "w"))
PY

"$NR" deploy "$TMP_FLOW" >/dev/null

wait_nhd() {
  local expr="$1" tries=0 raw="" val=""
  while [ "$tries" -lt 20 ]; do
    raw="$(python3 -c '
import sys, urllib.request
try:
    with urllib.request.urlopen(sys.argv[1], timeout=3) as r:
        sys.stdout.write(r.read().decode("utf-8"))
except Exception:
    pass
' "http://127.0.0.1:${NR_PORT}/context/global/nhd?store=default")"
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
  printf 'FAIL nhd-ctl: condition %s not met (last=%s)\n' "$expr" "$val" >&2
  exit 1
}

fire_inject() {
  local name="$1" inj_id=""
  inj_id="$(python3 -c 'import json,sys; print([n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")==sys.argv[2]][0])' "$FLOW_SRC" "$name")"
  python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/${inj_id}"
}

# 1. Discovery + startup nested routes poll
wait_nhd 'g.get("online") is True and g.get("endpoints",{}).get("inputs",{}).get("1") == "IN1-PRESENT" and g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("routes",{}).get("audio",{}).get("out1") == "null" and g.get("routes",{}).get("usb",{}).get("usb1") == "null"'
printf 'PASS nhd-ctl discovery + nested startup poll\n'

# 2. Multi-output All-Media route
fire_inject "Route IN1 → OUT1+OUT2"
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in1" and g.get("routes",{}).get("video",{}).get("out2") == "in1" and g.get("routes",{}).get("audio",{}).get("out1") == "in1" and g.get("routes",{}).get("audio",{}).get("out2") == "in1"'
printf 'PASS nhd-ctl multi-output route IN1 -> OUT1+OUT2\n'

# 3. Audio breakaway route (video stays in1, audio switches to in2)
fire_inject "Route Audio IN2 → OUT1"
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in1" and g.get("routes",{}).get("audio",{}).get("out1") == "in2"'
printf 'PASS nhd-ctl audio breakaway IN2 -> OUT1\n'

# 4. Audio breakaway clear (video stays in1, audio clears to null)
fire_inject "Clear Audio OUT1"
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in1" and g.get("routes",{}).get("audio",{}).get("out1") == "null"'
printf 'PASS nhd-ctl clear audio OUT1\n'

# 5. USB route and USB clear
fire_inject "USB1 → IN1"
wait_nhd 'g.get("routes",{}).get("usb",{}).get("usb1") == "in1"'
fire_inject "Clear USB1"
wait_nhd 'g.get("routes",{}).get("usb",{}).get("usb1") == "null"'
printf 'PASS nhd-ctl USB route + clear\n'

# 6. Sink power on/off
fire_inject "Sink power on OUT1"
wait_nhd 'g.get("sinkPower",{}).get("out1") == "on"'
fire_inject "Sink power off OUT1"
wait_nhd 'g.get("sinkPower",{}).get("out1") == "off"'
printf 'PASS nhd-ctl sinkpower on/off\n'

# 7. Analog volume up + mute/unmute
fire_inject "OUT1 Analog Vol Up"
fire_inject "OUT1 Analog Mute"
wait_nhd 'g.get("audioMute",{}).get("out1") is True'
fire_inject "OUT1 Analog Unmute"
wait_nhd 'g.get("audioMute",{}).get("out1") is False'
SHOW="$("$NR" sim show nhd-ctl)"
python3 -c '
import json, sys
log = json.loads(sys.argv[1]).get("log", [])
assert any(e.get("dir") == "in" and e.get("text") == "config set device audio volume up analog OUT1-MAIN" for e in log), "missing volume up cmd"
' "$SHOW"
printf 'PASS nhd-ctl analog volume up + mute/unmute\n'
printf 'DRIVER TEST PASS: nhd-ctl\n'
