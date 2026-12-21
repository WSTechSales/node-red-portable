#!/usr/bin/env bash
set -euo pipefail

# HOLD: bash 3.2-portable harness; avoids associative arrays, mapfile, and bash 4+ parameter case ops.

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"
NR="$REPO_ROOT/runtime/nr"
FLOW_SRC="$SCRIPT_DIR/flows/e4-boston.json"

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

NR_CONTAINER="${NR_CONTAINER:-nrp-e4-test}"
NR_PORT="${NR_PORT:-18892}"
OWN_NR_DATA=0
if [ -z "${NR_DATA:-}" ]; then
  NR_DATA="$(mktemp -d "${TMPDIR:-/tmp}/nrp-e4-test-data.XXXXXX")"
  OWN_NR_DATA=1
fi
export NR_CONTAINER NR_PORT NR_DATA

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nrp-e4-test-work.XXXXXX")"
PASS_COUNT=0
FAIL_COUNT=0
SKIP_COUNT=0
CONTEXT_OK=0
STARTED=0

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
    ENGINE=""
    if [ -n "${CONTAINER_ENGINE:-}" ]; then
      ENGINE="$CONTAINER_ENGINE"
    elif command -v podman >/dev/null 2>&1; then
      ENGINE="podman"
    elif command -v docker >/dev/null 2>&1; then
      ENGINE="docker"
    fi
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

http_post_inject() {
  python3 -c '
import sys, urllib.request
req = urllib.request.Request(sys.argv[1], data=b"", method="POST")
try:
    with urllib.request.urlopen(req, timeout=5) as r:
        if not (200 <= r.status < 300):
            sys.exit(1)
except Exception as e:
    sys.stderr.write(str(e))
    sys.exit(1)
' "http://127.0.0.1:${NR_PORT}/inject/$1"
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

parse_sim_addr() {
  python3 -c '
import json, re, sys
out, name = sys.argv[1], sys.argv[2]
m = re.search(r"listening on (\S+):(\d+)", out)
if m:
    print(m.group(1), m.group(2))
    sys.exit(0)
sims = json.loads(sys.argv[3])
for s in sims:
    if s.get("name") == name:
        print(s["host"], s["port"])
        sys.exit(0)
sys.exit(1)
' "$1" "$2" "$3"
}

sim_snapshot() {
  "$NR" sim show "$1" > "$2"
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

# Wait until all expected commands appear in order in delta `in` entries for SIM_NAME after BEFORE_FILE.
wait_sim_cmds() {
  local sim="$1" before="$2" timeout_s="$3" expected_json="$4"
  local after="$WORK_DIR/after-${sim}.json"
  local deadline=$((SECONDS + timeout_s))
  local delta=""
  while [ "$SECONDS" -le "$deadline" ]; do
    "$NR" sim show "$sim" > "$after" 2>/dev/null || true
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
    sleep 1
  done
  printf '%s' "$delta"
  return 1
}

wait_sim_kodi_cmds() {
  local before="$1" timeout_s="$2" expected_json="$3"
  local after="$WORK_DIR/after-kodi.json"
  local deadline=$((SECONDS + timeout_s))
  local delta=""
  while [ "$SECONDS" -le "$deadline" ]; do
    "$NR" sim show kodi > "$after" 2>/dev/null || true
    delta="$(sim_delta_in "$before" "$after")"
    if python3 -c '
import json, sys
got_raw = json.loads(sys.argv[1])
exp = json.loads(sys.argv[2])
got = []
for s in got_raw:
    try:
        got.append(json.loads(s))
    except Exception:
        pass
idx = 0
for obj in got:
    if idx >= len(exp):
        break
    want = exp[idx]
    if obj.get("method") == want.get("method"):
        if "params" not in want or obj.get("params") == want["params"]:
            idx += 1
sys.exit(0 if idx == len(exp) else 1)
' "$delta" "$expected_json"; then
      printf '%s' "$delta"
      return 0
    fi
    sleep 1
  done
  printf '%s' "$delta"
  return 1
}

check_panel_statuses() {
  local expected_json="$1" timeout_s="${2:-5}"
  local deadline=$((SECONDS + timeout_s))
  local got=""
  while [ "$SECONDS" -le "$deadline" ]; do
    got="$("$NR" state 2>/dev/null || echo '{}')"
    if python3 -c '
import json, sys
state = json.loads(sys.argv[1])
exp = json.loads(sys.argv[2])
btns = state.get("panels", {}).get("1", {}).get("buttons", {})
for path, want in exp.items():
    if str(btns.get(path, {}).get("status", "")) != str(want):
        sys.exit(1)
sys.exit(0)
' "$got" "$expected_json"; then
      return 0
    fi
    sleep 1
  done
  printf '%s' "$got"
  return 1
}

summarize_panel() {
  python3 -c '
import json, sys
raw = sys.argv[1].strip()
if not raw:
    print("ok")
    sys.exit(0)
btns = json.loads(raw).get("panels", {}).get("1", {}).get("buttons", {})
print(json.dumps({k: v.get("status") for k, v in sorted(btns.items())}))
' "$1"
}

# E4 Boston NHD endpoints as the real controller would save them (hostname -> alias).
E4_ALIASES='{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TXv2-E4A000000002":"IN2-COLLAB","NHD-500-RXv2-E4A000000003":"OUT1-MAIN","NHD-500-RXv2-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}'

# The nhd-ctl profile seeds SOURCE1..4 / DISPLAY1..4; replace its alias-keyed state with the E4 names.
seed_nhd() {
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  "$NR" sim set nhd-ctl all '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","USB1-Camera":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl audio '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl sinkpower '{"OUT1-MAIN":"off","OUT2-COLLAB":"off"}' >/dev/null
  "$NR" sim set nhd-ctl cec '{"OUT1-MAIN":"standby","OUT2-COLLAB":"standby"}' >/dev/null
  "$NR" sim set nhd-ctl videoSourceSwitch '{"IN1-PRESENT":"hdmi","IN2-COLLAB":"hdmi"}' >/dev/null
}

# Wait until python expression PRED (using dict g = global.nhd) is true; prints g on failure.
nhd_wait() {
  local pred="$1" timeout_s="${2:-8}"
  local deadline=$((SECONDS + timeout_s)) g="{}"
  while [ "$SECONDS" -le "$deadline" ]; do
    g="$(parse_global_val "$(get_global_json nhd)" 2>/dev/null)" || g="{}"
    if python3 -c 'import json,sys; g=json.loads(sys.argv[1]); sys.exit(0 if eval(sys.argv[2]) else 1)' "$g" "$pred" 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  printf '%s' "$g"
  return 1
}

# Wait until the "NHD problems" debug node's status on Node-RED's /comms WebSocket matches
# fill (red|green), shape (dot) and text. Uses Python stdlib only (no websocket package).
nhd_status_wait() {
  local want_fill="$1" want_text="$2" timeout_s="${3:-5}"
  if [ -z "$NHD_PROB_ID" ]; then
    printf '{"error":"NHD problems debug node id not found"}'
    return 1
  fi
  python3 - "$NR_PORT" "$NHD_PROB_ID" "$want_fill" "$want_text" "$timeout_s" <<'PY'
import base64, hashlib, json, os, socket, struct, sys, time

port = int(sys.argv[1])
node_id = sys.argv[2]
want_fill = sys.argv[3]
want_text = sys.argv[4]
timeout_s = float(sys.argv[5])
topic = "status/" + node_id
deadline = time.monotonic() + timeout_s
last = None

def remaining():
    return max(0.1, deadline - time.monotonic())

def send_frame(sock, opcode, payload=b""):
    mask = os.urandom(4)
    n = len(payload)
    hdr = bytearray([0x80 | opcode])
    if n < 126:
        hdr.append(0x80 | n)
    elif n < 65536:
        hdr.append(0x80 | 126)
        hdr.extend(struct.pack("!H", n))
    else:
        hdr.append(0x80 | 127)
        hdr.extend(struct.pack("!Q", n))
    hdr.extend(mask)
    masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    sock.sendall(bytes(hdr) + masked)

def read_exact(sock, buf, n):
    while len(buf) < n:
        if time.monotonic() >= deadline:
            raise TimeoutError("deadline reached")
        sock.settimeout(remaining())
        chunk = sock.recv(max(4096, n - len(buf)))
        if not chunk:
            raise EOFError("connection closed")
        buf.extend(chunk)
    out = bytes(buf[:n])
    del buf[:n]
    return out

def read_frame(sock, buf):
    b0, b1 = read_exact(sock, buf, 2)
    fin = (b0 & 0x80) != 0
    opcode = b0 & 0x0F
    masked = (b1 & 0x80) != 0
    length = b1 & 0x7F
    if length == 126:
        length = struct.unpack("!H", read_exact(sock, buf, 2))[0]
    elif length == 127:
        length = struct.unpack("!Q", read_exact(sock, buf, 8))[0]
    mask_key = read_exact(sock, buf, 4) if masked else None
    payload = read_exact(sock, buf, length)
    if mask_key is not None:
        payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
    return fin, opcode, payload

def matches(st):
    return (
        isinstance(st, dict)
        and st.get("fill") == want_fill
        and st.get("shape") == "dot"
        and st.get("text") == want_text
    )

sock = None
try:
    sock = socket.create_connection(("127.0.0.1", port), timeout=remaining())
    key = base64.b64encode(os.urandom(16)).decode("ascii")
    req = (
        "GET /comms HTTP/1.1\r\n"
        f"Host: 127.0.0.1:{port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(req.encode("ascii"))
    buf = bytearray()
    while b"\r\n\r\n" not in buf:
        if time.monotonic() >= deadline:
            raise TimeoutError("handshake timeout")
        sock.settimeout(remaining())
        chunk = sock.recv(4096)
        if not chunk:
            raise EOFError("handshake closed")
        buf.extend(chunk)
    hdr_end = buf.index(b"\r\n\r\n")
    hdr_text = bytes(buf[:hdr_end]).decode("iso-8859-1")
    del buf[:hdr_end + 4]
    lines = hdr_text.split("\r\n")
    if not lines or " 101 " not in lines[0]:
        raise RuntimeError(f"unexpected handshake status: {lines[0] if lines else 'empty'}")
    headers = {}
    for line in lines[1:]:
        if ":" in line:
            k, v = line.split(":", 1)
            headers[k.strip().lower()] = v.strip()
    expected_accept = base64.b64encode(
        hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
    ).decode("ascii")
    if headers.get("sec-websocket-accept") != expected_accept:
        raise RuntimeError("invalid Sec-WebSocket-Accept")

    sub = json.dumps({"subscribe": topic}).encode("utf-8")
    send_frame(sock, 0x1, sub)

    frag = bytearray()
    frag_active = False
    while time.monotonic() < deadline:
        fin, opcode, payload = read_frame(sock, buf)
        if opcode == 0x9:
            send_frame(sock, 0xA, payload)
            continue
        if opcode == 0xA:
            continue
        if opcode == 0x8:
            break
        if opcode == 0x1:
            frag = bytearray(payload)
            frag_active = not fin
            if not fin:
                continue
        elif opcode == 0x0 and frag_active:
            frag.extend(payload)
            if not fin:
                continue
            frag_active = False
        else:
            continue
        try:
            decoded = json.loads(bytes(frag).decode("utf-8"))
        except Exception:
            continue
        items = decoded if isinstance(decoded, list) else [decoded]
        for item in items:
            if isinstance(item, dict) and item.get("topic") == topic:
                last = item.get("data")
                if matches(last):
                    try:
                        send_frame(sock, 0x8, b"")
                    except Exception:
                        pass
                    print(json.dumps(last))
                    sys.exit(0)
except Exception as e:
    print(json.dumps({"last": last, "error": str(e)}))
    sys.exit(1)
finally:
    if sock is not None:
        try:
            sock.close()
        except Exception:
            pass

print(json.dumps(last))
sys.exit(1)
PY
}

# Give NHD Discover its 3 s collapse window back, then run one discovery (the injected request).
nhd_discover() {
  sleep 4
  http_post_inject "$DISC_ID"
}

"$NR" start >/dev/null
STARTED=1
wait_for_ready

"$NR" sim stop all >/dev/null 2>&1 || true
NHD_START="$("$NR" sim start nhd-ctl)"
APO_START="$("$NR" sim start apo-vx20)"
KODI_START="$("$NR" sim start kodi)"
SIM_LIST="$("$NR" sim list)"

read -r NHD_HOST NHD_PORT <<EOF
$(parse_sim_addr "$NHD_START" nhd-ctl "$SIM_LIST")
EOF
read -r APO_HOST APO_PORT <<EOF
$(parse_sim_addr "$APO_START" apo-vx20 "$SIM_LIST")
EOF
read -r KODI_HOST KODI_PORT <<EOF
$(parse_sim_addr "$KODI_START" kodi "$SIM_LIST")
EOF

seed_nhd
DISC_ID="$(python3 -c '
import json, sys
for n in json.load(open(sys.argv[1])):
    if n.get("type") == "inject" and n.get("name", "").startswith("Discover"):
        print(n["id"])
        break
' "$FLOW_SRC")"
NHD_PROB_ID="$(python3 -c '
import json, sys
for n in json.load(open(sys.argv[1])):
    if n.get("type") == "debug" and n.get("name") == "NHD problems":
        print(n["id"])
        break
' "$FLOW_SRC")"

TMP_FLOW="$WORK_DIR/e4-boston-sim.json"
python3 -c '
import json, sys
src, dst, nhd_ip, apo_ip, kodi_url = sys.argv[1:6]
flow = json.load(open(src))
repl = {"NHD_IP": nhd_ip, "APO_IP": apo_ip, "KODI_URL": kodi_url}
for node in flow:
    if node.get("type") == "tab":
        for env in node.get("env", []):
            if env.get("name") in repl:
                env["value"] = repl[env["name"]]
with open(dst, "w") as f:
    json.dump(flow, f)
' "$FLOW_SRC" "$TMP_FLOW" "$NHD_HOST" "$APO_HOST" "ws://${KODI_HOST}:${KODI_PORT}/jsonrpc"

"$NR" panels "$SCRIPT_DIR" >/dev/null
sim_snapshot nhd-ctl "$WORK_DIR/nhd-init.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-init.json"
sim_snapshot kodi "$WORK_DIR/kodi-init.json"

"$NR" deploy "$TMP_FLOW" >/dev/null
"$NR" reset >/dev/null

# HOLD: Poll every 30s runs 3s after deploy; APO sends 10 GETs paced at 1 msg/2.5s (~28s total).
NHD_POLL_EXP='["matrix video get OUT1-MAIN OUT2-COLLAB","matrix usb get USB1-Camera","config get devicelist"]'
APO_POLL_EXP='["GET STANDBY","GET CAMERA_MODE","GET AUDOUT_VOLUME","GET AUDOUT_TYPE","GET MIC_SRC","GET VIDIN_SIG ALL","GET VIDOUT_CONNECT ALL","GET BYOD_EN","GET SHOWOSD GUIDE","GET SW OUT1"]'
KODI_POLL_EXP='[{"method":"Player.GetActivePlayers"},{"method":"Application.GetProperties","params":{"properties":["volume","muted"]}}]'

if got="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-init.json" 12 "$NHD_POLL_EXP")"; then
  if routes_got="$(nhd_wait 'g.get("routes",{}).get("out1")=="null" and g.get("routes",{}).get("out2")=="null" and g.get("routes",{}).get("usb1")=="null"' 6)"; then
    pass_f F2 "NHD startup poll (commands + routes populated)"
  else
    fail_f F2 "NHD startup poll (routes populated)" "routes={out1:null,out2:null,usb1:null}" "$routes_got"
  fi
else
  fail_f F2 "NHD startup poll" "$NHD_POLL_EXP" "$got"
fi

if got="$(wait_sim_kodi_cmds "$WORK_DIR/kodi-init.json" 12 "$KODI_POLL_EXP")"; then
  pass_f F8 "Kodi startup poll"
else
  fail_f F8 "Kodi startup poll" "$KODI_POLL_EXP" "$got"
fi

if got="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-init.json" 40 "$APO_POLL_EXP")"; then
  pass_f F5 "APO startup poll"
else
  fail_f F5 "APO startup poll" "$APO_POLL_EXP" "$got"
fi

# Verify F1, F4, F7 client connections and F60/F61 startup 3s recompute baseline
"$NR" sim show nhd-ctl > "$WORK_DIR/nhd-conn.json"
"$NR" sim show apo-vx20 > "$WORK_DIR/apo-conn.json"
"$NR" sim show kodi > "$WORK_DIR/kodi-conn.json"

if python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("clients",0)>=1 else 1)' "$WORK_DIR/nhd-conn.json"; then
  pass_f F1 "NHD Telnet connection & framing"
