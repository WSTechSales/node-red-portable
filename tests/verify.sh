#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FIXTURE="$REPO_ROOT/tests/fixtures/verify-flow.json"
EVIDENCE_ROOT="$REPO_ROOT/tests/evidence"
CONTAINER_NAME="node-red-portable-verify"
NR_CONTAINER="$CONTAINER_NAME"
export NR_CONTAINER

NR_PORT="${NR_PORT:-18890}"
export NR_PORT

ENGINE=""
FORCE=0
KEEP=0

usage() {
  cat <<EOF
Usage: $(basename -- "$0") [--force] [--keep] [-h|--help]

Rerunnable end-to-end verification for node-red-portable:
  Launch -> Doctor (before) -> Drive -> Evidence -> Doctor (after) + Cleanup

Uses an isolated container ('$CONTAINER_NAME') and a fresh temporary
data directory so your runtime container and runtime/data/ are never touched.

Options:
  --force    Stop and remove an existing '$CONTAINER_NAME' container before starting
  --keep     Skip Cleanup so '$CONTAINER_NAME' and simulators stay running on NR_PORT
  -h, --help Show this help message

Environment:
  NR_PORT           Host port for Node-RED (1024-65535, default: 18890)
  CONTAINER_ENGINE  Passed through to runtime/nr (podman or docker)
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --force)
      FORCE=1
      shift
      ;;
    --keep)
      KEEP=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'." >&2
      usage >&2
      exit 1
      ;;
  esac
done

TMP_ROOT="${TMPDIR:-/tmp}"
TMP_ROOT="${TMP_ROOT%/}"
WORK_DIR="$(mktemp -d "${TMP_ROOT}/nr-verify-work.XXXXXX")"
NR_DATA="$(mktemp -d "${TMP_ROOT}/nr-verify-data.XXXXXX")"
export NR_DATA
EVIDENCE_DIR=""
EVIDENCE_ARCHIVE=""
STARTED_RUNTIME=0
CLEANUP_DONE=0
OVERALL_OK=0
STEP_FAILED=0
CURRENT_STEP="Startup"

single_line() {
  printf '%s' "$1" | tr '\r\n' '  ' | sed 's/  */ /g; s/^ //; s/ $//'
}

pass_step() {
  local step="$1"
  local msg="$2"
  printf 'PASS %s: %s\n' "$step" "$(single_line "$msg")"
}

fail_step() {
  local step="$1"
  local reason="$2"
  STEP_FAILED=1
  printf 'FAIL %s: %s\n' "$step" "$(single_line "$reason")"
  return 1
}

detect_engine() {
  if [[ -n "${CONTAINER_ENGINE:-}" ]]; then
    if ! command -v "$CONTAINER_ENGINE" >/dev/null 2>&1; then
      return 1
    fi
    ENGINE="$CONTAINER_ENGINE"
  elif command -v podman >/dev/null 2>&1; then
    ENGINE="podman"
  elif command -v docker >/dev/null 2>&1; then
    ENGINE="docker"
  else
    return 1
  fi
}

