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
NR_PORT="${NR_PORT:-18896}"
SIM_NAME="lock-nhd"
SIM_HOST="127.0.0.14"
NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-lock-test-data.XXXXXX")"
export NR_CONTAINER NR_PORT NR_DATA

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-lock-test-work.XXXXXX")"
PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
STARTED=0
READY=0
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

cleanup() {
  set +e
  if [ "$KEEP" -eq 0 ] && [ "$STARTED" -eq 1 ]; then
    if [ "$READY" -eq 1 ]; then
      "$NR" sim stop all >/dev/null 2>&1 || true
    fi
    "$NR" stop >/dev/null 2>&1 || true
    if [ -n "$ENGINE" ]; then
      "$ENGINE" rm -f "$NR_CONTAINER" >/dev/null 2>&1 || true
    fi
  fi
  if [ "$KEEP" -eq 0 ]; then
    rm -rf "$WORK_DIR" "$NR_DATA"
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

assert_no_sim_cmd() {
  local before="$1" pattern="$2"
  local after="$WORK_DIR/after-none-${SIM_NAME}.json"
  "$NR" sim show "$SIM_NAME" > "$after" 2>/dev/null || true
  local delta
  delta="$(sim_delta_in "$before" "$after")"
  python3 -c '
import json, re, sys
got = json.loads(sys.argv[1])
pat = re.compile(sys.argv[2])
bad = [line for line in got if pat.search(line)]
if bad:
    print(json.dumps(bad))
    sys.exit(1)
' "$delta" "$pattern"
}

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
keys = (
    "LOCK1_PIN", "NHD_Z_Z1", "NHD_Z_Z2", "NHD_Z_Z3",
    "NHD_Z_D1", "NHD_Z_D2", "NHD_Z_D3",
    "NHD_Z_SRC1", "NHD_Z_SRC2",
    "NHD_Z_DISP_ON", "NHD_Z_ZONE_OFF",
    "NHD_VW_W1", "NHD_VW_W2", "NHD_VW_SC1", "NHD_VW_SC2",
    "NHD_VW_TG1", "NHD_VW_SRC1", "NHD_VW_SRC2",
)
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

LOCK_ALIASES='{
  "NHD-500-TX-000000000001":"IN1-Media",
  "NHD-500-TX-000000000002":"IN2-BYOD",
  "NHD-500-RX-000000000001":"OUT1-TL",
  "NHD-500-RX-000000000002":"OUT2-TR",
  "NHD-500-RX-000000000003":"OUT3-BL",
  "NHD-500-RX-000000000004":"OUT4-BR",
  "NHD-500-RX-000000000005":"OUT5"
}'