else
  fail_f F1 "NHD Telnet connection & framing" "clients>=1" "0"
fi
if python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("clients",0)>=1 else 1)' "$WORK_DIR/apo-conn.json"; then
  pass_f F4 "APO Telnet connection & framing"
else
  fail_f F4 "APO Telnet connection & framing" "clients>=1" "0"
fi
if python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])).get("clients",0)>=1 else 1)' "$WORK_DIR/kodi-conn.json"; then
  pass_f F7 "Kodi WebSocket connection & framing"
else
  fail_f F7 "Kodi WebSocket connection & framing" "clients>=1" "0"
fi

if get_global_json nhd >/dev/null 2>&1; then
  CONTEXT_OK=1
fi

if [ "$CONTEXT_OK" -eq 1 ] && http_post_inject 4e4834a99d2a05c4; then
  nhd_g="$(parse_global_val "$(get_global_json nhd)")" || nhd_g="{}"
  if python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if "online" in d else 1)' "$nhd_g"; then
    pass_f F3 "NHD state & Show global.nhd inject"
  else
    fail_f F3 "NHD state & Show global.nhd inject" "online key in global.nhd" "$nhd_g"
  fi
else
  skip_f F3 "context inspection endpoint unavailable or inject failed"
fi

if [ "$CONTEXT_OK" -eq 1 ] && http_post_inject 721e3bc9eb39279b; then
  apo_g="$(parse_global_val "$(get_global_json apo)")" || apo_g="{}"
  if python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if "online" in d else 1)' "$apo_g"; then
    pass_f F6 "APO state & Show global.apo inject"
  else
    fail_f F6 "APO state & Show global.apo inject" "online key in global.apo" "$apo_g"
  fi
else
  skip_f F6 "context inspection endpoint unavailable or inject failed"
fi

if [ "$CONTEXT_OK" -eq 1 ] && http_post_inject f24233f278c248e7; then
  kodi_g="$(parse_global_val "$(get_global_json kodi)")" || kodi_g="{}"
  if python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if "online" in d else 1)' "$kodi_g"; then
    pass_f F9 "Kodi state & Show global.kodi inject"
  else
    fail_f F9 "Kodi state & Show global.kodi inject" "online key in global.kodi" "$kodi_g"
  fi
else
  skip_f F9 "context inspection endpoint unavailable or inject failed"
fi

# --- Room Modes (AV Room Control, Home & Camera buttons) ---

# F45 Presentation Mode (BTN1-1)
got_n="" got_a=""
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-1 100 >/dev/null
EXP_F45_NHD='["matrix set IN1-PRESENT OUT1-MAIN","matrix usb set IN1-PRESENT USB1-Camera"]'
EXP_F45_APO='["SET CAMERA_MODE PRESENTER_TRACKING","SET BYOD_EN OFF"]'
EXP_F45_ST='{"BTN1-1":"2","BTN1-2":"1","BTN1-5":"2","BTN1-6":"1","BTN2-1":"1","BTN2-2":"2","BTN2-3":"1","BTN2-4":"1","BTN2-7":"1"}'
if st_out="$(check_panel_statuses "$EXP_F45_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F45_NHD")" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F45_APO")"; then
  pass_f F45 "Presentation Mode (BTN1-1)"
else
  fail_f F45 "Presentation Mode (BTN1-1)" "NHD/APO cmds + Presentation feedback" "state=$(summarize_panel "$st_out") nhd=${got_n:-?} apo=${got_a:-?}"
fi

# F46 Collaboration Mode (BTN1-2) - clear usb1-camera first so conditional USB route fires
got_n="" got_a=""
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "null usb1-camera" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-2 100 >/dev/null
EXP_F46_NHD='["matrix set IN2-COLLAB OUT1-MAIN","matrix set IN1-PRESENT OUT2-COLLAB","matrix usb set IN1-PRESENT USB1-Camera"]'
EXP_F46_APO='["SET SW IN1 OUT1","SET CAMERA_MODE AUTO_FRAMING","SET BYOD_EN ON"]'
EXP_F46_ST='{"BTN1-1":"1","BTN1-2":"2","BTN1-5":"2","BTN1-6":"1","BTN2-1":"2","BTN2-2":"1","BTN2-3":"1","BTN2-4":"1","BTN2-7":"1"}'
if st_out="$(check_panel_statuses "$EXP_F46_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F46_NHD")" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 12 "$EXP_F46_APO")"; then
  pass_f F46 "Collaboration Mode (BTN1-2)"
else
  fail_f F46 "Collaboration Mode (BTN1-2)" "NHD/APO cmds + Collaboration feedback" "state=$(summarize_panel "$st_out") nhd=${got_n:-?} apo=${got_a:-?}"
fi

# F48 Sleep (BTN1-4)
got_n=""
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
"$NR" press 1 BTN1-4 100 >/dev/null
EXP_F48_NHD='["config set device cec standby OUT1-MAIN","matrix set null OUT1-MAIN","matrix set null OUT2-COLLAB"]'
EXP_F48_ST='{"BTN1-1":"1","BTN1-2":"1","BTN1-5":"1","BTN1-6":"1"}'
if st_out="$(check_panel_statuses "$EXP_F48_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F48_NHD")"; then
  pass_f F48 "Sleep (BTN1-4)"
