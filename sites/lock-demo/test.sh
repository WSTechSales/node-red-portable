#!/usr/bin/env bash
set -euo pipefail

# HOLD: bash 3.2-portable harness; avoids associative arrays, mapfile, and bash 4+ parameter case ops.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FLOW_SRC="$SCRIPT_DIR/flows/lock-demo.json"
PANEL_SRC="$SCRIPT_DIR/panels/lock-demo.panel.json"

KEEP=0
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) KEEP=1; shift ;;
    -h|--help)
      printf 'Usage: %s [--keep]\n' "$0"
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n' "$1" >&2
      exit 1
      ;;
  esac
done

NR_CONTAINER="${NR_CONTAINER:-nrp-lock-test}"
NR_PORT="${NR_PORT:-18894}"
SIM_NAME="lock-nhd"
SIM_HOST="127.0.0.14"
OWN_NR_DATA=0
if [ -z "${NR_DATA:-}" ]; then
  NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-lock-test-data.XXXXXX")"
  OWN_NR_DATA=1
fi
export NR_CONTAINER NR_PORT NR_DATA

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-lock-test-work.XXXXXX")"
PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
STARTED=0
ENGINE=""
if [ -n "${CONTAINER_ENGINE:-}" ]; then
  ENGINE="$CONTAINER_ENGINE"
elif command -v podman >/dev/null 2>&1; then
  ENGINE="podman"
elif command -v docker >/dev/null 2>&1; then
  ENGINE="docker"
fi

pass_f() {
  PASS_COUNT=$((PASS_COUNT + 1))
  printf 'PASS %s %s\n' "$1" "$2"
}

fail_f() {
  FAIL_COUNT=$((FAIL_COUNT + 1))
  printf 'FAIL %s %s: expected %s got %s\n' "$1" "$2" "$3" "$4"
}

skip_f() {
  SKIP_COUNT=$((SKIP_COUNT + 1))
  printf 'SKIP %s %s\n' "$1" "$2"
}

cleanup() {
  set +e
  if [ "$KEEP" -eq 0 ] && [ "$STARTED" -eq 1 ]; then
    "$NR" sim stop all >/dev/null 2>&1 || true
    "$NR" stop >/dev/null 2>&1 || true
    # nr stop leaves the stopped container behind; remove only the one this run started.
    if [ -n "$ENGINE" ]; then
      "$ENGINE" rm -f "$NR_CONTAINER" >/dev/null 2>&1 || true
    fi
  fi
  if [ "$KEEP" -eq 0 ]; then
    rm -rf "$WORK_DIR"
    if [ "$OWN_NR_DATA" -eq 1 ]; then
      rm -rf "$NR_DATA"
    fi
  fi
}
trap cleanup EXIT

http_get() {
  python3 -c '
import sys, urllib.request
try:
    with urllib.request.urlopen(sys.argv[1], timeout=5) as r:
        sys.stdout.write(r.read().decode("utf-8"))
except Exception as e:
    sys.stderr.write(str(e))
    sys.exit(1)
' "$1"
}

wait_for_ready() {
  local tries=0
  while [ "$tries" -lt 60 ]; do
    if http_get "http://127.0.0.1:${NR_PORT}/settings" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
    tries=$((tries + 1))
  done
  printf 'Error: Node-RED failed to respond on port %s\n' "$NR_PORT" >&2
  exit 1
}

get_global_json() {
  http_get "http://127.0.0.1:${NR_PORT}/context/global/$1?store=default" 2>/dev/null || \
    http_get "http://127.0.0.1:${NR_PORT}/context/global/$1" 2>/dev/null || return 1
}

parse_global_val() {
  python3 -c '
import json, sys
raw = json.loads(sys.argv[1])
if "msg" in raw:
    val = json.loads(raw["msg"])
else:
    first = next(iter(raw.values()), {})
    val = json.loads(first["msg"]) if isinstance(first, dict) and "msg" in first else first
print(json.dumps(val))
' "$1"
}