run_cleanup() {
  CURRENT_STEP="Doctor (after) + Cleanup"
  CLEANUP_DONE=1

  if [[ "$STARTED_RUNTIME" -eq 0 ]]; then
    if [[ "$KEEP" -eq 1 ]]; then
      printf 'NOTE Doctor (after) + Cleanup: skipped (--keep); nothing was started\n'
    fi
    return 0
  fi

  if [[ "$KEEP" -eq 1 ]]; then
    pass_step "Doctor (after) + Cleanup" "skipped (--keep); '$CONTAINER_NAME' and simulators left running on 127.0.0.1:${NR_PORT} (data: $NR_DATA)"
    return 0
  fi

  local stop_sims_err=""
  if "$NR" sim list >/dev/null 2>&1; then
    if ! stop_sims_err="$("$NR" sim stop all 2>&1)"; then
      fail_step "Doctor (after) + Cleanup" "failed to stop simulators: $stop_sims_err"
      return 1
    fi
    local remaining_sims
    if ! remaining_sims="$("$NR" sim list 2>&1)"; then
      fail_step "Doctor (after) + Cleanup" "failed to verify simulator list: $remaining_sims"
      return 1
    fi
    if ! python3 -c '
import json, sys
data = json.loads(sys.argv[1])
if not isinstance(data, list) or len(data) != 0:
    sys.exit(1)
' "$remaining_sims" 2>/dev/null; then
      fail_step "Doctor (after) + Cleanup" "simulators still running after stop: $remaining_sims"
      return 1
    fi
  fi

  if [[ "$CONTAINER_NAME" != "node-red-portable-verify" ]]; then
    fail_step "Doctor (after) + Cleanup" "refusing to remove unexpected container '$CONTAINER_NAME'"
    return 1
  fi

  if [[ -z "$ENGINE" ]] && ! detect_engine; then
    fail_step "Doctor (after) + Cleanup" "container engine not found to remove '$CONTAINER_NAME'"
    return 1
  fi

  if "$ENGINE" inspect "$CONTAINER_NAME" >/dev/null 2>&1; then
    local stop_err
    if ! stop_err="$("$NR" stop 2>&1)"; then
      fail_step "Doctor (after) + Cleanup" "runtime/nr stop failed: $stop_err"
      return 1
    fi

    local rm_err
    if ! rm_err="$("$ENGINE" rm -f "$CONTAINER_NAME" 2>&1)"; then
      fail_step "Doctor (after) + Cleanup" "failed to remove container '$CONTAINER_NAME': $rm_err"
      return 1
    fi
  fi

  local post_status
  if ! post_status="$("$NR" status 2>&1)"; then
    fail_step "Doctor (after) + Cleanup" "runtime/nr status failed after cleanup: $post_status"
    return 1
  fi

  local nl=$'\n'
  local running_re="(^|${nl})Container:[[:space:]]+${CONTAINER_NAME}[[:space:]]+\\(running"
  if [[ "$post_status" =~ $running_re ]]; then
    fail_step "Doctor (after) + Cleanup" "container '$CONTAINER_NAME' is still running after stop/rm"
    return 1
  fi

  local not_created_re="(^|${nl})Container:[[:space:]]+${CONTAINER_NAME}[[:space:]]+\\(not created\\)(${nl}|$)"
  if [[ ! "$post_status" =~ $not_created_re ]]; then
    fail_step "Doctor (after) + Cleanup" "container '$CONTAINER_NAME' still exists after removal: $post_status"
    return 1
  fi

  if curl -fsS --connect-timeout 2 --max-time 2 "http://127.0.0.1:${NR_PORT}/settings" >/dev/null 2>&1; then
    fail_step "Doctor (after) + Cleanup" "Node-RED HTTP API still responding on 127.0.0.1:${NR_PORT}"
    return 1
  fi

  pass_step "Doctor (after) + Cleanup" "stopped sims, stopped and removed '$CONTAINER_NAME'; confirmed nothing left running"
  return 0
}

on_exit() {
  local rc=$?
  set +e

  if [[ "$rc" -ne 0 && "$STEP_FAILED" -eq 0 ]]; then
    STEP_FAILED=1
    printf 'FAIL %s: unexpected error (exit %d)\n' "$CURRENT_STEP" "$rc"
  fi

  local cleanup_rc=0
  if [[ "$CLEANUP_DONE" -eq 0 ]]; then
    run_cleanup || cleanup_rc=$?
  fi

  if [[ "$KEEP" -eq 0 || "$STARTED_RUNTIME" -eq 0 ]]; then
    rm -rf "$NR_DATA"
  fi

  if [[ "$OVERALL_OK" -eq 1 && "$rc" -eq 0 && "$cleanup_rc" -eq 0 && "$STEP_FAILED" -eq 0 ]]; then
    echo "VERIFY PASS"
    if [[ -n "$EVIDENCE_ARCHIVE" ]]; then
      echo "Send this file back: $EVIDENCE_ARCHIVE"
    fi
    exit 0
  else
    echo "VERIFY FAIL"
    if [[ -n "$EVIDENCE_ARCHIVE" ]]; then
      echo "Send this file back: $EVIDENCE_ARCHIVE"
    fi
    exit 1
  fi
}