else
  fail_f F48 "Sleep (BTN1-4)" "$EXP_F48_NHD + all Home off" "state=$(summarize_panel "$st_out") nhd=${got_n:-?}"
fi

# F47 Wake (BTN1-3)
got_n="" got_a=""
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "null usb1-camera" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-3 100 >/dev/null
EXP_F47_NHD='["config set device cec onetouchplay OUT1-MAIN","matrix set IN1-PRESENT OUT1-MAIN","matrix usb set IN1-PRESENT USB1-Camera"]'
EXP_F47_APO='["SET CAMERA_MODE PRESENTER_TRACKING","SET BYOD_EN OFF"]'
if st_out="$(check_panel_statuses "$EXP_F45_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F47_NHD")" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F47_APO")"; then
  pass_f F47 "Wake (BTN1-3)"
else
  fail_f F47 "Wake (BTN1-3)" "Wake NHD/APO cmds + Presentation feedback" "state=$(summarize_panel "$st_out") nhd=${got_n:-?} apo=${got_a:-?}"
fi

# F49 Wake/Sleep Toggle (BTN1-5): both awake/asleep branches plus split CEC+route negative cases
"$NR" sim send nhd-ctl "config set device cec onetouchplay OUT1-MAIN" "in1-present out1-main" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
"$NR" press 1 BTN1-5 100 >/dev/null
ok_49_sleep=0
if check_panel_statuses "$EXP_F48_ST" 3 >/dev/null && \
   wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F48_NHD" >/dev/null; then
  ok_49_sleep=1
fi
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "null out1-main" "null usb1-camera" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-5 100 >/dev/null
ok_49_wake=0
if check_panel_statuses "$EXP_F45_ST" 3 >/dev/null && \
   wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F47_NHD" >/dev/null && \
   wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F47_APO" >/dev/null; then
  ok_49_wake=1
fi
# Route active but display standby -> Room awake? is false -> Wake
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "config set device cec standby OUT1-MAIN" "in1-present out1-main" "null usb1-camera" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-5 100 >/dev/null
ok_49_nocec=0
if wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F47_NHD" >/dev/null && \
   wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F47_APO" >/dev/null; then
  ok_49_nocec=1
fi
# Display on but out1-main cleared -> Room awake? is false -> Wake
"$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "null out1-main" "null usb1-camera" >/dev/null
sleep 1
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-5 100 >/dev/null
ok_49_noroute=0
if wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F47_NHD" >/dev/null && \
   wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F47_APO" >/dev/null; then
  ok_49_noroute=1
fi
if [ "$ok_49_sleep" -eq 1 ] && [ "$ok_49_wake" -eq 1 ] && [ "$ok_49_nocec" -eq 1 ] && [ "$ok_49_noroute" -eq 1 ]; then
  pass_f F49 "Wake/Sleep Toggle (BTN1-5, Room awake? CEC + route)"
else
  fail_f F49 "Wake/Sleep Toggle (BTN1-5, Room awake? CEC + route)" "sleep+wake+nocec+noroute" "sleep=$ok_49_sleep wake=$ok_49_wake nocec=$ok_49_nocec noroute=$ok_49_noroute"
fi
WAKE_TS="$SECONDS"

# F50 APO tap (BTN1-6 < 600ms)
got_n="" got_a=""
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-6 150 >/dev/null
EXP_F50_NHD='["config set device cec onetouchplay OUT1-MAIN","matrix set IN2-COLLAB OUT1-MAIN","matrix set null OUT2-COLLAB"]'
EXP_F50_APO='["SET SW GUIDE OUT1","SET SHOWOSD GUIDE ON","SET BYOD_EN ON"]'
EXP_F50_ST='{"BTN1-1":"1","BTN1-2":"1","BTN1-5":"2","BTN1-6":"2"}'
if st_out="$(check_panel_statuses "$EXP_F50_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F50_NHD")" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 12 "$EXP_F50_APO")"; then
  pass_f F50 "APO tap (BTN1-6)"
else
  fail_f F50 "APO tap (BTN1-6)" "APO mode NHD/APO cmds + BTN1-6=2" "state=$(summarize_panel "$st_out") nhd=${got_n:-?} apo=${got_a:-?}"
fi

# --- Camera Modes & Volume (BTN2) ---

run_cam_btn() {
  local feat="$1" label="$2" path="$3" mode="$4" btn_on="$5"
  local got_a="" st_out=""
  local exp_apo="[\"SET CAMERA_MODE ${mode}\"]"
  local exp_st
  exp_st="$(python3 -c '
import json, sys
b = sys.argv[1]
print(json.dumps({p: ("2" if p == b else "1") for p in ["BTN2-1","BTN2-2","BTN2-3","BTN2-4","BTN2-7"]}))
' "$btn_on")"
  sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
  "$NR" press 1 "$path" 100 >/dev/null
  if st_out="$(check_panel_statuses "$exp_st" 3)" && \
     got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 8 "$exp_apo")"; then
    pass_f "$feat" "$label"
  else
    fail_f "$feat" "$label" "$exp_apo + ${btn_on}=2" "state=$(summarize_panel "$st_out") apo=${got_a:-?}"
  fi
}

run_cam_btn F52 "Camera Auto Framing (BTN2-1)" BTN2-1 AUTO_FRAMING BTN2-1
run_cam_btn F53 "Camera Presenter Tracking (BTN2-2)" BTN2-2 PRESENTER_TRACKING BTN2-2
run_cam_btn F54 "Camera Gallery (BTN2-3)" BTN2-3 INDIVIDUALS_GALLERY BTN2-3
run_cam_btn F55 "Camera Speaker Tracking (BTN2-4)" BTN2-4 SPEAKER_TRACKING BTN2-4

# F58 Manual tap (BTN2-7 < 600ms) -> NORMAL (preset was cleared by non-NORMAL modes above)
got_a=""
"$NR" sim send apo-vx20 "CAMERA_MODE AUTO_FRAMING" >/dev/null
sleep 1
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN2-7 150 >/dev/null
EXP_F58_ST='{"BTN2-1":"1","BTN2-2":"1","BTN2-3":"1","BTN2-4":"1","BTN2-7":"2"}'
if st_out="$(check_panel_statuses "$EXP_F58_ST" 3)" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 8 '["SET CAMERA_MODE NORMAL"]')"; then
  pass_f F58 "Camera Manual tap (BTN2-7)"
else
  fail_f F58 "Camera Manual tap (BTN2-7)" "SET CAMERA_MODE NORMAL + BTN2-7=2" "state=$(summarize_panel "$st_out") apo=${got_a:-?}"
fi

# F59 Preset 1 hold (BTN2-7 >= 600ms)
got_a=""
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN2-7 800 >/dev/null
EXP_F59_APO='["SET CAMERA_MODE NORMAL","SET CAMERA_PRESET_LOAD 1"]'
EXP_F59_ST='{"BTN2-1":"1","BTN2-2":"1","BTN2-3":"1","BTN2-4":"1","BTN2-7":"3"}'
if st_out="$(check_panel_statuses "$EXP_F59_ST" 3)" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 10 "$EXP_F59_APO")" && \
   python3 -c 'import json,sys; c=json.loads(sys.argv[1]); i=c.index("SET CAMERA_PRESET_LOAD 1"); sys.exit(1 if "SET CAMERA_MODE NORMAL" in c[i+1:] else 0)' "$got_a"; then
  pass_f F59 "Camera Preset 1 hold (BTN2-7, no tap on release)"
else
  fail_f F59 "Camera Preset 1 hold (BTN2-7, no tap on release)" "$EXP_F59_APO + BTN2-7=3 (no trailing NORMAL)" "state=$(summarize_panel "$st_out") apo=${got_a:-?}"
fi
CAM_HOLD_TS="$SECONDS"

# F56 Volume Up hold-to-repeat + release stop (BTN2-5)
# Commands queue behind the APO poll (1 msg/s pace), so count after the queue has drained:
# at least 3 steps while held, nothing new in the last 3 s window, and well below the 10 s safety stop.
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" event 1 BTN2-5 Push >/dev/null
sleep 4
"$NR" event 1 BTN2-5 Release >/dev/null
sleep 2
cnt_prev=-1; cnt_now=0; cnt_post=1; settle_try=0
while [ "$settle_try" -lt 8 ]; do
  sim_snapshot apo-vx20 "$WORK_DIR/apo-a.json"
  cnt_now="$(python3 -c 'import json,sys; print(sum(1 for s in json.loads(sys.argv[1]) if s=="SET AUDOUT_VOLUME INC"))' "$(sim_delta_in "$WORK_DIR/apo-b.json" "$WORK_DIR/apo-a.json")")"
  if [ "$cnt_now" -eq "$cnt_prev" ]; then
    cnt_post=0
    break
  fi
  cnt_prev="$cnt_now"
  settle_try=$((settle_try + 1))
  sleep 3
done
if [ "$cnt_now" -ge 3 ] && [ "$cnt_now" -le 7 ] && [ "$cnt_post" -eq 0 ]; then
  pass_f F56 "Volume Up hold-to-repeat + release stop (BTN2-5)"
else
  fail_f F56 "Volume Up hold-to-repeat + release stop (BTN2-5)" "3..7 INC then none new" "total=$cnt_now settled_after_tries=$settle_try"
fi

# F57 Volume Down hold-to-repeat + release stop (BTN2-6)
# Commands queue behind the APO poll (1 msg/s pace), so count after the queue has drained:
# at least 3 steps while held, nothing new in the last 3 s window, and well below the 10 s safety stop.
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" event 1 BTN2-6 Push >/dev/null
sleep 4
"$NR" event 1 BTN2-6 Release >/dev/null
sleep 2
cnt_prev=-1; cnt_now=0; cnt_post=1; settle_try=0
while [ "$settle_try" -lt 8 ]; do
  sim_snapshot apo-vx20 "$WORK_DIR/apo-a.json"
  cnt_now="$(python3 -c 'import json,sys; print(sum(1 for s in json.loads(sys.argv[1]) if s=="SET AUDOUT_VOLUME DEC"))' "$(sim_delta_in "$WORK_DIR/apo-b.json" "$WORK_DIR/apo-a.json")")"
  if [ "$cnt_now" -eq "$cnt_prev" ]; then
    cnt_post=0
    break
  fi
  cnt_prev="$cnt_now"
  settle_try=$((settle_try + 1))
  sleep 3
done
if [ "$cnt_now" -ge 3 ] && [ "$cnt_now" -le 7 ] && [ "$cnt_post" -eq 0 ]; then
  pass_f F57 "Volume Down hold-to-repeat + release stop (BTN2-6)"