nhd_wait() {
  local pred="$1" timeout_s="${2:-10}"
  local deadline=$((SECONDS + timeout_s)) g="{}"
  while [ "$SECONDS" -le "$deadline" ]; do
    g="$(parse_global_val "$(get_global_json nhd)" 2>/dev/null)" || g="{}"
    if python3 -c 'import json,sys; g=json.loads(sys.argv[1]); sys.exit(0 if eval(sys.argv[2]) else 1)' "$g" "$pred" 2>/dev/null; then
      return 0
    fi
    sleep 0.5
  done
  printf '%s' "$g"
  return 1
}

sim_snapshot() {
  "$NR" sim show "$SIM_NAME" > "$1"
}

# Extract log lines added between two `nr sim show` snapshots using suffix/prefix overlap on (t, dir, text).
sim_delta_in() {
  python3 -c '
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
overlap = 0
max_k = min(len(before), len(after))
for k in range(max_k, 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
lines = [e[2] for e in after[overlap:] if e[1] == "in"]
print(json.dumps(lines))
' "$1" "$2"
}

wait_sim_cmds() {
  local before="$1" timeout_s="$2" expected_json="$3"
  local after="$WORK_DIR/after-${SIM_NAME}.json"
  local deadline=$((SECONDS + timeout_s))
  local delta=""
  while [ "$SECONDS" -le "$deadline" ]; do
    "$NR" sim show "$SIM_NAME" > "$after" 2>/dev/null || true
    delta="$(sim_delta_in "$before" "$after")"
    if python3 -c '
import json, sys
got = json.loads(sys.argv[1])
exp = json.loads(sys.argv[2])
idx = 0
for item in got:
    if idx < len(exp) and item.strip() == exp[idx]:
        idx += 1
sys.exit(0 if idx == len(exp) else 1)
' "$delta" "$expected_json"; then
      printf '%s' "$delta"
      return 0
    fi
    sleep 0.3
  done
  printf '%s' "$delta"
  return 1
}

# Wait until Python predicate PRED (using dict p = state.panels["1"] and b = p.get("buttons", {})) is true.
# Retries failed `nr state` reads rather than substituting an empty object.
panel_wait() {
  local pred="$1" timeout_s="${2:-6}"
  local deadline=$((SECONDS + timeout_s)) raw="" last_err=""
  while [ "$SECONDS" -le "$deadline" ]; do
    if raw="$("$NR" state 2>&1)"; then
      if python3 -c '
import json, sys
state = json.loads(sys.argv[1])
if not isinstance(state, dict) or not isinstance(state.get("panels"), dict):
    sys.exit(1)
p = state["panels"].get("1", {})
b = p.get("buttons", {})
sys.exit(0 if eval(sys.argv[2]) else 1)
' "$raw" "$pred" 2>/dev/null; then
        return 0
      fi
      last_err=""
    else
      last_err="$raw"
    fi
    sleep 0.3
  done
  if [ -n "$last_err" ]; then
    printf '{"error":%s}' "$(python3 -c 'import json,sys; print(json.dumps(sys.argv[1]))' "$last_err")"
  else
    printf '%s' "$raw"
  fi
  return 1
}

summarize_panel() {
  python3 -c '
import json, sys
raw = sys.argv[1].strip()
if not raw:
    print("ok")
    sys.exit(0)
try:
    data = json.loads(raw)
except Exception:
    print(raw)
    sys.exit(0)
if "error" in data and "panels" not in data:
    print(json.dumps(data))
    sys.exit(0)
p = data.get("panels", {}).get("1", {})
b = p.get("buttons", {})
keys = ("LOCK1_PIN", "NHD_IN1", "NHD_IN2", "NHD_OUT1", "NHD_VW_W1", "NHD_VW_W2", "NHD_VW_SC1", "NHD_VW_SC2", "NHD_VW_IN1", "NHD_VW_IN2", "NHD_VW_TG1")
summary = {k: b[k] for k in keys if k in b}
print(json.dumps({"lastPage": p.get("lastPage"), "buttons": summary}))
' "$1"
}

press_digits() {
  local d
  for d in "$@"; do
    "$NR" press 1 "LOCK1_K${d}" 100 >/dev/null
    sleep 0.25
  done
}

# Same endpoint aliases as the dev-lock recipe in justfile.
LOCK_ALIASES='{
  "NHD-500-TX-000000000001":"IN1-Media",
  "NHD-500-TX-000000000002":"IN2-BYOD",
  "NHD-500-RX-000000000001":"OUT1-TL",
  "NHD-500-RX-000000000002":"OUT2-TR",
  "NHD-500-RX-000000000003":"OUT3-BL",
  "NHD-500-RX-000000000004":"OUT4-BR",
  "NHD-500-RX-000000000005":"OUT5"
}'