step_launch() {
  CURRENT_STEP="Launch"

  if [[ "$CONTAINER_NAME" != "node-red-portable-verify" ]]; then
    fail_step "Launch" "refusing to use unexpected container name '$CONTAINER_NAME'"
  fi

  if [[ ! "$NR_PORT" =~ ^[1-9][0-9]{3,4}$ ]]; then
    fail_step "Launch" "NR_PORT must be an integer 1024-65535 without leading zeros (got '$NR_PORT')"
  fi
  if (( NR_PORT < 1024 || NR_PORT > 65535 )); then
    fail_step "Launch" "NR_PORT out of range 1024-65535 (got '$NR_PORT')"
  fi

  local cmd
  for cmd in curl python3; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
      fail_step "Launch" "required command '$cmd' not found on PATH"
    fi
  done

  if ! detect_engine; then
    fail_step "Launch" "container engine not found (CONTAINER_ENGINE='${CONTAINER_ENGINE:-}', podman/docker unavailable)"
  fi

  if [[ ! -x "$NR" ]]; then
    fail_step "Launch" "runtime CLI not executable at $NR"
  fi
  if [[ ! -f "$FIXTURE" ]]; then
    fail_step "Launch" "flow fixture not found at $FIXTURE"
  fi

  if ! mkdir -p "$NR_DATA/panels"; then
    fail_step "Launch" "failed to seed temp data directory at $NR_DATA"
  fi

  local pre_status
  if ! pre_status="$("$NR" status 2>&1)"; then
    fail_step "Launch" "runtime/nr status failed: $pre_status"
  fi

  local nl=$'\n'
  local running_re="(^|${nl})Container:[[:space:]]+${CONTAINER_NAME}[[:space:]]+\\(running"
  local not_created_re="(^|${nl})Container:[[:space:]]+${CONTAINER_NAME}[[:space:]]+\\(not created\\)(${nl}|$)"
  if [[ "$pre_status" =~ $running_re ]]; then
    if [[ "$FORCE" -eq 0 ]]; then
      fail_step "Launch" "container '$CONTAINER_NAME' is already running (pass --force to replace it)"
    fi
    if [[ "$CONTAINER_NAME" != "node-red-portable-verify" ]]; then
      fail_step "Launch" "refusing to stop unexpected container '$CONTAINER_NAME'"
    fi
    local pre_stop
    if ! pre_stop="$("$NR" stop 2>&1)"; then
      fail_step "Launch" "failed to stop pre-existing container under --force: $pre_stop"
    fi
    local pre_rm
    if ! pre_rm="$("$ENGINE" rm -f "$CONTAINER_NAME" 2>&1)"; then
      fail_step "Launch" "failed to remove pre-existing container under --force: $pre_rm"
    fi
  elif [[ "$FORCE" -eq 1 && ! "$pre_status" =~ $not_created_re ]]; then
    if [[ "$CONTAINER_NAME" != "node-red-portable-verify" ]]; then
      fail_step "Launch" "refusing to remove unexpected container '$CONTAINER_NAME'"
    fi
    local pre_rm
    if ! pre_rm="$("$ENGINE" rm -f "$CONTAINER_NAME" 2>&1)"; then
      fail_step "Launch" "failed to remove pre-existing container under --force: $pre_rm"
    fi
  fi

  STARTED_RUNTIME=1
  local start_out
  if ! start_out="$("$NR" start 2>&1)"; then
    fail_step "Launch" "runtime/nr start failed: $start_out"
  fi

  pass_step "Launch" "started '$CONTAINER_NAME' on 127.0.0.1:${NR_PORT}"
}

step_doctor_before() {
  CURRENT_STEP="Doctor (before)"

  local deadline=$((SECONDS + 60))
  local ready=0
  while [[ "$SECONDS" -lt "$deadline" ]]; do
    if curl -fsS --connect-timeout 2 --max-time 2 "http://127.0.0.1:${NR_PORT}/settings" >"$WORK_DIR/settings.json" 2>/dev/null; then
      if python3 -c 'import json, sys; json.load(open(sys.argv[1], encoding="utf-8"))' "$WORK_DIR/settings.json" 2>/dev/null; then
        ready=1
        break
      fi
    fi
    sleep 1
  done

  if [[ "$ready" -eq 0 ]]; then
    fail_step "Doctor (before)" "Node-RED admin API did not respond with HTTP 200 JSON on 127.0.0.1:${NR_PORT}/settings within 60s"
  fi

  local profiles_out
  if ! profiles_out="$("$NR" sim profiles 2>&1)"; then
    fail_step "Doctor (before)" "device-sim profiles check failed: $profiles_out"
  fi

  local missing_profiles
  if ! missing_profiles="$(python3 -c '
import json, sys
required = ["nhd-ctl", "apo-vx20", "sw-640l", "cam-420", "mx-0404-scl"]
data = json.loads(sys.argv[1])
if not isinstance(data, list):
    print("response is not a JSON list")
    sys.exit(1)
found = {item.get("id") for item in data if isinstance(item, dict)}
missing = [p for p in required if p not in found]
if missing:
    print("missing profiles: " + ", ".join(missing))
    sys.exit(1)
' "$profiles_out" 2>&1)"; then
    fail_step "Doctor (before)" "device-sim plugin profile check failed: $missing_profiles"
  fi

  pass_step "Doctor (before)" "admin API ready on 127.0.0.1:${NR_PORT} and 5 device-sim profiles loaded"
}