else
  fail_f F57 "Volume Down hold-to-repeat + release stop (BTN2-6)" "3..7 DEC then none new" "total=$cnt_now settled_after_tries=$settle_try"
fi

# --- Wait for Feedback Hold Windows to Expire, then Verify F60/F61 Device-Driven Feedback ---

wait_until=$((WAKE_TS + 17))
if [ $((CAM_HOLD_TS + 10)) -gt "$wait_until" ]; then
  wait_until=$((CAM_HOLD_TS + 10))
fi
while [ "$SECONDS" -lt "$wait_until" ]; do
  sleep 1
done

"$NR" sim send nhd-ctl "in2-collab out1-main" "in1-present out2-collab" >/dev/null
ok_f60_a=0; check_panel_statuses '{"BTN1-1":"1","BTN1-2":"2","BTN1-5":"2","BTN1-6":"1"}' 4 >/dev/null && ok_f60_a=1
"$NR" sim send nhd-ctl "null out2-collab" >/dev/null
ok_f60_b=0; check_panel_statuses '{"BTN1-1":"1","BTN1-2":"1","BTN1-5":"2","BTN1-6":"2"}' 4 >/dev/null && ok_f60_b=1
"$NR" sim send nhd-ctl "null out1-main" >/dev/null
ok_f60_c=0; check_panel_statuses '{"BTN1-1":"1","BTN1-2":"1","BTN1-5":"1","BTN1-6":"1"}' 4 >/dev/null && ok_f60_c=1
if [ "$ok_f60_a" -eq 1 ] && [ "$ok_f60_b" -eq 1 ] && [ "$ok_f60_c" -eq 1 ]; then
  pass_f F60 "Home feedback from NHD device replies"
else
  fail_f F60 "Home feedback from NHD device replies" "Collab->APO->Sleep states" "collab=$ok_f60_a apo=$ok_f60_b sleep=$ok_f60_c"
fi

"$NR" sim send apo-vx20 "CAMERA_MODE INDIVIDUALS_GALLERY" >/dev/null
ok_f61_a=0; check_panel_statuses '{"BTN2-3":"2","BTN2-7":"1"}' 4 >/dev/null && ok_f61_a=1
# Leaving NORMAL resets apo.preset to "none" through Only real changes, so re-recalling Preset 1 passes rbe directly.
"$NR" sim send apo-vx20 "CAMERA_MODE NORMAL" >/dev/null
ok_f61_n=0; check_panel_statuses '{"BTN2-3":"1","BTN2-7":"2"}' 4 >/dev/null && ok_f61_n=1
"$NR" sim send apo-vx20 "CAMERA_PRESET_LOAD 1" >/dev/null
ok_f61_b=0; check_panel_statuses '{"BTN2-3":"1","BTN2-7":"3"}' 4 >/dev/null && ok_f61_b=1
if [ "$ok_f61_a" -eq 1 ] && [ "$ok_f61_n" -eq 1 ] && [ "$ok_f61_b" -eq 1 ]; then
  pass_f F61 "Camera feedback from APO device replies (Preset 1 re-recall fixed)"
else
  fail_f F61 "Camera feedback from APO device replies" "Gallery(1)->Normal(2)->Preset1(3)" "gallery=$ok_f61_a normal=$ok_f61_n preset1=$ok_f61_b"
fi

# --- Device-Tab Direct Test Injects (F62-F73) ---

run_inject_group() {
  local feat="$1" label="$2" sim="$3" timeout_s="$4" pairs_json="$5"
  local all_ok=1 detail=""
  local items
  items="$(python3 -c 'import json,sys; print("\n".join(json.dumps(x) for x in json.loads(sys.argv[1])))' "$pairs_json")"
  local item iid exp_json got
  while IFS= read -r item; do
    [ -z "$item" ] && continue
    iid="$(python3 -c 'import json,sys; print(json.loads(sys.argv[1])["id"])' "$item")"
    exp_json="$(python3 -c 'import json,sys; print(json.dumps(json.loads(sys.argv[1])["cmds"]))' "$item")"
    sim_snapshot "$sim" "$WORK_DIR/inj-b.json"
    http_post_inject "$iid" || { all_ok=0; detail="inject $iid HTTP error"; break; }
    if ! got="$(wait_sim_cmds "$sim" "$WORK_DIR/inj-b.json" "$timeout_s" "$exp_json")"; then
      all_ok=0
      detail="inject $iid expected $exp_json got $got"
      break
    fi
  done <<EOF
$items
EOF
  if [ "$all_ok" -eq 1 ]; then
    pass_f "$feat" "$label"
  else
    fail_f "$feat" "$label" "$pairs_json" "$detail"
  fi
}

run_inject_group F62 "NHD Route to OUT1-MAIN injects" nhd-ctl 5 '[
  {"id":"4e4867c5807d259e","cmds":["matrix set IN1-PRESENT OUT1-MAIN"]},
  {"id":"4e488a2cb3308afb","cmds":["matrix set IN2-COLLAB OUT1-MAIN"]},
  {"id":"4e48df37037d5d28","cmds":["matrix set null OUT1-MAIN"]}
]'
run_inject_group F63 "NHD Camera USB inject" nhd-ctl 5 '[
  {"id":"4e486480d9166b15","cmds":["matrix usb set IN1-PRESENT USB1-Camera"]}
]'
run_inject_group F64 "NHD CEC Display Power injects" nhd-ctl 5 '[
  {"id":"4e48656b41ec9b3e","cmds":["config set device cec onetouchplay OUT1-MAIN"]},
  {"id":"4e486183ad5cd4f1","cmds":["config set device cec standby OUT1-MAIN"]}
]'
run_inject_group F65 "NHD IN1-PRESENT Input Port injects" nhd-ctl 5 '[
  {"id":"4e48cbf819299fd2","cmds":["config set device info video_source_switch=hdmi IN1-PRESENT"]},
  {"id":"4e4831a03ab3c8bc","cmds":["config set device info video_source_switch=usb-c IN1-PRESENT"]}
]'
run_inject_group F66 "NHD Route to OUT2-COLLAB injects" nhd-ctl 5 '[
  {"id":"4e48dafd63e91d82","cmds":["matrix set IN1-PRESENT OUT2-COLLAB"]},
  {"id":"4e4887c5526da9a9","cmds":["matrix set null OUT2-COLLAB"]}
]'

run_inject_group F67 "APO Camera Mode injects" apo-vx20 8 '[
  {"id":"8b09831cf635c345","cmds":["SET CAMERA_MODE NORMAL"]},
  {"id":"40891e3a08e9a02b","cmds":["SET CAMERA_MODE AUTO_FRAMING"]},
  {"id":"0d3f0bd3004e6b76","cmds":["SET CAMERA_MODE SPEAKER_TRACKING"]},
  {"id":"1e8f286e1c3d3aa9","cmds":["SET CAMERA_MODE PRESENTER_TRACKING"]},
  {"id":"f2c4c0e1dfcb15fd","cmds":["SET CAMERA_MODE INDIVIDUALS_GALLERY"]}
]'
run_inject_group F68 "APO Speaker Volume injects" apo-vx20 8 '[
  {"id":"53b248d168d4fff1","cmds":["SET AUDOUT_VOLUME INC"]},
  {"id":"d7f9ecc8657f979f","cmds":["SET AUDOUT_VOLUME DEC"]}
]'
run_inject_group F69 "APO Camera Presets injects" apo-vx20 10 '[
  {"id":"ba1313422a813dc4","cmds":["SET CAMERA_MODE NORMAL","SET CAMERA_PRESET_LOAD 1"]},
  {"id":"b5e8a4cd3c649116","cmds":["SET CAMERA_MODE NORMAL","SET CAMERA_PRESET_LOAD 2"]},
  {"id":"fdafde4bda2c7512","cmds":["SET CAMERA_MODE NORMAL","SET CAMERA_PRESET_LOAD 3"]},
  {"id":"633bc04b303adbcc","cmds":["SET CAMERA_MODE NORMAL","SET CAMERA_PRESET_LOAD 4"]}
]'
run_inject_group F70 "APO Audio Output injects" apo-vx20 8 '[
  {"id":"98622933d703acc6","cmds":["SET AUDOUT_TYPE SPEAKER"]},
  {"id":"283b3849bfaac21b","cmds":["SET AUDOUT_TYPE HDMI_PRIORITY"]},
  {"id":"58267eb4b41acf78","cmds":["SET AUDOUT_TYPE ALL"]}
]'
run_inject_group F71 "APO Microphone Source injects" apo-vx20 8 '[
  {"id":"d1c1da188339e712","cmds":["SET MIC_SRC LOCAL"]},
  {"id":"2c473993f29d56f8","cmds":["SET MIC_SRC EXTEND"]},
  {"id":"37a51e2e18e8ac13","cmds":["SET MIC_SRC AUTO"]}
]'
run_inject_group F72 "APO BYOD Casting injects" apo-vx20 8 '[
  {"id":"ba98483b6bc9edb0","cmds":["SET BYOD_EN ON"]},
  {"id":"0be1745559d3d773","cmds":["SET BYOD_EN OFF"]}
]'
run_inject_group F73 "APO Guide Screen OSD injects" apo-vx20 8 '[
  {"id":"3a7d125c66605d23","cmds":["SET SHOWOSD GUIDE ON"]},
  {"id":"6acfe6d908dc2e9d","cmds":["SET SHOWOSD GUIDE OFF"]}
]'

# --- Kodi Controls (F74-F85) ---

run_kodi_btn() {
  local feat="$1" label="$2" path="$3" hold="$4" exp_json="$5"
  sim_snapshot kodi "$WORK_DIR/kodi-b.json"
  "$NR" press 1 "$path" "$hold" >/dev/null
  if got="$(wait_sim_kodi_cmds "$WORK_DIR/kodi-b.json" 6 "$exp_json")"; then
    pass_f "$feat" "$label"
  else
    fail_f "$feat" "$label" "$exp_json" "$got"
  fi
}

run_kodi_btn F74 "Kodi Up" Up 100 '[{"method":"Input.Up"}]'
run_kodi_btn F75 "Kodi Down" Down 100 '[{"method":"Input.Down"}]'
run_kodi_btn F76 "Kodi Left" Left 100 '[{"method":"Input.Left"}]'
run_kodi_btn F77 "Kodi Right" Right 100 '[{"method":"Input.Right"}]'
run_kodi_btn F78 "Kodi Context" Context 100 '[{"method":"Input.ContextMenu"}]'
run_kodi_btn F79 "Kodi Back" Back 100 '[{"method":"Input.Back"}]'
run_kodi_btn F80 "Kodi OSD" OSD 100 '[{"method":"Input.ShowOSD"}]'
run_kodi_btn F81 "Kodi Select tap" Select 150 '[{"method":"Input.Select"}]'
sim_snapshot kodi "$WORK_DIR/kodi-b.json"
"$NR" press 1 Select 800 >/dev/null
if got="$(wait_sim_kodi_cmds "$WORK_DIR/kodi-b.json" 6 '[{"method":"Input.ContextMenu"}]')" && \
   python3 -c 'import json,sys; ms=[json.loads(x).get("method") for x in json.loads(sys.argv[1])]; sys.exit(0 if "Input.ContextMenu" in ms and "Input.Select" not in ms else 1)' "$got"; then
  pass_f F82 "Kodi Select hold (no tap on release)"