seed_nhd() {
  "$NR" sim set "$SIM_NAME" aliases "$LOCK_ALIASES" >/dev/null
  "$NR" sim set "$SIM_NAME" all '{"OUT1-TL":"NULL","OUT2-TR":"NULL","OUT3-BL":"NULL","OUT4-BR":"NULL","OUT5":"NULL"}' >/dev/null
  "$NR" sim set "$SIM_NAME" video '{"OUT1-TL":"NULL","OUT2-TR":"NULL","OUT3-BL":"NULL","OUT4-BR":"NULL","OUT5":"NULL"}' >/dev/null
  "$NR" sim set "$SIM_NAME" audio '{"OUT1-TL":"NULL","OUT2-TR":"NULL","OUT3-BL":"NULL","OUT4-BR":"NULL","OUT5":"NULL"}' >/dev/null
  "$NR" sim set "$SIM_NAME" usb '{}' >/dev/null
  "$NR" sim set "$SIM_NAME" sinkpower '{"OUT1-TL":"off","OUT2-TR":"off","OUT3-BL":"off","OUT4-BR":"off","OUT5":"off"}' >/dev/null
  "$NR" sim set "$SIM_NAME" cec '{"OUT1-TL":"standby","OUT2-TR":"standby","OUT3-BL":"standby","OUT4-BR":"standby","OUT5":"standby"}' >/dev/null
}

if [ "$NR_CONTAINER" = "node-red-portable" ]; then
  printf 'Error: refusing to use the main node-red-portable container; set NR_CONTAINER to a test name.\n' >&2
  exit 1
fi
if [ -n "$ENGINE" ] && "$ENGINE" container inspect "$NR_CONTAINER" >/dev/null 2>&1; then
  printf 'Error: container %s already exists; remove it or set a different NR_CONTAINER.\n' "$NR_CONTAINER" >&2
  exit 1
fi

"$NR" start >/dev/null
STARTED=1
wait_for_ready

"$NR" sim stop all >/dev/null 2>&1 || true
"$NR" sim start nhd-ctl "$SIM_NAME" "$SIM_HOST" >/dev/null
seed_nhd

# Patch NHD_IP in a temporary copy; leave sites/lock-demo/flows/lock-demo.json untouched.
TMP_FLOW="$WORK_DIR/lock-demo-sim.json"
python3 - "$FLOW_SRC" "$TMP_FLOW" "$SIM_HOST" <<'PY'
import json, sys
src, dst, host = sys.argv[1:4]
with open(src) as f:
    flow = json.load(f)
for node in flow:
    for env in node.get("env") or []:
        if env.get("name") == "NHD_IP":
            env["value"] = host
with open(dst, "w") as f:
    json.dump(flow, f)
PY

"$NR" panels "$SCRIPT_DIR" >/dev/null
sim_snapshot "$WORK_DIR/nhd-init.json"
"$NR" deploy "$TMP_FLOW" >/dev/null
"$NR" reset >/dev/null