sim_check_state() {
  local sim_name="$1"
  local expr="$2"
  local out_file="$3"
  local sim_out
  if ! sim_out="$("$NR" sim show "$sim_name" 2>&1)"; then
    return 1
  fi
  printf '%s\n' "$sim_out" >"$out_file"
  python3 -c "$expr" "$out_file" 2>/dev/null
}

wait_for_sim_state() {
  local sim_name="$1"
  local expr="$2"
  local out_file="$3"
  local timeout_iters=40
  local i=0
  while [[ "$i" -lt "$timeout_iters" ]]; do
    if sim_check_state "$sim_name" "$expr" "$out_file"; then
      return 0
    fi
    sleep 0.25
    i=$((i + 1))
  done
  return 1
}

post_flows() {
  local flow_file="$1"
  local resp_file="$2"
  local http_code
  http_code="$(curl -sS --connect-timeout 5 --max-time 30 -o "$resp_file" -w '%{http_code}' \
    -X POST \
    -H 'Content-Type: application/json' \
    -H 'Node-RED-Deployment-Type: full' \
    --data-binary "@${flow_file}" \
    "http://127.0.0.1:${NR_PORT}/flows")" || return 1
  case "$http_code" in
    2[0-9][0-9]) return 0 ;;
    *)
      echo "HTTP $http_code: $(cat "$resp_file" 2>/dev/null || true)" >&2
      return 1
      ;;
  esac
}

trigger_inject() {
  local inject_id="$1"
  local resp_file="$2"
  local http_code
  http_code="$(curl -sS --connect-timeout 5 --max-time 15 -o "$resp_file" -w '%{http_code}' \
    -X POST \
    "http://127.0.0.1:${NR_PORT}/inject/${inject_id}")" || return 1
  case "$http_code" in
    2[0-9][0-9]) return 0 ;;
    *)
      echo "HTTP $http_code: $(cat "$resp_file" 2>/dev/null || true)" >&2
      return 1
      ;;
  esac
}

step_drive() {
  CURRENT_STEP="Drive"

  local stop_prev
  if ! stop_prev="$("$NR" sim stop all 2>&1)"; then
    fail_step "Drive" "failed to clear existing simulators: $stop_prev"
  fi

  local start_nhd start_apo
  if ! start_nhd="$("$NR" sim start nhd-ctl 2>&1)"; then
    fail_step "Drive" "failed to start nhd-ctl simulator: $start_nhd"
  fi
  if ! start_apo="$("$NR" sim start apo-vx20 2>&1)"; then
    fail_step "Drive" "failed to start apo-vx20 simulator: $start_apo"
  fi

  local sims_json
  if ! sims_json="$("$NR" sim list 2>&1)"; then
    fail_step "Drive" "failed to list simulators: $sims_json"
  fi
  printf '%s\n' "$sims_json" >"$WORK_DIR/sims-before-deploy.json"

  local sim_addrs
  if ! sim_addrs="$(python3 -c '
import json, sys
sims = json.loads(sys.argv[1])
by_name = {s.get("name"): s for s in sims if isinstance(s, dict)}
for req in ("nhd-ctl", "apo-vx20"):
    if req not in by_name or not by_name[req].get("host") or by_name[req].get("port") is None:
        print(f"missing simulator entry for {req}")
        sys.exit(1)
print(by_name["nhd-ctl"]["host"], by_name["nhd-ctl"]["port"], by_name["apo-vx20"]["host"], by_name["apo-vx20"]["port"])
' "$sims_json" 2>&1)"; then
    fail_step "Drive" "unexpected sim list output: $sim_addrs"
  fi

  local nhd_host nhd_port apo_host apo_port
  read -r nhd_host nhd_port apo_host apo_port <<<"$sim_addrs"

  if ! sim_check_state "nhd-ctl" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("video", {}).get("DISPLAY1") == "NULL" else 1)