else
  fail_f F82 "Kodi Select hold (no tap on release)" "Input.ContextMenu without Input.Select" "${got:-?}"
fi
run_kodi_btn F83 "Kodi Play 500" 500 100 '[{"method":"Player.Open","params":{"item":{"file":"/var/home/ryan/Videos/500.mp4"}}}]'
run_kodi_btn F84 "Kodi Play Control" Control 100 '[{"method":"Player.Open","params":{"item":{"file":"/var/home/ryan/Videos/Control.mp4"}}}]'

sim_snapshot kodi "$WORK_DIR/kodi-b.json"
http_post_inject 3fbec47af4a09386
EXP_F85='[{"method":"GUI.ShowNotification","params":{"title":"Node-RED","message":"Hello from WyreStorm"}}]'
if got="$(wait_sim_kodi_cmds "$WORK_DIR/kodi-b.json" 6 "$EXP_F85")"; then
  pass_f F85 "Kodi Test Notification (Hello)"
else
  fail_f F85 "Kodi Test Notification (Hello)" "$EXP_F85" "$got"
fi

# --- Unsolicited Replies & Parser Tests (F10-F44) ---

# Wait 4s so any earlier NHD Poll Now collapse timer is clear before testing F14 and F15
sleep 4
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
"$NR" sim send nhd-ctl "matrix set IN1-PRESENT OUT1-MAIN" >/dev/null
if got="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 8 "$NHD_POLL_EXP")"; then
  pass_f F14 "NHD parser matrix set mirror triggers Poll Now"
else
  fail_f F14 "NHD parser matrix set mirror triggers Poll Now" "$NHD_POLL_EXP" "$got"
fi

sleep 4
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
"$NR" sim send nhd-ctl "notify video 1" >/dev/null
if got="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 8 "$NHD_POLL_EXP")"; then
  pass_f F15 "NHD parser notify triggers Poll Now"
else
  fail_f F15 "NHD parser notify triggers Poll Now" "$NHD_POLL_EXP" "$got"
fi

# Unwired parser rules (drop / ack / ignore) have no output, so the observable contract is
# "the line is consumed and nothing in global.<device> changes".
check_inert() {
  local fid="$1" desc="$2" dev="$3" sim="$4"
  shift 4
  if [ "$CONTEXT_OK" -ne 1 ]; then
    skip_f "$fid" "context inspection endpoint /context/global unavailable"
    return 0
  fi
  local g_before g_after try=0
  # A periodic device poll can change global.<dev> between the two reads; retry before failing.
  while [ "$try" -lt 3 ]; do
    try=$((try + 1))
    g_before="$(parse_global_val "$(get_global_json "$dev")")" || g_before="{}"
    "$NR" sim send "$sim" "$@" >/dev/null
    sleep 1
    g_after="$(parse_global_val "$(get_global_json "$dev")")" || g_after="{}"
    [ "$g_before" = "$g_after" ] && break
  done
  if [ "$g_before" = "$g_after" ] && [ "$g_before" != "{}" ]; then
    pass_f "$fid" "$desc (line consumed, global.$dev unchanged)"
  else
    fail_f "$fid" "$desc" "global.$dev unchanged" "before=$g_before after=$g_after"
  fi
}

check_inert F10 "NHD blank line dropped" nhd nhd-ctl ""
skip_f F11 "debug-only branch (^unknown command -> debug node): only a Node-RED debug message, not observable via sim, state or context"
check_inert F12 "NHD Welcome banner ack" nhd nhd-ctl "Welcome to NetworkHD"
check_inert F13 "NHD matrix information header ack" nhd nhd-ctl "matrix information:"
check_inert F16 "NHD CEC notify ack (rule 8)" nhd nhd-ctl "config set device cec notify on OUT1-MAIN"
check_inert F21 "APO blank line dropped" apo apo-vx20 ""
check_inert F32 "APO REBOOT ack" apo apo-vx20 "REBOOT"
check_inert F36 "Kodi blank key dropped" kodi kodi '{"jsonrpc":"2.0"}'
skip_f F37 "debug-only branch (^error$ -> debug node): only a Node-RED debug message, not observable via sim, state or context"
check_inert F38 "Kodi id=1 command ack" kodi kodi '{"jsonrpc":"2.0","id":1,"result":"OK"}'
check_inert F43 "Kodi other notification ignored" kodi kodi '{"jsonrpc":"2.0","method":"GUI.OnScreensaverActivated","params":{"data":null,"sender":"xbmc"}}'

if [ "$CONTEXT_OK" -eq 1 ]; then
  # NHD context parser checks (F17, F18, F19, F20)
  "$NR" sim send nhd-ctl \
    "config set device info video_source_switch=usb-c IN1-PRESENT" \
    "devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN" \
    "in1-present out1-main" >/dev/null
  sleep 1
  nhd_g="$(parse_global_val "$(get_global_json nhd)")" || nhd_g="{}"
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("inputPort",{}).get("in1")=="usb-c" else 1)' "$nhd_g"; then
    pass_f F17 "NHD parser video_source_switch"
  else
    fail_f F17 "NHD parser video_source_switch" "inputPort.in1=usb-c" "$nhd_g"
  fi
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("endpointsOnline")==["in1","in2","out1"] else 1)' "$nhd_g"; then
    pass_f F18 "NHD parser devicelist"
  else
    fail_f F18 "NHD parser devicelist" "endpointsOnline=[in1,in2,out1]" "$nhd_g"
  fi
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("routes",{}).get("out1")=="in1" else 1)' "$nhd_g"; then
    pass_f F19 "NHD parser TX/RX route line"
  else
    fail_f F19 "NHD parser TX/RX route line" "routes.out1=in1" "$nhd_g"
  fi
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("online") is True else 1)' "$nhd_g"; then
    pass_f F20 "NHD Online Parser (global.nhd.online)"
  else
    fail_f F20 "NHD Online Parser (global.nhd.online)" "online=true" "$nhd_g"
  fi
  "$NR" sim send nhd-ctl "config set device cec standby OUT1-MAIN" >/dev/null
  sleep 1
  nhd_g="$(parse_global_val "$(get_global_json nhd)")" || nhd_g="{}"
  ok_cec_stby=0
  python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("displayPower",{}).get("out1")=="standby" else 1)' "$nhd_g" && ok_cec_stby=1
  "$NR" sim send nhd-ctl "config set device cec onetouchplay OUT1-MAIN" >/dev/null
  sleep 1
  nhd_g="$(parse_global_val "$(get_global_json nhd)")" || nhd_g="{}"
  ok_cec_on=0
  python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("displayPower",{}).get("out1")=="on" else 1)' "$nhd_g" && ok_cec_on=1
  if [ "$ok_cec_stby" -eq 1 ] && [ "$ok_cec_on" -eq 1 ]; then
    pass_f F16 "NHD CEC displayPower tracking (rule 7)"
  else
    fail_f F16 "NHD CEC displayPower tracking (rule 7)" "standby->on" "standby=$ok_cec_stby on=$ok_cec_on raw=$nhd_g"
  fi

  # --- NHD discovery: config get name -> global.nhd.endpoints / ids / problems
  # Each case rewrites the simulator's saved aliases, runs one discovery and checks global.nhd.
  E4_MAP_PRED='g["endpoints"]=={"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and g["ids"]=={"in1-present":"in1","in2-collab":"in2","out1-main":"out1","out2-collab":"out2","usb1-camera":"usb1"} and g["problems"]==[]'
  disc_case() {
    local fid="$1" label="$2" aliases="$3" pred="$4" want_fill="$5" want_text="$6" got st
    "$NR" sim set nhd-ctl aliases "$aliases" >/dev/null
    nhd_discover
    if ! got="$(nhd_wait "$pred" 8)"; then
      fail_f "$fid" "$label" "$pred" "$got"
      return 0
    fi
    if ! st="$(nhd_status_wait "$want_fill" "$want_text" 5)"; then
      fail_f "$fid" "$label (NHD problems status)" "$want_fill / dot / $want_text" "$st"
      return 0
    fi
    pass_f "$fid" "$label"
  }
  disc_case DISC-MAP "Discovery maps IN<n>/OUT<n>/USB<n> to aliases, ids and no problems" "$E4_ALIASES" "$E4_MAP_PRED" green "endpoints ok"
  disc_case DISC-SIZE "Discovery reports found count != NHD_OUTPUTS" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"IN2-COLLAB","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'g["problems"]==["found 1 output(s) (OUT<n>), NHD_OUTPUTS is 2"] and g["endpoints"]["outputs"]=={"1":"OUT1-MAIN"}' \
    red "1 problem(s)"
  disc_case DISC-GAP "Discovery reports a gap in the numbering (IN1, IN3)" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"IN3-COLLAB","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'g["problems"]==["IN2 is missing (numbering has a gap)"] and sorted(g["endpoints"]["inputs"])==["1","3"]' \
    red "1 problem(s)"
  disc_case DISC-DUP "Discovery reports a duplicate number and ignores both endpoints" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"IN2-COLLAB","NHD-500-TX-E4A000000009":"in1-extra","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'any(p.startswith("IN1 is used by") for p in g["problems"]) and "1" not in g["endpoints"]["inputs"] and "2" in g["endpoints"]["inputs"]' \
    red "1 problem(s)"
  disc_case DISC-MISMATCH "Discovery reports OUT on a TX and IN on an RX hostname" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"OUT2-COLLAB","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"IN2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'any("OUT needs an RX or TRX endpoint" in p and "NHD-500-TX-E4A000000002 is TX" in p for p in g["problems"]) and any("IN needs a TX or TRX endpoint" in p and "NHD-500-RX-E4A000000004 is RX" in p for p in g["problems"])' \
    red "4 problem(s)"
  disc_case DISC-UNREC "Discovery lists null and unmatched aliases by hostname" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"IN2-COLLAB","NHD-500-TX-E4A000000006":"SOURCE9","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"null","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    '"NHD-500-RX-E4A000000004: unrecognised alias null" in g["problems"] and "NHD-500-TX-E4A000000006: unrecognised alias SOURCE9" in g["problems"]' \
    red "3 problem(s)"
  disc_case DISC-SPACE "Discovery reports an alias containing spaces as unrecognised and excludes it" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TXv2-E4A000000002":"IN2-COLLAB","NHD-500-TX-E4A000000006":"IN3-West Hall","NHD-500-RXv2-E4A000000003":"OUT1-MAIN","NHD-500-RXv2-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'g["problems"]==["NHD-500-TX-E4A000000006: unrecognised alias IN3-West Hall"] and g["endpoints"]=={"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and g["ids"]=={"in1-present":"in1","in2-collab":"in2","out1-main":"out1","out2-collab":"out2","usb1-camera":"usb1"} and "3" not in g["endpoints"]["inputs"] and "in3" not in g["ids"].values()' \
    red "1 problem(s)"
  disc_case DISC-TRX "Discovery accepts a TRX hostname as input or output" \
    '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TX-E4A000000002":"IN2-COLLAB","NHD-600-TRX-E4A00000000C":"IN3-trx","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"OUT2-COLLAB","NHD-600-TRX-E4A00000000D":"out3-trx","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' \
    'g["endpoints"]["inputs"].get("3")=="IN3-trx" and g["endpoints"]["outputs"].get("3")=="out3-trx" and not any("needs" in p for p in g["problems"])' \
    red "2 problem(s)"

  # curly apostrophe (API 6.7 prints it as ’) on one unsolicited alias line
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  nhd_wait "$E4_MAP_PRED" 8 >/dev/null || true
  "$NR" sim send nhd-ctl "NHD-500-TX-E4A00000000B’s alias is IN3-CURLY" >/dev/null
  if got="$(nhd_wait 'g["endpoints"]["inputs"].get("3")=="IN3-CURLY"' 8)"; then
    pass_f DISC-CURLY "Discovery accepts the ’ apostrophe variant of the alias line"
  else
    fail_f DISC-CURLY "Discovery accepts the ’ apostrophe variant of the alias line" "inputs.3=IN3-CURLY" "$got"
  fi

  # unknown endpoint: IN1 has no alias -> Presentation Mode sends nothing, raises a problem, feedback stays inactive
  "$NR" sim set nhd-ctl aliases '{"NHD-510-TX-E4A000000001":"null","NHD-500-TX-E4A000000002":"IN2-COLLAB","NHD-500-RX-E4A000000003":"OUT1-MAIN","NHD-500-RX-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}' >/dev/null
  nhd_discover
  nhd_wait '"1" not in g["endpoints"]["inputs"]' 8 >/dev/null || true
  "$NR" sim send nhd-ctl "null out1-main" >/dev/null
  check_panel_statuses '{"BTN1-1":"1"}' 6 >/dev/null || true
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-unk-b.json"
  "$NR" press 1 BTN1-1 100 >/dev/null
  ok_unk_pending=0; check_panel_statuses '{"BTN1-1":"2"}' 2 >/dev/null && ok_unk_pending=1
  ok_unk_prob=0; nhd_wait 'any(p=="no alias for IN1" for p in g["problems"])' 6 >/dev/null && ok_unk_prob=1
  ok_unk_status=0; unk_st="$(nhd_status_wait red "4 problem(s)" 5)" && ok_unk_status=1
  sleep 3
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-unk-a.json"
  ok_unk_nosend=0
  python3 -c '