# 0. Startup discovery and initial poll (NHD endpoints + video walls populated from simulator replies)
got_cmd="" got_nhd=""
NHD_INIT_CMDS='["config get name","scene get","wscene2 get","matrix video get OUT1-TL OUT2-TR OUT3-BL OUT4-BR OUT5","matrix audio get OUT1-TL OUT2-TR OUT3-BL OUT4-BR OUT5","config get devicelist","vw get"]'
if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-init.json" 12 "$NHD_INIT_CMDS")" && \
   got_nhd="$(nhd_wait 'g.get("online") is True and g.get("endpoints",{}).get("inputs") == {"1":"IN1-Media","2":"IN2-BYOD"} and g.get("endpoints",{}).get("outputs") == {"1":"OUT1-TL","2":"OUT2-TR","3":"OUT3-BL","4":"OUT4-BR","5":"OUT5"} and g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("videowalls",{}).get("OfficeVW",{}).get("scenes") == ["Splitmode","Combined"] and g.get("videowalls",{}).get("LobbyVW",{}).get("scenes") == ["Grid"]' 12)"; then
  pass_f STARTUP "NHD discovery and initial poll"
else
  fail_f STARTUP "NHD discovery and initial poll" "discovery/poll cmds + 2x5 endpoints + OfficeVW/LobbyVW" "cmds=${got_cmd:-?} nhd=${got_nhd:-?}"
fi

# 1. P1 open while locked goes to P2 (local pageFlip on panel; Node-RED does not override page to P3)
flip_ok=0
if python3 - "$PANEL_SRC" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
for pg in p.get("pages", []):
    for el in pg.get("layout", {}).get("elements", []):
        btn = el.get("button") or el
        if btn.get("path") == "LOCK1_OPEN":
            sys.exit(0 if btn.get("pageFlipEnabled") is True and btn.get("pageFlipToId") == "P2" else 1)
sys.exit(1)
PY
then
  flip_ok=1
fi
"$NR" press 1 LOCK1_OPEN 100 >/dev/null
sleep 0.8
if [ "$flip_ok" -eq 1 ] && \
   st_out="$(panel_wait 'p.get("lastPage") in (None, "") and b.get("LOCK1_PIN", {}).get("status") != 2' 2)"; then
  pass_f LOCK-OPEN-LOCKED "P1 LOCK1_OPEN while locked uses local pageFlip to P2"
else
  fail_f LOCK-OPEN-LOCKED "P1 LOCK1_OPEN while locked goes to P2" "panel pageFlipToId=P2 and no page override" "flip_ok=$flip_ok state=$(summarize_panel "${st_out:-}")"
fi

# 2. Wrong PIN stays locked (status 2 error, no page flip, LOCK1_OPEN still blocked)
press_digits 9 9 9 9
if st_out="$(panel_wait 'b.get("LOCK1_PIN", {}).get("status") == 2 and "Wrong PIN" in str(b.get("LOCK1_PIN", {}).get("text1", "")) and p.get("lastPage") in (None, "")' 4)"; then
  "$NR" press 1 LOCK1_OPEN 100 >/dev/null
  sleep 0.5
  if st_after="$(panel_wait 'p.get("lastPage") in (None, "")' 2)"; then
    pass_f LOCK-WRONG-PIN "Wrong PIN 9999 stays locked and blocks LOCK1_OPEN"
  else
    fail_f LOCK-WRONG-PIN "LOCK1_OPEN blocked after wrong PIN" "lastPage empty" "state=$(summarize_panel "$st_after")"
  fi
else
  fail_f LOCK-WRONG-PIN "Wrong PIN 9999 stays locked" "LOCK1_PIN status=2 Wrong PIN and no page" "state=$(summarize_panel "$st_out")"
fi