' "$WORK_DIR/nhd-ctl-before.json"; then
    fail_step "Drive" "unexpected initial nhd-ctl state (expected video.DISPLAY1 == NULL)"
  fi

  if ! sim_check_state "apo-vx20" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("volume") == 80 else 1)
' "$WORK_DIR/apo-vx20-before.json"; then
    fail_step "Drive" "unexpected initial apo-vx20 state (expected volume == 80)"
  fi

  local prep_err
  if ! prep_err="$(python3 -c '
import json, sys
fixture_path, out_path, nhd_ip, nhd_port, apo_ip, apo_port = sys.argv[1:7]
flow = json.load(open(fixture_path, encoding="utf-8"))
repl = {
    "NHD_IP": nhd_ip,
    "NHD_PORT": str(nhd_port),
    "APO_IP": apo_ip,
    "APO_PORT": str(apo_port),
}
updated = False
for node in flow:
    if node.get("type") == "tab" and isinstance(node.get("env"), list):
        for entry in node["env"]:
            if isinstance(entry, dict) and entry.get("name") in repl:
                entry["value"] = repl[entry["name"]]
                entry["type"] = "str"
                updated = True
if not updated:
    raise RuntimeError("no tab env vars found in fixture")
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(flow, fh, indent=2)
    fh.write("\n")
' "$FIXTURE" "$WORK_DIR/deployed-flow.json" "$nhd_host" "$nhd_port" "$apo_host" "$apo_port" 2>&1)"; then
    fail_step "Drive" "failed to prepare flow fixture: $prep_err"
  fi

  local deploy_err
  if ! deploy_err="$(post_flows "$WORK_DIR/deployed-flow.json" "$WORK_DIR/deploy-resp.txt" 2>&1)"; then
    fail_step "Drive" "POST /flows failed: $deploy_err"
  fi

  local inj_err
  if ! inj_err="$(trigger_inject "vr_nhd_inj" "$WORK_DIR/inj-nhd.txt" 2>&1)"; then
    fail_step "Drive" "POST /inject/vr_nhd_inj failed: $inj_err"
  fi
  if ! inj_err="$(trigger_inject "vr_apo_inj" "$WORK_DIR/inj-apo.txt" 2>&1)"; then
    fail_step "Drive" "POST /inject/vr_apo_inj failed: $inj_err"
  fi

  if ! wait_for_sim_state "nhd-ctl" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("video", {}).get("DISPLAY1") == "SOURCE1" else 1)
' "$WORK_DIR/nhd-ctl-mid.json"; then
    fail_step "Drive" "nhd-ctl state did not change to video.DISPLAY1=SOURCE1 after inject"
  fi

  if ! wait_for_sim_state "apo-vx20" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("volume") == 82 else 1)
' "$WORK_DIR/apo-vx20-mid.json"; then
    fail_step "Drive" "apo-vx20 state did not change to volume=82 after inject"
  fi

  # Redeploy and verify simulators survive with state intact and remain reachable.
  if ! deploy_err="$(post_flows "$WORK_DIR/deployed-flow.json" "$WORK_DIR/redeploy-resp.txt" 2>&1)"; then
    fail_step "Drive" "redeploy POST /flows failed: $deploy_err"
  fi

  local sims_after_redeploy
  if ! sims_after_redeploy="$("$NR" sim list 2>&1)"; then
    fail_step "Drive" "sim list failed after redeploy: $sims_after_redeploy"
  fi
  if ! python3 -c '
import json, sys
sims = json.loads(sys.argv[1])
by_name = {s.get("name"): s for s in sims if isinstance(s, dict)}
if by_name.get("nhd-ctl", {}).get("host") != sys.argv[2] or str(by_name.get("nhd-ctl", {}).get("port")) != sys.argv[3]:
    sys.exit(1)
if by_name.get("apo-vx20", {}).get("host") != sys.argv[4] or str(by_name.get("apo-vx20", {}).get("port")) != sys.argv[5]:
    sys.exit(1)