import json, sys
sent = json.loads(sys.argv[1])
sys.exit(1 if any(s.startswith("matrix set") or s.startswith("matrix usb set") for s in sent) else 0)
' "$(sim_delta_in "$WORK_DIR/nhd-unk-b.json" "$WORK_DIR/nhd-unk-a.json")" && ok_unk_nosend=1
  ok_unk_inactive=0; check_panel_statuses '{"BTN1-1":"1"}' 14 >/dev/null && ok_unk_inactive=1
  if [ "$ok_unk_pending" -eq 1 ] && [ "$ok_unk_prob" -eq 1 ] && [ "$ok_unk_status" -eq 1 ] && [ "$ok_unk_nosend" -eq 1 ] && [ "$ok_unk_inactive" -eq 1 ]; then
    pass_f DISC-UNKNOWN "Unknown endpoint: command not sent, 'no alias for IN1' raised, status red 4 problem(s), feedback times out inactive"
  else
    fail_f DISC-UNKNOWN "Unknown endpoint handling" "pending+problem+status(red 4)+nosend+inactive" "pending=$ok_unk_pending problem=$ok_unk_prob status=$ok_unk_status($unk_st) nosend=$ok_unk_nosend inactive=$ok_unk_inactive"
  fi
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  if ! got="$(nhd_wait "$E4_MAP_PRED" 8)"; then
    fail_f DISC-CLEAR "A later discovery clears the problem" "$E4_MAP_PRED" "$got"
  elif ! clr_st="$(nhd_status_wait green "endpoints ok" 5)"; then
    fail_f DISC-CLEAR "A later discovery clears the problem (NHD problems status)" "green / dot / endpoints ok" "$clr_st"
  else
    pass_f DISC-CLEAR "A later discovery that finds the endpoint again clears the problem (status green endpoints ok)"
  fi

  # alias rename in the NetworkHD Console is picked up at the next discovery; commands use the new alias
  "$NR" sim set nhd-ctl aliases "${E4_ALIASES/OUT1-MAIN/OUT1-LOUNGE}" >/dev/null
  nhd_discover
  ok_ren_map=0; nhd_wait 'g["endpoints"]["outputs"].get("1")=="OUT1-LOUNGE" and g["problems"]==[]' 8 >/dev/null && ok_ren_map=1
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-ren-b.json"
  http_post_inject 4e48656b41ec9b3e
  ok_ren_cmd=0; wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-ren-b.json" 5 '["config set device cec onetouchplay OUT1-LOUNGE"]' >/dev/null && ok_ren_cmd=1
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  ok_ren_back=0; nhd_wait "$E4_MAP_PRED" 8 >/dev/null && ok_ren_back=1
  if [ "$ok_ren_map" -eq 1 ] && [ "$ok_ren_cmd" -eq 1 ] && [ "$ok_ren_back" -eq 1 ]; then
    pass_f DISC-RENAME "Alias rename picked up at the next discovery (commands use OUT1-LOUNGE), restored afterwards"
  else
    fail_f DISC-RENAME "Alias rename" "map+command+restore" "map=$ok_ren_map cmd=$ok_ren_cmd restore=$ok_ren_back"
  fi

  # APO context parser checks (F22-F31, F33-F35)
  # The 30 s APO poll runs almost continuously (10 GETs paced 2.5 s apart); its GET replies carry
  # the sim's own values and can land after our injected lines. Re-send the whole set (up to 4
  # times) until one read shows every line applied.
  apo_try=0
  apo_g="{}"
  while [ "$apo_try" -lt 4 ]; do
    apo_try=$((apo_try + 1))
    "$NR" sim send apo-vx20 \
      "STANDBY OFF" \
      "CAMERA_MODE SPEAKER_TRACKING" \
      "CAMERA_MODE NORMAL" \
      "CAMERA_PRESET_LOAD 2" \
      "AUDOUT_VOLUME 55" \
      "AUDOUT_TYPE ALL" \
      "MIC_SRC AUTO" \
      "VIDIN_SIG IN1 VALID" \
      "VIDOUT_CONNECT OUT1 CONNECTED" \
      "BYOD_EN ON" \
      "SHOWOSD GUIDE OFF" \
      "AUTO_STANDBY_FN ON" \
      "SW IN2 OUT1" >/dev/null
    sleep 2
    apo_g="$(parse_global_val "$(get_global_json apo)")" || apo_g="{}"
    if python3 -c '
import json, sys
d = json.loads(sys.argv[1])
ok = (d.get("power") == "ON" and d.get("cameraMode") == "NORMAL" and d.get("preset") == "2"
      and d.get("volume") == 55 and d.get("audioOutput") == "ALL" and d.get("micSource") == "AUTO"
      and d.get("inputSignal", {}).get("in1") is True and d.get("outputConnected", {}).get("out1") is True
      and d.get("byodEnabled") is True and d.get("osd", {}).get("guide") is False
      and d.get("autoStandby") == "ON" and d.get("output", {}).get("out1") == "IN2")
sys.exit(0 if ok else 1)
' "$apo_g"; then
      break
    fi
  done
  check_apo_kv() {
    local feat="$1" label="$2" expr="$3" want="$4"
    if python3 -c "import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if (${expr}) else 1)" "$apo_g"; then
      pass_f "$feat" "$label"
    else
      fail_f "$feat" "$label" "$want" "$apo_g"
    fi
  }
  check_apo_kv F22 "APO parser STANDBY OFF -> ON" 'd.get("power") == "ON"' "power=ON"
  check_apo_kv F23 "APO parser CAMERA_MODE" 'd.get("cameraMode") == "NORMAL"' "cameraMode=NORMAL"
  check_apo_kv F24 "APO parser CAMERA_PRESET_LOAD" 'd.get("preset") == "2"' "preset=2"
  check_apo_kv F25 "APO parser AUDOUT_VOLUME" 'd.get("volume") == 55' "volume=55"
  check_apo_kv F26 "APO parser AUDOUT_TYPE" 'd.get("audioOutput") == "ALL"' "audioOutput=ALL"
  check_apo_kv F27 "APO parser MIC_SRC" 'd.get("micSource") == "AUTO"' "micSource=AUTO"
  check_apo_kv F28 "APO parser VIDIN_SIG" 'd.get("inputSignal", {}).get("in1") is True' "inputSignal.in1=True"
  check_apo_kv F29 "APO parser VIDOUT_CONNECT" 'd.get("outputConnected", {}).get("out1") is True' "outputConnected.out1=True"
  check_apo_kv F30 "APO parser BYOD_EN" 'd.get("byodEnabled") is True' "byodEnabled=True"
  check_apo_kv F31 "APO parser SHOWOSD" 'd.get("osd", {}).get("guide") is False' "osd.guide=False"
  check_apo_kv F33 "APO parser AUTO_STANDBY_FN" 'd.get("autoStandby") == "ON"' "autoStandby=ON"
  check_apo_kv F34 "APO parser SW" 'd.get("output", {}).get("out1") == "IN2"' "output.out1=IN2"
  check_apo_kv F35 "APO Online Parser (global.apo.online)" 'd.get("online") is True' "online=True"

  # Kodi context & notification parser checks (F39-F42, F44)
  # Test poll_players and poll_app before Player.OnPause triggers a live KODI Poll Now overwrite.
  "$NR" sim send kodi \
    '{"jsonrpc":"2.0","id":"poll_players","result":[{"playerid":1,"type":"video"}]}' \
    '{"jsonrpc":"2.0","id":"poll_app","result":{"volume":42,"muted":false}}' >/dev/null
  sleep 1
  kodi_g="$(parse_global_val "$(get_global_json kodi)")" || kodi_g="{}"
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("player")=="video" else 1)' "$kodi_g"; then
    pass_f F39 "Kodi parser poll_players"
  else
    fail_f F39 "Kodi parser poll_players" "player=video" "$kodi_g"
  fi
  if python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if d.get("volume")==42 and d.get("muted") is False else 1)' "$kodi_g"; then
    pass_f F40 "Kodi parser poll_app"
  else
    fail_f F40 "Kodi parser poll_app" "volume=42,muted=False" "$kodi_g"
  fi

  # The Poll Now branch sits behind "Only real changes", so make playback differ from
  # "paused" first (earlier checks may already have left it paused), and let its poll settle.
  "$NR" sim send kodi '{"jsonrpc":"2.0","method":"Player.OnPlay","params":{"data":{"player":{"playerid":1}}}}' >/dev/null
  sleep 4
  sim_snapshot kodi "$WORK_DIR/kodi-b.json"
  "$NR" sim send kodi '{"jsonrpc":"2.0","method":"Player.OnPause","params":{"data":{"player":{"playerid":1}}}}' >/dev/null
  got="$(wait_sim_kodi_cmds "$WORK_DIR/kodi-b.json" 6 "$KODI_POLL_EXP")" || true
  kodi_g="$(parse_global_val "$(get_global_json kodi)")" || kodi_g="{}"
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("playback")=="paused" else 1)' "$kodi_g"; then
    pass_f F41 "Kodi parser Player.OnPause stores playback=paused"
  else
    fail_f F41 "Kodi parser Player.OnPause stores playback=paused" "playback=paused" "state=$kodi_g"
  fi
  if [ -n "$got" ] && python3 -c 'import json,sys; ms=[json.loads(x).get("method") for x in json.loads(sys.argv[1])]; sys.exit(0 if "Player.GetActivePlayers" in ms and "Application.GetProperties" in ms else 1)' "$got"; then
    pass_f F41 "Kodi Player.OnPause triggers Poll Now (poll sent)"
  else
    fail_f F41 "Kodi Player.OnPause triggers Poll Now (poll sent)" "Player.GetActivePlayers + Application.GetProperties" "${got:-none}"
  fi

  ok_f42=0
  for _try in 1 2; do
    "$NR" sim send kodi '{"jsonrpc":"2.0","method":"Application.OnVolumeChanged","params":{"data":{"volume":77,"muted":true}}}' >/dev/null
    sleep 1
    kodi_g="$(parse_global_val "$(get_global_json kodi)")" || kodi_g="{}"
    if python3 -c 'import json,sys; d=json.loads(sys.argv[1]); sys.exit(0 if d.get("volume")==77 and d.get("muted") is True else 1)' "$kodi_g"; then
      ok_f42=1
      break
    fi
  done
  if [ "$ok_f42" -eq 1 ]; then
    pass_f F42 "Kodi parser Application.OnVolumeChanged"
  else
    fail_f F42 "Kodi parser Application.OnVolumeChanged" "volume=77,muted=True" "$kodi_g"
  fi
  if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("online") is True else 1)' "$kodi_g"; then
    pass_f F44 "Kodi Online Parser (global.kodi.online)"
  else
    fail_f F44 "Kodi Online Parser (global.kodi.online)" "online=True" "$kodi_g"
  fi