# 3. Correct PIN 1234 unlocks and flips to P3
press_digits 1 2 3 4
if st_out="$(panel_wait 'b.get("LOCK1_PIN", {}).get("status") == 1 and b.get("LOCK1_PIN", {}).get("page") == "P3" and p.get("lastPage") == "P3"' 5)"; then
  pass_f LOCK-UNLOCK "PIN 1234 unlocks and flips to P3"
else
  fail_f LOCK-UNLOCK "PIN 1234 unlocks and flips to P3" "LOCK1_PIN status=1 page=P3" "state=$(summarize_panel "$st_out")"
fi

# 4. P3 select input (IN2 BYOD) then tap output (OUT1 TL) sends matrix set and output reaches status 2
got_cmd="" got_nhd="" st_out=""
"$NR" press 1 NHD_IN2 100 >/dev/null
if st_in="$(panel_wait 'b.get("NHD_IN2", {}).get("status") == 2 and b.get("NHD_IN1", {}).get("status") == 1' 4)"; then
  sim_snapshot "$WORK_DIR/nhd-route-b.json"
  "$NR" press 1 NHD_OUT1 100 >/dev/null
  if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-route-b.json" 8 '["matrix set IN2-BYOD OUT1-TL"]')" && \
     got_nhd="$(nhd_wait 'g.get("routes",{}).get("video",{}).get("out1") == "in2"' 8)" && \
     st_out="$(panel_wait 'b.get("NHD_OUT1", {}).get("status") == 2 and b.get("NHD_OUT1", {}).get("text2") == "BYOD"' 5)"; then
    pass_f P3-ROUTE "P3 select IN2 then tap OUT1 sends matrix set and reaches status 2"
  else
    fail_f P3-ROUTE "P3 route IN2 -> OUT1" "matrix set IN2-BYOD OUT1-TL, out1=in2, NHD_OUT1 status=2 text2=BYOD" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_out")"
  fi
else
  fail_f P3-ROUTE "P3 select IN2" "NHD_IN2 status=2, NHD_IN1 status=1" "state=$(summarize_panel "$st_in")"
fi

# 5. P3 hold-to-clear (1000 ms > 800 ms) sends matrix set null and clears output back to status 1
got_cmd="" got_nhd="" st_out=""
sim_snapshot "$WORK_DIR/nhd-clear-b.json"
"$NR" press 1 NHD_OUT1 1000 >/dev/null
if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-clear-b.json" 8 '["matrix set null OUT1-TL"]')" && \
   got_nhd="$(nhd_wait 'g.get("routes",{}).get("video",{}).get("out1") == "null"' 8)" && \
   st_out="$(panel_wait 'b.get("NHD_OUT1", {}).get("status") == 1 and b.get("NHD_OUT1", {}).get("text2") == "Unrouted"' 5)"; then
  pass_f P3-CLEAR "P3 hold OUT1 sends matrix set null and returns to status 1"
else
  fail_f P3-CLEAR "P3 hold-to-clear OUT1" "matrix set null OUT1-TL, out1=null, NHD_OUT1 status=1 text2=Unrouted" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_out")"
fi

# 6. P4 wall (OfficeVW = W2) -> P5 scene (Combined = SC2) sends scene active and flips to P6
got_cmd="" got_nhd="" st_sc=""
"$NR" press 1 NHD_VW_W2 100 >/dev/null
if st_w="$(panel_wait 'p.get("lastPage") == "P5" and b.get("NHD_VW_W2", {}).get("status") == 2 and b.get("NHD_VW_W2", {}).get("text1") == "OfficeVW" and b.get("NHD_VW_SC2", {}).get("text1") == "Combined"' 5)"; then
  sim_snapshot "$WORK_DIR/nhd-scene-b.json"
  "$NR" press 1 NHD_VW_SC2 100 >/dev/null
  if st_sc="$(panel_wait 'p.get("lastPage") == "P6" and b.get("NHD_VW_SC2", {}).get("status") == 2' 5)" && \
     got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-scene-b.json" 8 '["scene active OfficeVW-Combined"]')" && \
     got_nhd="$(nhd_wait 'g.get("videowalls",{}).get("OfficeVW",{}).get("active") == {"type":"scene","name":"Combined"}' 8)"; then
    pass_f P4-P5-SCENE "P4 OfficeVW -> P5 Combined sends scene active and flips to P6"
  else
    fail_f P4-P5-SCENE "P5 scene Combined" "page=P6, scene active OfficeVW-Combined, active.name=Combined" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_sc")"
  fi