' "$sims_after_redeploy" "$nhd_host" "$nhd_port" "$apo_host" "$apo_port" 2>/dev/null; then
    fail_step "Drive" "simulators did not survive redeploy with same host/port"
  fi

  if ! sim_check_state "nhd-ctl" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("video", {}).get("DISPLAY1") == "SOURCE1" else 1)
' "$WORK_DIR/nhd-ctl-after.json"; then
    fail_step "Drive" "nhd-ctl state lost across redeploy"
  fi

  if ! sim_check_state "apo-vx20" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("volume") == 82 else 1)
' "$WORK_DIR/apo-vx20-redeploy.json"; then
    fail_step "Drive" "apo-vx20 state lost across redeploy"
  fi

  # Respect apo-vx20 minGapMs (900 ms) and confirm commands still work after redeploy.
  sleep 1
  if ! inj_err="$(trigger_inject "vr_apo_inj" "$WORK_DIR/inj-apo-2.txt" 2>&1)"; then
    fail_step "Drive" "post-redeploy POST /inject/vr_apo_inj failed: $inj_err"
  fi
  if ! wait_for_sim_state "apo-vx20" '
import json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
sys.exit(0 if d.get("state", {}).get("volume") == 84 else 1)
' "$WORK_DIR/apo-vx20-after.json"; then
    fail_step "Drive" "apo-vx20 did not respond after redeploy (expected volume=84)"
  fi

  if ! "$NR" status >"$WORK_DIR/nr-status.txt" 2>&1; then
    fail_step "Drive" "runtime/nr status failed: $(cat "$WORK_DIR/nr-status.txt")"
  fi

  printf '%s %s %s %s\n' "$nhd_host" "$nhd_port" "$apo_host" "$apo_port" >"$WORK_DIR/sim-addrs.txt"

  pass_step "Drive" "nhd-ctl (${nhd_host}:${nhd_port} DISPLAY1=SOURCE1) and apo-vx20 (${apo_host}:${apo_port} volume 80->82->84) updated and survived redeploy"
}