else
  for f in F16 F17 F18 F19 F20 F22 F23 F24 F25 F26 F27 F28 F29 F30 F31 F33 F34 F35 F39 F40 F41 F42 F44; do
    skip_f "$f" "context inspection endpoint /context/global unavailable"
  done
fi

# --- F51 APO with Reboot (BTN1-6 hold >= 600ms, 60s bar reboot delay) ---
got_n="" got_a=""
sim_snapshot nhd-ctl "$WORK_DIR/nhd-b.json"
sim_snapshot apo-vx20 "$WORK_DIR/apo-b.json"
"$NR" press 1 BTN1-6 800 >/dev/null
EXP_F51_APO='["REBOOT","SET SW GUIDE OUT1","SET SHOWOSD GUIDE ON","SET BYOD_EN ON"]'
if st_out="$(check_panel_statuses "$EXP_F50_ST" 3)" && \
   got_n="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b.json" 6 "$EXP_F50_NHD")" && \
   got_a="$(wait_sim_cmds apo-vx20 "$WORK_DIR/apo-b.json" 68 "$EXP_F51_APO")"; then
  pass_f F51 "APO with Reboot hold (BTN1-6, 60s wait)"
else
  fail_f F51 "APO with Reboot hold (BTN1-6, 60s wait)" "NHD + REBOOT + 60s + APO setup" "state=$(summarize_panel "$st_out") nhd=${got_n:-?} apo=${got_a:-?}"
fi

# --- Expect->confirm early clear, timeout re-poll, and Watchdog offline checks ---

# Camera Expect->confirm early clear: confirm AUTO_FRAMING clears pending before 8s
"$NR" sim send apo-vx20 "CAMERA_MODE INDIVIDUALS_GALLERY" >/dev/null
check_panel_statuses '{"BTN2-3":"2"}' 4 >/dev/null || true
sim_snapshot apo-vx20 "$WORK_DIR/apo-ec.json"
"$NR" press 1 BTN2-1 100 >/dev/null
ok_ec_cam_opt=0; check_panel_statuses '{"BTN2-1":"2"}' 2 >/dev/null && ok_ec_cam_opt=1
ok_ec_cam_early=0
if wait_sim_cmds apo-vx20 "$WORK_DIR/apo-ec.json" 4 '["SET CAMERA_MODE AUTO_FRAMING"]' >/dev/null; then
  sleep 1
  "$NR" sim send apo-vx20 "CAMERA_MODE SPEAKER_TRACKING" >/dev/null
  check_panel_statuses '{"BTN2-1":"1","BTN2-4":"2"}' 3 >/dev/null && ok_ec_cam_early=1
fi
if [ "$ok_ec_cam_opt" -eq 1 ] && [ "$ok_ec_cam_early" -eq 1 ]; then
  pass_f EC-CAM "Camera Expect->confirm clears early on device confirmation"
else
  fail_f EC-CAM "Camera Expect->confirm early clear" "opt=1 early=1 (<8s)" "opt=$ok_ec_cam_opt early=$ok_ec_cam_early"
fi

# Home Expect->confirm early clear: multi-command Collaboration confirms early before 8s.
# First send only OUT1 -> IN2 (which alone would read as APO mode: pending must hide that flicker),
# then let the flow's automatic 3 s re-poll (`matrix video get OUT1-MAIN OUT2-COLLAB`) get answered
# by the simulator to confirm Collaboration early; finally OUT2 -> null flips the panel to APO
# within 3 s, which only happens when the expectation was cleared before its 8 s timeout.
"$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL"}' >/dev/null
"$NR" sim send nhd-ctl "null out1-main" "null out2-collab" >/dev/null
check_panel_statuses '{"BTN1-5":"1","BTN1-2":"1"}' 4 >/dev/null || true
sim_snapshot nhd-ctl "$WORK_DIR/nhd-ec.json"
"$NR" press 1 BTN1-2 100 >/dev/null
ok_ec_home_opt=0; check_panel_statuses '{"BTN1-2":"2","BTN1-5":"2"}' 2 >/dev/null && ok_ec_home_opt=1
ok_ec_home_early=0
if wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-ec.json" 6 '["matrix set IN2-COLLAB OUT1-MAIN","matrix set IN1-PRESENT OUT2-COLLAB"]' >/dev/null; then
  "$NR" sim send nhd-ctl "in2-collab out1-main" >/dev/null
  ok_ec_home_flicker=0; check_panel_statuses '{"BTN1-2":"2","BTN1-6":"1"}' 2 >/dev/null && ok_ec_home_flicker=1
  ok_ec_home_conf=0
  if nhd_wait 'g.get("routes",{}).get("out1")=="in2" and g.get("routes",{}).get("out2")=="in1"' 6 >/dev/null; then
    check_panel_statuses '{"BTN1-2":"2","BTN1-6":"1"}' 2 >/dev/null && ok_ec_home_conf=1
  fi
  "$NR" sim send nhd-ctl "null out2-collab" >/dev/null
  if [ "$ok_ec_home_flicker" -eq 1 ] && [ "$ok_ec_home_conf" -eq 1 ] && check_panel_statuses '{"BTN1-2":"1","BTN1-6":"2"}' 3 >/dev/null; then
    ok_ec_home_early=1
  fi
fi
if [ "$ok_ec_home_opt" -eq 1 ] && [ "$ok_ec_home_early" -eq 1 ]; then
  pass_f EC-HOME "Home Expect->confirm clears early (no intermediate APO flicker)"
else
  fail_f EC-HOME "Home Expect->confirm early clear" "opt=1 early=1 (<8s)" "opt=$ok_ec_home_opt early=$ok_ec_home_early flicker=${ok_ec_home_flicker:-?} confirmed=${ok_ec_home_conf:-?}"
fi

# Watchdog / disconnect offline: stop apo-vx20 and verify online=false + Camera buttons drop to 1
"$NR" sim send apo-vx20 "CAMERA_MODE AUTO_FRAMING" >/dev/null
check_panel_statuses '{"BTN2-1":"2"}' 4 >/dev/null || true
"$NR" sim stop apo-vx20 >/dev/null
EXP_CAM_OFF='{"BTN2-1":"1","BTN2-2":"1","BTN2-3":"1","BTN2-4":"1","BTN2-7":"1"}'
ok_wd_panel=0; st_out="$(check_panel_statuses "$EXP_CAM_OFF" 5)" && ok_wd_panel=1
ok_wd_ctx=1
if [ "$CONTEXT_OK" -eq 1 ]; then
  apo_g="$(parse_global_val "$(get_global_json apo)")" || apo_g="{}"
  python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("online") is False else 1)' "$apo_g" || ok_wd_ctx=0
fi
if [ "$ok_wd_panel" -eq 1 ] && [ "$ok_wd_ctx" -eq 1 ]; then
  pass_f WD-OFF "Watchdog/disconnect sets offline and drops Camera buttons to 1"
else
  fail_f WD-OFF "Watchdog/disconnect offline" "BTN2-*=1 + apo.online=false" "panel=$ok_wd_panel ctx=$ok_wd_ctx state=$(summarize_panel "$st_out")"
fi

# Short socket drop (well under the 60 s Watchdog timeout): the Watchdog owns online state, so the
# first reply after apo-vx20 returns must set apo.online back to true (within one 30 s poll) and the
# Camera buttons must show device truth again (at least one active) instead of staying dark.
sleep 3
"$NR" sim start apo-vx20 apo-vx20 "$APO_HOST" >/dev/null
ok_ws_online=0
ok_ws_wait=0
while [ "$ok_ws_wait" -lt 35 ]; do
  if [ "$CONTEXT_OK" -eq 1 ]; then
    apo_g="$(parse_global_val "$(get_global_json apo)")" || apo_g="{}"
    if python3 -c 'import json,sys; sys.exit(0 if json.loads(sys.argv[1]).get("online") is True else 1)' "$apo_g"; then
      ok_ws_online=1
      break
    fi
  fi
  sleep 1
  ok_ws_wait=$((ok_ws_wait + 1))