LOCK_DEVJSON='[
  "\t{",
  "\t\t\"aliasName\" : \"OUT1-TL\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [{\"name\" : \"Lobby\", \"sequence\" : 2}],",
  "\t\t\"ip\" : \"169.254.148.201\",",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 1,",
  "\t\t\"trueName\" : \"NHD-500-RX-000000000001\",",
  "\t\t\"txName\" : \"\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"OUT2-TR\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [{\"name\" : \"Lobby\", \"sequence\" : 1}],",
  "\t\t\"ip\" : \"169.254.148.202\",",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 2,",
  "\t\t\"trueName\" : \"NHD-500-RX-000000000002\",",
  "\t\t\"txName\" : \"\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"OUT3-BL\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [{\"name\" : \"Lounge\", \"sequence\" : 1}],",
  "\t\t\"ip\" : \"169.254.148.203\",",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 3,",
  "\t\t\"trueName\" : \"NHD-500-RX-000000000003\",",
  "\t\t\"txName\" : \"\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"OUT4-BR\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [{\"name\" : \"Lounge\", \"sequence\" : 2}],",
  "\t\t\"ip\" : \"169.254.148.204\",",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 4,",
  "\t\t\"trueName\" : \"NHD-500-RX-000000000004\",",
  "\t\t\"txName\" : \"\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"OUT5\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [{\"name\" : \"ungrouped\", \"sequence\" : 1}],",
  "\t\t\"ip\" : \"169.254.148.205\",",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 5,",
  "\t\t\"trueName\" : \"NHD-500-RX-000000000005\",",
  "\t\t\"txName\" : \"\"",
  "\t}",
  "]"
]'

seed_nhd() {
  "$NR" sim set "$SIM_NAME" aliases "$LOCK_ALIASES" >/dev/null
  "$NR" sim set "$SIM_NAME" deviceJsonLines "$LOCK_DEVJSON" >/dev/null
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

STARTED=1
"$NR" start >/dev/null
wait_for_ready
READY=1

"$NR" sim stop all >/dev/null 2>&1 || true
"$NR" sim start nhd-ctl "$SIM_NAME" "$SIM_HOST" >/dev/null
seed_nhd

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

# 0. Startup discovery and initial poll (endpoints + Console groups + video walls)
got_cmd="" got_nhd=""
NHD_INIT_CMDS='["config get name","scene get","wscene2 get","config get devicejsonstring","matrix video get OUT1-TL OUT2-TR OUT3-BL OUT4-BR OUT5","matrix audio get OUT1-TL OUT2-TR OUT3-BL OUT4-BR OUT5","config get devicelist","vw get"]'
if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-init.json" 12 "$NHD_INIT_CMDS")" && \
   got_nhd="$(nhd_wait 'g.get("online") is True and g.get("endpoints",{}).get("inputs") == {"1":"IN1-Media","2":"IN2-BYOD"} and g.get("endpoints",{}).get("outputs") == {"1":"OUT1-TL","2":"OUT2-TR","3":"OUT3-BL","4":"OUT4-BR","5":"OUT5"} and g.get("groups",{}) == {"Lobby":["out2","out1"],"Lounge":["out3","out4"]} and isinstance(g.get("videowallOutputs"), dict) and g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("videowalls",{}).get("OfficeVW",{}).get("scenes") == ["Splitmode","Combined"] and g.get("videowalls",{}).get("LobbyVW",{}).get("scenes") == ["Grid"]' 12)"; then
  pass_f STARTUP "NHD discovery, Console groups, and initial poll"
else
  fail_f STARTUP "NHD discovery, Console groups, and initial poll" "discovery/poll cmds + groups Lobby/Lounge + OfficeVW/LobbyVW" "cmds=${got_cmd:-?} nhd=${got_nhd:-?}"
fi

# 1. P1 open while locked uses local pageFlip to P2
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

# 2. Wrong PIN stays locked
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

# 3. Correct PIN 1234 unlocks and flips to P3 Zones
press_digits 1 2 3 4
if st_out="$(panel_wait 'b.get("LOCK1_PIN", {}).get("status") == 1 and b.get("LOCK1_PIN", {}).get("page") == "P3" and p.get("lastPage") == "P3" and b.get("NHD_Z_Z1", {}).get("text1") == "All Displays" and b.get("NHD_Z_Z2", {}).get("text1") == "Lobby" and b.get("NHD_Z_Z3", {}).get("text1") == "Lounge"' 5)"; then
  pass_f LOCK-UNLOCK "PIN 1234 unlocks to P3 Zones with All Displays, Lobby, Lounge"
else
  fail_f LOCK-UNLOCK "PIN 1234 unlocks to P3 Zones" "page=P3, Z1=All Displays, Z2=Lobby, Z3=Lounge" "state=$(summarize_panel "$st_out")"
fi

# 4. P3 tap Lobby (Z2) then tap BYOD (SRC2) routes OUT2-TR OUT1-TL and lights SRC2 with hold: clear
got_cmd="" got_nhd="" st_src=""
"$NR" press 1 NHD_Z_Z2 100 >/dev/null
if st_z="$(panel_wait 'b.get("NHD_Z_Z2", {}).get("status") == 2 and b.get("NHD_Z_Z1", {}).get("status") == 1' 4)"; then
  sim_snapshot "$WORK_DIR/nhd-zroute-b.json"
  "$NR" press 1 NHD_Z_SRC2 100 >/dev/null
  if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-zroute-b.json" 8 '["matrix set IN2-BYOD OUT2-TR OUT1-TL"]')" && \
     got_nhd="$(nhd_wait 'g.get("routes",{}).get("video",{}).get("out1") == "in2" and g.get("routes",{}).get("video",{}).get("out2") == "in2"' 8)" && \
     st_src="$(panel_wait 'b.get("NHD_Z_SRC2", {}).get("status") == 2 and "hold: clear" in str(b.get("NHD_Z_SRC2", {}).get("text2", ""))' 5)"; then
    pass_f P3-ZONES-ROUTE "P3 Lobby -> BYOD sends matrix set for Lobby outputs and lights SRC2"
  else
    fail_f P3-ZONES-ROUTE "P3 Lobby -> BYOD" "matrix set IN2-BYOD OUT2-TR OUT1-TL, out1/out2=in2, SRC2 status=2 hold: clear" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_src")"
  fi
else
  fail_f P3-ZONES-ROUTE "P3 select Lobby" "NHD_Z_Z2 status=2" "state=$(summarize_panel "$st_z")"
fi

# 5. P3 hold unlit source (SRC1) does nothing
sim_snapshot "$WORK_DIR/nhd-unlit-b.json"
"$NR" press 1 NHD_Z_SRC1 1000 >/dev/null
sleep 0.5
if bad="$(assert_no_sim_cmd "$WORK_DIR/nhd-unlit-b.json" '^matrix set')"; then
  pass_f P3-HOLD-UNLIT "Holding unlit SRC1 sends no matrix command"
else
  fail_f P3-HOLD-UNLIT "Holding unlit SRC1 is a no-op" "no matrix set" "got=${bad:-?}"
fi

# 6. P3 hold lit source (SRC2) clears Lobby outputs
got_cmd="" got_nhd="" st_clr=""
sim_snapshot "$WORK_DIR/nhd-zclear-b.json"
"$NR" press 1 NHD_Z_SRC2 1000 >/dev/null
if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-zclear-b.json" 8 '["matrix set null OUT2-TR OUT1-TL"]')" && \
   got_nhd="$(nhd_wait 'g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("routes",{}).get("video",{}).get("out2") == "null"' 8)" && \
   st_clr="$(panel_wait 'b.get("NHD_Z_SRC2", {}).get("status") == 1' 5)"; then
  pass_f P3-HOLD-CLEAR "Hold lit SRC2 sends matrix set null for Lobby outputs"
else
  fail_f P3-HOLD-CLEAR "Hold lit SRC2 clears Lobby" "matrix set null OUT2-TR OUT1-TL, out1/out2=null, SRC2 status=1" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_clr")"
fi

# 7. P3 hold Lobby (Z2) opens P9 Zone displays
"$NR" press 1 NHD_Z_Z2 1000 >/dev/null
if st_p9="$(panel_wait 'p.get("lastPage") == "P9" and b.get("NHD_Z_D1", {}).get("text1") == "Whole zone" and b.get("NHD_Z_D1", {}).get("status") == 2 and b.get("NHD_Z_D2", {}).get("text1") == "TR" and b.get("NHD_Z_D3", {}).get("text1") == "TL"' 5)"; then
  pass_f P3-HOLD-ZONE-P9 "Hold Lobby opens P9 with Whole zone, TR, TL"
else
  fail_f P3-HOLD-ZONE-P9 "Hold Lobby opens P9" "lastPage=P9, D1=Whole zone (status 2), D2=TR, D3=TL" "state=$(summarize_panel "$st_p9")"
fi

# 8. P9 select single display (D2 = TR = out2), route Media (SRC1), Display On, Zone Off, Back
got_cmd="" got_pwr=""
"$NR" press 1 NHD_Z_D2 100 >/dev/null
if st_d2="$(panel_wait 'b.get("NHD_Z_D2", {}).get("status") == 2 and b.get("NHD_Z_D1", {}).get("status") == 1' 4)"; then
  sim_snapshot "$WORK_DIR/nhd-p9-b.json"
  "$NR" press 1 NHD_Z_SRC1 100 >/dev/null
  sleep 0.25
  "$NR" press 1 NHD_Z_DISP_ON 100 >/dev/null
  sleep 0.1
  "$NR" press 1 NHD_Z_ZONE_OFF 100 >/dev/null
  if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-p9-b.json" 8 '["matrix set IN1-Media OUT2-TR","config set device cec onetouchplay OUT2-TR","config set device cec standby OUT2-TR OUT1-TL"]')"; then
    "$NR" press 1 NHD_Z_BACK 100 >/dev/null
    sleep 0.4
    if st_back="$(panel_wait 'b.get("NHD_Z_D1", {}).get("status") == 2 and b.get("NHD_Z_D2", {}).get("status") == 1' 4)"; then
      pass_f P9-ROUTE-POWER-BACK "P9 single display route, Display On, Zone Off, and Back reset to Whole zone"
    else
      fail_f P9-ROUTE-POWER-BACK "P9 Back resets to Whole zone" "D1 status=2, D2 status=1" "state=$(summarize_panel "$st_back")"
    fi
  else
    fail_f P9-ROUTE-POWER-BACK "P9 route + power cmds" "matrix set + cec onetouchplay OUT2-TR + cec standby OUT2-TR OUT1-TL" "cmds=${got_cmd:-?}"
  fi
else
  fail_f P9-ROUTE-POWER-BACK "P9 select D2" "D2 status=2" "state=$(summarize_panel "$st_d2")"
fi

# 9. P4 tap OfficeVW (W2) opens P6 directly (not P5)
"$NR" press 1 NHD_VW_W2 100 >/dev/null
if st_w="$(panel_wait 'p.get("lastPage") == "P6" and b.get("NHD_VW_W2", {}).get("status") == 2 and b.get("NHD_VW_W2", {}).get("text1") == "OfficeVW"' 5)"; then
  pass_f P4-WALL-TO-P6 "P4 tap OfficeVW opens P6 directly"
else
  fail_f P4-WALL-TO-P6 "P4 tap OfficeVW opens P6" "lastPage=P6, W2=OfficeVW status=2" "state=$(summarize_panel "$st_w")"
fi

# 10. P6 Scenes cleanup + P5 hold Combined (SC2) recalls in place without changing page
"$NR" press 1 NHD_VW_SCENES 100 >/dev/null
sleep 0.2
sim_snapshot "$WORK_DIR/nhd-sc-hold-b.json"
"$NR" press 1 NHD_VW_SC2 1000 >/dev/null
if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-sc-hold-b.json" 8 '["scene active OfficeVW-Combined"]')" && \
   got_nhd="$(nhd_wait 'g.get("videowalls",{}).get("OfficeVW",{}).get("active") == {"type":"scene","name":"Combined"}' 8)" && \
   st_sc="$(panel_wait 'b.get("NHD_VW_SC2", {}).get("status") == 2 and b.get("NHD_VW_SC2", {}).get("text2") == "Active" and p.get("lastPage") == "P6"' 5)"; then
  pass_f P5-HOLD-RECALL "P5 hold Combined sends scene active in place without emitting page"
else
  fail_f P5-HOLD-RECALL "P5 hold Combined recalls in place" "scene active OfficeVW-Combined, SC2 status=2 Active, lastPage unchanged" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_sc")"
fi

# 11. P5 tap Combined (SC2) opens P6 without recalling; P6 routes BYOD (SRC2) to TopTwo (TG1)
sim_snapshot "$WORK_DIR/nhd-sc-tap-b.json"
"$NR" press 1 NHD_VW_SC2 100 >/dev/null
if st_tg="$(panel_wait 'b.get("NHD_VW_TG1", {}).get("status") == 2 and b.get("NHD_VW_TG1", {}).get("text1") == "TopTwo"' 5)"; then
  sleep 0.3
  if bad="$(assert_no_sim_cmd "$WORK_DIR/nhd-sc-tap-b.json" '^scene active')"; then
    sim_snapshot "$WORK_DIR/nhd-vw-b.json"
    "$NR" press 1 NHD_VW_SRC2 100 >/dev/null
    if got_cmd="$(wait_sim_cmds "$WORK_DIR/nhd-vw-b.json" 8 '["vw change OfficeVW-Combined_TopTwo IN2-BYOD"]')" && \
       got_nhd="$(nhd_wait 'g.get("videowalls",{}).get("OfficeVW",{}).get("lscreens",{}).get("Combined_TopTwo") == "in2"' 8)" && \
       st_vwsrc="$(panel_wait 'b.get("NHD_VW_SRC2", {}).get("status") == 2 and b.get("NHD_VW_SRC2", {}).get("text2") == "IN2"' 5)"; then
      sim_snapshot "$WORK_DIR/nhd-ls-hold-b.json"
      "$NR" press 1 NHD_VW_SRC2 1000 >/dev/null
      sleep 0.4
      if bad2="$(assert_no_sim_cmd "$WORK_DIR/nhd-ls-hold-b.json" '^matrix set')"; then
        pass_f P6-LSCREEN-ROUTE "P5 tap views P6 without recall; P6 routes BYOD -> TopTwo and ignores hold on Logical Screen"
      else
        fail_f P6-LSCREEN-ROUTE "Hold on Logical Screen is ignored" "no matrix set" "got=${bad2:-?}"
      fi
    else
      fail_f P6-LSCREEN-ROUTE "P6 SRC2 -> TopTwo" "vw change OfficeVW-Combined_TopTwo IN2-BYOD, SRC2 status=2 IN2" "cmds=${got_cmd:-?} nhd=${got_nhd:-?} state=$(summarize_panel "$st_vwsrc")"
    fi
  else
    fail_f P6-LSCREEN-ROUTE "P5 tap skips scene active" "no scene active" "got=${bad:-?}"
  fi
else
  fail_f P6-LSCREEN-ROUTE "P5 tap opens P6 with TG1=TopTwo" "TG1=TopTwo status=2" "state=$(summarize_panel "$st_tg")"
fi

# 12. Hold Back (P6 NHD_VW_BACK_TG 800 ms > 600 ms) relocks to P2 and blocks LOCK1_OPEN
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