step_evidence() {
  CURRENT_STEP="Evidence"

  local stamp
  stamp="$(date -u +%Y%m%d-%H%M%SZ)"
  EVIDENCE_DIR="$EVIDENCE_ROOT/$stamp"
  if [[ -e "$EVIDENCE_DIR" ]]; then
    EVIDENCE_DIR="${EVIDENCE_ROOT}/${stamp}-$$"
  fi

  if ! mkdir -p "$EVIDENCE_DIR"; then
    fail_step "Evidence" "could not create evidence directory $EVIDENCE_DIR"
  fi

  cp "$WORK_DIR/nr-status.txt" "$EVIDENCE_DIR/nr-status.txt"
  cp "$WORK_DIR/nhd-ctl-before.json" "$EVIDENCE_DIR/nhd-ctl-before.json"
  cp "$WORK_DIR/nhd-ctl-after.json" "$EVIDENCE_DIR/nhd-ctl-after.json"
  cp "$WORK_DIR/apo-vx20-before.json" "$EVIDENCE_DIR/apo-vx20-before.json"
  cp "$WORK_DIR/apo-vx20-after.json" "$EVIDENCE_DIR/apo-vx20-after.json"
  cp "$WORK_DIR/deployed-flow.json" "$EVIDENCE_DIR/deployed-flow.json"

  local nhd_host nhd_port apo_host apo_port
  read -r nhd_host nhd_port apo_host apo_port <"$WORK_DIR/sim-addrs.txt"

  local os_desc arch_desc shell_desc engine_ver nr_ver date_utc
  os_desc="$(uname -s) $(uname -r)"
  if command -v sw_vers >/dev/null 2>&1; then
    os_desc="${os_desc} ($(sw_vers -productName 2>/dev/null || true) $(sw_vers -productVersion 2>/dev/null || true))"
  elif [[ -r /etc/os-release ]]; then
    local pretty_name
    pretty_name="$(sed -n 's/^PRETTY_NAME=//p' /etc/os-release | head -n 1 | tr -d '"')"
    if [[ -n "$pretty_name" ]]; then
      os_desc="${os_desc} (${pretty_name})"
    fi
  fi
  arch_desc="$(uname -m)"
  shell_desc="bash ${BASH_VERSION:-unknown}"
  engine_ver="$("$ENGINE" --version 2>/dev/null | head -n 1 || true)"
  if [[ -z "$engine_ver" ]]; then
    engine_ver="unknown"
  fi
  nr_ver="unknown"
  if command -v git >/dev/null 2>&1 && [[ -d "$REPO_ROOT/.git" ]]; then
    nr_ver="$(cd "$REPO_ROOT" && git describe --tags --always --dirty 2>/dev/null || git rev-parse --short HEAD 2>/dev/null || echo "unknown")"
  fi
  date_utc="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

  cat >"$EVIDENCE_DIR/platform.txt" <<EOF
OS:         $os_desc
Arch:       $arch_desc
Shell:      $shell_desc
Engine:     $ENGINE ($engine_ver)
nr version: $nr_ver
NR_PORT:    $NR_PORT
Date (UTC): $date_utc
EOF

  cat >"$EVIDENCE_DIR/summary.txt" <<EOF
node-red-portable end-to-end verification
Timestamp (UTC): $stamp
Container:       $CONTAINER_NAME
NR_PORT:         $NR_PORT
NR_DATA:         $NR_DATA
Keep mode:       $KEEP
Force mode:      $FORCE

Simulators:
  nhd-ctl:  ${nhd_host}:${nhd_port}
    before: video.DISPLAY1 = NULL
    after:  video.DISPLAY1 = SOURCE1
  apo-vx20: ${apo_host}:${apo_port}
    before: volume = 80
    after:  volume = 84 (80 -> 82 before redeploy, 82 preserved across redeploy, 82 -> 84 after redeploy)

Files:
  nr-status.txt
  nhd-ctl-before.json
  nhd-ctl-after.json
  apo-vx20-before.json
  apo-vx20-after.json
  deployed-flow.json
  platform.txt
  summary.txt
EOF

  local ev_base os_tag eng_tag archive_name archive_path
  ev_base="$(basename -- "$EVIDENCE_DIR")"
  case "$(uname -s)" in
    Linux*)  os_tag="linux" ;;
    Darwin*) os_tag="macos" ;;
    MINGW*|MSYS*|CYGWIN*) os_tag="windows" ;;
    *) os_tag="$(uname -s | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')" ;;
  esac
  if [[ -z "$os_tag" ]]; then
    os_tag="unknown"
  fi
  eng_tag="$(basename -- "$ENGINE" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"
  if [[ -z "$eng_tag" ]]; then
    eng_tag="unknown"
  fi

  if command -v zip >/dev/null 2>&1; then
    archive_name="${ev_base}-${os_tag}-${eng_tag}.zip"
    archive_path="${EVIDENCE_ROOT}/${archive_name}"
    if ! (cd "$EVIDENCE_ROOT" && zip -qr "$archive_name" "$ev_base"); then
      fail_step "Evidence" "failed to create evidence archive $archive_name"
    fi
  elif python3 -c 'import zipfile' >/dev/null 2>&1; then
    archive_name="${ev_base}-${os_tag}-${eng_tag}.zip"
    archive_path="${EVIDENCE_ROOT}/${archive_name}"
    if ! (cd "$EVIDENCE_ROOT" && python3 -m zipfile -c "$archive_name" "$ev_base"); then
      fail_step "Evidence" "failed to create evidence archive $archive_name"
    fi
  else
    archive_name="${ev_base}-${os_tag}-${eng_tag}.tar.gz"
    archive_path="${EVIDENCE_ROOT}/${archive_name}"
    if ! (cd "$EVIDENCE_ROOT" && tar -czf "$archive_name" "$ev_base"); then
      fail_step "Evidence" "failed to create evidence archive $archive_name"
    fi
  fi

  EVIDENCE_ARCHIVE="tests/evidence/${archive_name}"
  local rel_dir="tests/evidence/${ev_base}"
  pass_step "Evidence" "wrote $rel_dir and packed $EVIDENCE_ARCHIVE"
}

main() {
  cd "$REPO_ROOT"
  step_launch
  step_doctor_before
  step_drive
  step_evidence
  run_cleanup
  OVERALL_OK=1
}

trap 'rm -rf "$WORK_DIR"' EXIT
set +e
(
  set -e
  trap on_exit EXIT
  main
) 2>&1 | tee "$WORK_DIR/verify.log"
rc=$?
if [[ "$rc" -ne 0 ]]; then
  "$NR" auto-report verify-failure "$WORK_DIR/verify.log"
fi
exit "$rc"