else
  fail_f P4-P5-SCENE "P4 select OfficeVW" "lastPage=P5, NHD_VW_W2=OfficeVW status=2, NHD_VW_SC2=Combined" "state=$(summarize_panel "$st_w")"
fi

# 7. P6 input (IN2 BYOD) then target (TG1 Combined_TopTwo) sends vw change and reaches status 2
got_cmd="" got_nhd="" st_tg=""
"$NR" press 1 NHD_VW_IN2 100 >/dev/null
if st_vwin="$(panel_wait 'b.get("NHD_VW_IN2", {}).get("status") == 2 and b.get("NHD_VW_IN1", {}).get("status") == 1' 5)"; then
  sim_snapshot "$WORK_DIR/nhd-vw-b.json"
  "$NR" press 1 NHD_VW_TG1 100 >/dev/null
  if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-vw-b.json" 8 '["vw change OfficeVW-Combined_TopTwo IN2-BYOD"]')" && \
     got_nhd="$(nhd_wait 'g.get("videowalls",{}).get("OfficeVW",{}).get("lscreens",{}).get("Combined_TopTwo") == "in2"' 8)" && \
     st_tg="$(panel_wait 'b.get("NHD_VW_TG1", {}).get("status") == 2 and b.get("NHD_VW_TG1", {}).get("text1") == "TopTwo" and b.get("NHD_VW_TG1", {}).get("text2") == "BYOD"' 5)"; then
    pass_f P6-VW-CHANGE "P6 IN2 -> TG1 sends vw change and reaches status 2"
  else
    fail_f P6-VW-CHANGE "P6 vw change" "vw change OfficeVW-Combined_TopTwo IN2-BYOD, lscreen=in2, TG1 status=2 TopTwo/BYOD" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_tg")"
  fi
else
  fail_f P6-VW-CHANGE "P6 select IN2" "NHD_VW_IN2 status=2, NHD_VW_IN1 status=1" "state=$(summarize_panel "$st_vwin")"
fi

# 8. Hold Back (P6 NHD_VW_BACK_TG 800 ms > 600 ms) relocks to P2 and blocks LOCK1_OPEN
"$NR" press 1 NHD_VW_BACK_TG 800 >/dev/null
if st_out="$(panel_wait 'b.get("LOCK1_PIN", {}).get("status") == 1 and b.get("LOCK1_PIN", {}).get("page") == "P2" and p.get("lastPage") == "P2"' 5)"; then
  "$NR" press 1 LOCK1_OPEN 100 >/dev/null
  sleep 0.5
  if st_after="$(panel_wait 'p.get("lastPage") == "P2"' 2)"; then
    pass_f HOLD-BACK-RELOCK "Hold Back relocks to P2 and blocks LOCK1_OPEN"
  else
    fail_f HOLD-BACK-RELOCK "LOCK1_OPEN blocked after relock" "lastPage=P2" "state=$(summarize_panel "$st_after")"
  fi
else
  fail_f HOLD-BACK-RELOCK "Hold Back relocks to P2" "LOCK1_PIN status=1 page=P2" "state=$(summarize_panel "$st_out")"
fi

printf '\nSummary: %d PASS, %d FAIL, %d SKIP\n' "$PASS_COUNT" "$FAIL_COUNT" "$SKIP_COUNT"
if [ "$FAIL_COUNT" -ne 0 ]; then
  exit 1
fi
exit 0