done
ok_ws_panel=0
st_ws="$("$NR" state 2>/dev/null || echo '{}')"
python3 -c '
import json, sys
btns = json.loads(sys.argv[1]).get("panels", {}).get("1", {}).get("buttons", {})
sys.exit(0 if any(str(btns.get("BTN2-%s" % n, {}).get("status")) == "2" for n in (1, 2, 3, 4, 7)) else 1)
' "$st_ws" && ok_ws_panel=1
if [ "$ok_ws_online" -eq 1 ] && [ "$ok_ws_panel" -eq 1 ]; then
  pass_f WD-SHORT "Short socket drop: Watchdog sets apo.online=true again within one poll (${ok_ws_wait}s) and Camera buttons recover"
else
  fail_f WD-SHORT "Short socket drop recovery" "apo.online=true within 35s + a Camera button active" "online=$ok_ws_online(${ok_ws_wait}s) panel=$ok_ws_panel state=$(summarize_panel "$st_ws")"
fi

# Home Expect->confirm timeout re-poll: align into quiet window between 30s NHD polls
"$NR" sim send nhd-ctl "in1-present out1-main" >/dev/null
check_panel_statuses '{"BTN1-1":"2","BTN1-5":"2"}' 4 >/dev/null || true
sleep 4
"$NR" sim show nhd-ctl > "$WORK_DIR/nhd-ts.json"
nhd_poll_age="$(python3 -c '
import json, sys, datetime
d = json.load(open(sys.argv[1]))
ts = [e["t"] for e in d.get("log", []) if e.get("dir") == "in" and e.get("text") == "config get devicelist"]
if not ts:
    print(99); sys.exit(0)
t0 = datetime.datetime.fromisoformat(ts[-1].replace("Z", "+00:00"))  # portable: Python inside python3 -c
now = datetime.datetime.now(datetime.timezone.utc)
print(int((now - t0).total_seconds()))
' "$WORK_DIR/nhd-ts.json")"
if [ "$nhd_poll_age" -ge 12 ]; then
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-wait.json"
  wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-wait.json" 22 "$NHD_POLL_EXP" >/dev/null || true
  sleep 2
fi
"$NR" sim stop nhd-ctl >/dev/null
check_panel_statuses '{"BTN1-1":"1","BTN1-5":"1"}' 5 >/dev/null || true
"$NR" press 1 BTN1-2 100 >/dev/null
ok_ec_pend_wins=0; check_panel_statuses '{"BTN1-2":"2","BTN1-5":"2"}' 2 >/dev/null && ok_ec_pend_wins=1
sleep 1
"$NR" sim start nhd-ctl nhd-ctl "$NHD_HOST" >/dev/null
seed_nhd
sim_snapshot nhd-ctl "$WORK_DIR/nhd-to-b.json"
ok_ec_poll=0
got_to=""
got_to="$(wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-to-b.json" 16 "$NHD_POLL_EXP")" && ok_ec_poll=1
ok_ec_routes=0
routes_to=""
routes_to="$(nhd_wait 'g.get("routes",{}).get("out1")=="null" and g.get("routes",{}).get("out2")=="null" and g.get("routes",{}).get("usb1")=="null"' 6)" && ok_ec_routes=1
ok_ec_revert=0; st_to="$(check_panel_statuses '{"BTN1-1":"1","BTN1-2":"1","BTN1-5":"1","BTN1-6":"1"}' 4)" && ok_ec_revert=1
if [ "$ok_ec_pend_wins" -eq 1 ] && [ "$ok_ec_poll" -eq 1 ] && [ "$ok_ec_routes" -eq 1 ] && [ "$ok_ec_revert" -eq 1 ]; then
  pass_f EC-TIMEOUT "Home Expect->confirm timeout triggers NHD Poll Now, refreshes routes, and reverts panel"
else
  fail_f EC-TIMEOUT "Expect->confirm timeout re-poll" "pend=1 poll=1 routes=1 revert=1" "pend=$ok_ec_pend_wins poll=$ok_ec_poll(${got_to:-?}) routes=$ok_ec_routes(${routes_to:-?}) revert=$ok_ec_revert state=$(summarize_panel "$st_to")"
fi

# --- Silent discovery (periodic rediscovery and startup deploy with empty aliases) ---
if [ "$CONTEXT_OK" -eq 1 ]; then
  E4_KEEP_MAP='g.get("endpoints")=={"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and g.get("ids")=={"in1-present":"in1","in2-collab":"in2","out1-main":"out1","out2-collab":"out2","usb1-camera":"usb1"}'
  SILENT_PRED="g.get(\"discovered\")=={} and g.get(\"problems\")==[\"no endpoints discovered\"] and ${E4_KEEP_MAP}"

  if ! nhd_wait "$E4_MAP_PRED" 8 >/dev/null; then
    "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
    nhd_discover
    nhd_wait "$E4_MAP_PRED" 8 >/dev/null || true
  fi

  # Periodic rediscovery with an unanswered config get name must report the problem
  # without wiping previously confirmed endpoints/ids.
  "$NR" sim set nhd-ctl aliases '{}' >/dev/null
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-periodic-empty-b.json"
  nhd_discover
  ok_per_cmd=0
  wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-periodic-empty-b.json" 6 '["config get name"]' >/dev/null && ok_per_cmd=1
  ok_per_prob=0
  per_got=""
  if per_got="$(nhd_wait "$SILENT_PRED" 6)"; then
    ok_per_prob=1
  fi
  if [ "$ok_per_cmd" -eq 1 ] && [ "$ok_per_prob" -eq 1 ]; then
    pass_f DISC-PERIODIC-SILENT "Silent periodic config get name reports no endpoints discovered while keeping confirmed endpoints/ids"
  else
    fail_f DISC-PERIODIC-SILENT "Silent periodic rediscovery" "config get name + 'no endpoints discovered' + confirmed endpoints/ids preserved" "cmd=$ok_per_cmd got=${per_got:-?}"
  fi

  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  if per_clr="$(nhd_wait "$E4_MAP_PRED" 8)"; then
    pass_f DISC-PERIODIC-CLEAR "Valid discovery after silent periodic rediscovery clears the problem and maps all E4 endpoints"
  else
    fail_f DISC-PERIODIC-CLEAR "Valid discovery after silent periodic rediscovery" "$E4_MAP_PRED" "$per_clr"
  fi

  # Back-to-back queued discoveries (500 ms apart out of Pace): #1 gets aliases, #2 is silent.
  # #2 clearing nhd.discovered must cancel #1's 500 ms collection timer and never wipe confirmed endpoints/ids.
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  sleep 4
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-b2b-b.json"
  for _i in 1 2 3 4 5 6 7 8 9 10; do
    http_post_inject 4e48656b41ec9b3e >/dev/null
  done
  http_post_inject "$DISC_ID" >/dev/null
  sleep 3.2
  http_post_inject "$DISC_ID" >/dev/null
  ok_b2b_first=0
  b2b_deadline=$((SECONDS + 10))
  while [ "$SECONDS" -le "$b2b_deadline" ]; do
    "$NR" sim show nhd-ctl > "$WORK_DIR/nhd-b2b-a.json" 2>/dev/null || true
    if python3 -c '
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
lines = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
sys.exit(0 if lines.count("config get name") >= 1 else 1)
' "$WORK_DIR/nhd-b2b-b.json" "$WORK_DIR/nhd-b2b-a.json"; then
      "$NR" sim set nhd-ctl aliases '{}' >/dev/null
      ok_b2b_first=1
      break
    fi
    sleep 0.1
  done
  ok_b2b_both=0
  wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-b2b-b.json" 8 '["config get name","config get name"]' >/dev/null && ok_b2b_both=1
  ok_b2b_keep=0
  b2b_got=""
  if b2b_got="$(nhd_wait "$SILENT_PRED" 6)"; then
    ok_b2b_keep=1
  fi
  if [ "$ok_b2b_first" -eq 1 ] && [ "$ok_b2b_both" -eq 1 ] && [ "$ok_b2b_keep" -eq 1 ]; then
    pass_f DISC-BACK-TO-BACK "Back-to-back discoveries (answered then silent 500 ms later) keep confirmed endpoints/ids and report no endpoints discovered"
  else
    fail_f DISC-BACK-TO-BACK "Back-to-back queued discoveries" "2x config get name + 'no endpoints discovered' + confirmed endpoints/ids preserved" "first=$ok_b2b_first both=$ok_b2b_both got=${b2b_got:-?}"
  fi
  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  nhd_wait "$E4_MAP_PRED" 8 >/dev/null || true

  # Fresh deploy with empty aliases (same Node-RED container preserves prior global.nhd map).
  "$NR" sim set nhd-ctl aliases '{}' >/dev/null
  sim_snapshot nhd-ctl "$WORK_DIR/nhd-empty-b.json"
  EMPTY_DEPLOY_TS="$SECONDS"
  "$NR" deploy "$TMP_FLOW" >/dev/null
  ok_empty_cmd=0
  wait_sim_cmds nhd-ctl "$WORK_DIR/nhd-empty-b.json" 5 '["config get name"]' >/dev/null && ok_empty_cmd=1
  ok_empty_prob=0
  empty_got=""
  if empty_got="$(nhd_wait "$SILENT_PRED" 5)"; then
    ok_empty_prob=1
  fi
  EMPTY_ELAPSED=$((SECONDS - EMPTY_DEPLOY_TS))
  if [ "$ok_empty_cmd" -eq 1 ] && [ "$ok_empty_prob" -eq 1 ]; then
    pass_f DISC-EMPTY "Silent config get name at startup reports no endpoints discovered while keeping confirmed endpoints/ids (${EMPTY_ELAPSED}s)"
  else
    fail_f DISC-EMPTY "Silent startup discovery" "config get name + 'no endpoints discovered' + confirmed endpoints/ids preserved" "cmd=$ok_empty_cmd elapsed=${EMPTY_ELAPSED}s got=${empty_got:-?}"
  fi

  "$NR" sim set nhd-ctl aliases "$E4_ALIASES" >/dev/null
  nhd_discover
  if empty_clr="$(nhd_wait "$E4_MAP_PRED" 8)"; then
    pass_f DISC-EMPTY-CLEAR "Valid discovery after silent startup clears the problem and maps all E4 endpoints"
  else
    fail_f DISC-EMPTY-CLEAR "Valid discovery after silent startup" "$E4_MAP_PRED" "$empty_clr"
  fi
else
  skip_f DISC-PERIODIC-SILENT "context inspection endpoint /context/global unavailable"
  skip_f DISC-PERIODIC-CLEAR "context inspection endpoint /context/global unavailable"
  skip_f DISC-EMPTY "context inspection endpoint /context/global unavailable"
  skip_f DISC-EMPTY-CLEAR "context inspection endpoint /context/global unavailable"
fi

printf '\nSummary: %d PASS, %d FAIL, %d SKIP\n' "$PASS_COUNT" "$FAIL_COUNT" "$SKIP_COUNT"
if [ "$FAIL_COUNT" -ne 0 ]; then
  exit 1
fi
exit 0
