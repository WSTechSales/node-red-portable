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
"$NR" sim set nhd-ctl aliases '{"NHD-510-TX-00000001":"IN1-PRESENT","NHD-500-TXv2-00000002":"IN2-COLLAB","NHD-500-RXv2-00000003":"OUT1-MAIN","NHD-500-RXv2-00000004":"OUT2-COLLAB","NHD-USB-TRX-00000005":"USB1-Camera","NHD-500-TRX-00000006":"IN3OUT3-HUDDLE-LOUNGE","NHD-500-TRX-00000007":"IN4OUTx","NHD-510-TX-00000008":"IN5OUT5-BAD"}' >/dev/null
"$NR" sim set nhd-ctl all '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL","USB1-Camera":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl audio '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
"$NR" sim set nhd-ctl sinkpower '{"OUT1-MAIN":"off","OUT2-COLLAB":"off"}' >/dev/null
"$NR" sim set nhd-ctl cec '{"OUT1-MAIN":"standby","OUT2-COLLAB":"standby"}' >/dev/null
VW_SEED='{"sceneList":" OfficeVW-Splitmode OfficeVW-Combined LobbyVW-Grid","wsceneList":" OfficeVW-windowscene LobbyVW-pip","active":"","lscreens":{"OfficeVW-Combined_TopTwo":"IN1-PRESENT","LobbyVW-Grid_Center":"IN1-PRESENT"},"sceneSources":{},"windows":{}}'
"$NR" sim set nhd-ctl videowall "$VW_SEED" >/dev/null

SIM_HOST="$(python3 -c 'import json,sys; print([s["host"] for s in json.loads(sys.argv[1]) if s["name"]=="nhd-ctl"][0])' "$("$NR" sim list)")"

# Build a test copy of the driver: NHD_IP pointed at the simulator, optional video wall env values,
# and a test-only function node that records every message sent to NHD State Changed.
deploy_flow() {
  local scene="${1:-}" wall="${2:-}" tmp="$WORK_DIR/nhd-ctl-sim.json"
  python3 - "$FLOW_SRC" "$tmp" "$SIM_HOST" "$wall" "$scene" <<'PY'
import json, sys
src, dst, host, wall, scene = sys.argv[1:6]
flow = json.load(open(src))
vals = {"NHD_IP": host, "NHD_VW_WALL": wall, "NHD_VW_SCENE": scene,
        "NHD_VW_LSCREEN": "TopTwo" if wall else "", "NHD_VW_WSCENE": "windowscene" if wall else ""}
tab = next(n for n in flow if n.get("type") == "tab")
for e in tab.get("env", []):
    if e.get("name") in vals:
        e["value"] = vals[e["name"]]
tap = {"id": "test_tap", "type": "function", "z": tab["id"], "name": "test tap",
       "func": "const l = global.get('nhd_testlog') || [];\nl.push({t: msg.topic, p: msg.payload});\nglobal.set('nhd_testlog', l);\nreturn null;",
       "outputs": 1, "x": 100, "y": 100, "wires": [[]]}
next(n for n in flow if n.get("name") == "NHD State Changed" and n.get("type") == "link in")["wires"][0].append("test_tap")
flow.append(tap)
# test-only injects for the combined TRX (IN3OUT3-HUDDLE-LOUNGE): route to it as an output, and from it as an input
route_in = next(n["id"] for n in flow if n.get("type") == "link in" and n.get("name") == "NHD: Route input \u2192 output")
for tid, name, i, o in (("test_trx_to", "Route IN1 -> OUT3 (TRX)", 1, 3), ("test_trx_from", "Route IN3 (TRX) -> OUT1", 3, 1)):
    flow.append({"id": tid, "type": "inject", "z": tab["id"], "name": name, "props": [
        {"p": "input", "v": str(i), "vt": "num"}, {"p": "output", "v": str(o), "vt": "num"}],
        "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 200, "wires": [[tid + "_out"]]})
    flow.append({"id": tid + "_out", "type": "link out", "z": tab["id"], "name": tid, "mode": "link", "links": [route_in], "x": 200, "y": 200, "wires": []})
# test-only injects for the second video wall (LobbyVW) and for OfficeVW, fed through the driver's link ins
def wall_inject(tid, link_name, **fields):
    link_in = next(n["id"] for n in flow if n.get("type") == "link in" and n.get("name") == link_name)
    props = [{"p": k, "v": str(v), "vt": "num" if isinstance(v, int) else "str"} for k, v in fields.items()]
    flow.append({"id": tid, "type": "inject", "z": tab["id"], "name": tid, "props": props,
                 "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 300, "wires": [[tid + "_out"]]})
    flow.append({"id": tid + "_out", "type": "link out", "z": tab["id"], "name": tid, "mode": "link", "links": [link_in], "x": 200, "y": 300, "wires": []})
wall_inject("test_lobby_scene", "NHD: Scene active", wall="LobbyVW", scene="Grid")
wall_inject("test_lobby_wscene", "NHD: Wscene active", wall="LobbyVW", scene="pip")
wall_inject("test_lobby_lscreen_in2", "NHD: Logical screen source", wall="LobbyVW", scene="Grid", lscreen="Center", input=2)
wall_inject("test_office_lscreen_in2", "NHD: Logical screen source", wall="OfficeVW", scene="Combined", lscreen="TopTwo", input=2)
# second test-only tap: every line that reaches the "NHD unparsed / errors" debug node
by_id = {n["id"]: n for n in flow}
dbg = next(n["id"] for n in flow if n.get("type") == "debug" and n.get("name") == "NHD unparsed / errors")
flow.append({"id": "test_tap_unparsed", "type": "function", "z": tab["id"], "name": "test tap unparsed",
             "func": "const l = global.get('nhd_unparsed') || [];\nl.push(msg.payload);\nglobal.set('nhd_unparsed', l);\nreturn null;",
             "outputs": 1, "x": 100, "y": 150, "wires": [[]]})
for n in flow:
    for port in n.get("wires") or []:
        if dbg in port:
            port.append("test_tap_unparsed")
json.dump(flow, open(dst, "w"))
PY
  "$NR" deploy "$tmp" >/dev/null
}

deploy_flow

wait_ctx() {
  local key="$1" expr="$2" tries=0 raw="" val=""
  while [ "$tries" -lt 20 ]; do
    raw="$(python3 -c '
import sys, urllib.request
try:
    with urllib.request.urlopen(sys.argv[1], timeout=3) as r:
        sys.stdout.write(r.read().decode("utf-8"))
except Exception:
    pass
' "http://127.0.0.1:${NR_PORT}/context/global/${key}?store=default")"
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

wait_nhd() { wait_ctx nhd "$1"; }
# Messages the test tap saw on NHD State Changed: list of {t: topic, p: payload}; g is that list.
wait_log() { wait_ctx nhd_testlog "$1"; }

fire_inject() {
  local name="$1" inj_id=""
  inj_id="$(python3 -c 'import json,sys; print([n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")==sys.argv[2]][0])' "$FLOW_SRC" "$name")"
  python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/${inj_id}"
}

# sim_in prints the commands the simulator received (one per line); sim_state prints one state key as JSON.
sim_in() {
  "$NR" sim show nhd-ctl | python3 -c 'import json,sys; [print(e["text"]) for e in json.load(sys.stdin)["log"] if e["dir"] == "in"]'
}
assert_sent() {
  sim_in | grep -Fxq -- "$1" || { printf 'FAIL nhd-ctl: simulator never received: %s\n' "$1" >&2; exit 1; }
}
assert_not_sent() {
  if sim_in | grep -Eq -- "$1"; then printf 'FAIL nhd-ctl: simulator received a command matching: %s\n' "$1" >&2; exit 1; fi
}
sim_state() {
  "$NR" sim show nhd-ctl | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["state"][sys.argv[1]]))' "$1"
}
# fire a test-only inject by node id (the injects added by deploy_flow are not in the stored driver)
fire_inject_id() {
  python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/$1"
}

# 1. Discovery + startup nested routes poll
wait_nhd 'g.get("online") is True and g.get("endpoints",{}).get("inputs",{}).get("1") == "IN1-PRESENT" and g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("routes",{}).get("audio",{}).get("out1") == "null" and g.get("routes",{}).get("usb",{}).get("usb1") == "null"'
printf 'PASS nhd-ctl discovery + nested startup poll\n'

# 1b. Combined TRX alias IN3OUT3-HUDDLE-LOUNGE registers as both IN3 and OUT3; IN4OUTx matches only in part, and a combined alias on a TX is refused once
wait_nhd 'g["endpoints"]["inputs"].get("3") == "IN3OUT3-HUDDLE-LOUNGE" and g["endpoints"]["outputs"].get("3") == "IN3OUT3-HUDDLE-LOUNGE" and g["ids"].get("in3out3-huddle-lounge") == "in3" and g["ids"].get("in3out3-huddle-lounge rx") == "out3" and "4" not in g["endpoints"]["inputs"] and any("IN4OUTx" in p for p in g["problems"]) and "5" not in g["endpoints"]["inputs"] and "5" not in g["endpoints"]["outputs"] and [p for p in g["problems"] if "IN5OUT5-BAD" in p] == ["IN5OUT5-BAD: IN and OUT need a TRX endpoint, NHD-510-TX-00000008 is TX"]'
printf 'PASS nhd-ctl combined TRX alias registers IN3 and OUT3; partial alias goes to problems\n'

# 1c. Route to the TRX as a decoder (RX side -> out3) and from it as an encoder (TX side -> in3)
fire_inject_id test_trx_to
wait_nhd 'g.get("routes",{}).get("video",{}).get("out3") == "in1"'
fire_inject_id test_trx_from
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in3"'
assert_sent 'matrix set IN1-PRESENT IN3OUT3-HUDDLE-LOUNGE'
assert_sent 'matrix set IN3OUT3-HUDDLE-LOUNGE OUT1-MAIN'
printf 'PASS nhd-ctl route to and from the combined TRX\n'

# 2. Multi-output All-Media route
fire_inject "Route IN1 → All"
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in1" and g.get("routes",{}).get("video",{}).get("out2") == "in1" and g.get("routes",{}).get("audio",{}).get("out1") == "in1" and g.get("routes",{}).get("audio",{}).get("out2") == "in1"'
printf 'PASS nhd-ctl multi-output route IN1 -> All\n'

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

# ---------------------------------------------------------------------------
# Video walls (API Sections 10 and 13.4). The simulator profile seeds wall OfficeVW with scenes
# Splitmode and Combined, logical screen Combined_TopTwo and wscene windowscene.
# ---------------------------------------------------------------------------
WALLS='g.get("videowalls",{}).get("OfficeVW",{})'

# V1. Discovery reads the lists (names line has a leading space) and the poll reads the logical screens
wait_nhd "$WALLS.get('scenes') == ['Splitmode','Combined'] and $WALLS.get('wscenes') == ['windowscene'] and $WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
printf 'PASS nhd-ctl video wall discovery (scene get, wscene2 get) and vw get poll\n'

# V2. Blank NHD_VW_* env values: every builder reports a problem and sends nothing
fire_inject "Activate scene"
wait_nhd "any(\"video wall '' not found\" in p for p in g.get('problems', []))"
fire_inject "Activate wscene"
fire_inject "Logical screen -> IN1"
fire_inject "Scene source 1 1 -> IN1"
fire_inject "win1 open 0 0 2 2 IN1"
fire_inject "win1 close"
sleep 3
assert_not_sent '^(scene active|scene set|vw change|wscene2 active|wscene2 window)'
printf 'PASS nhd-ctl blank video wall env: problem reported, nothing sent\n'

# V3. Real targets from the tab env vars
deploy_flow Combined OfficeVW
wait_nhd 'g.get("online") is True'
fire_inject "Activate scene"
wait_nhd "$WALLS.get('active') == {'type': 'scene', 'name': 'Combined'}"
wait_log "any(e['t'] == 'nhd.videowall.OfficeVW.active' and e['p'] == {'type': 'scene', 'name': 'Combined'} for e in g)"
assert_sent 'scene active OfficeVW-Combined'
# activation resets the logical screen in the simulator; the flow must re-query to see it
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'SOURCE1'}"
printf 'PASS nhd-ctl scene active + re-query after activation\n'

# V4. vw change to IN2 then IN1 (alias -> number mapping, per-lscreen topic)
fire_inject "Logical screen -> IN2"
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in2'}"
wait_log "any(e['t'] == 'nhd.videowall.OfficeVW.lscreen.Combined_TopTwo' and e['p'] == 'in2' for e in g)"
assert_sent 'vw change OfficeVW-Combined_TopTwo IN2-COLLAB'
fire_inject "Logical screen -> IN1"
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
wait_log "[e['p'] for e in g if e['t'] == 'nhd.videowall.OfficeVW.lscreen.Combined_TopTwo'][-3:] == ['SOURCE1', 'in2', 'in1']"
assert_sent 'vw change OfficeVW-Combined_TopTwo IN1-PRESENT'
printf 'PASS nhd-ctl vw change IN1/IN2\n'

# V5. scene set only saves to the scene: command sent, ack ignored (no state, no problem)
fire_inject "Scene source 1 1 -> IN1"
sleep 3
assert_sent 'scene set OfficeVW-Combined 1 1 IN1-PRESENT'
[ "$(sim_state videowall | python3 -c 'import json,sys; print(json.load(sys.stdin)["sceneSources"]["Combined"]["x1y1"])')" = "IN1-PRESENT" ] || { echo "FAIL nhd-ctl: scene set not stored by the simulator" >&2; exit 1; }
wait_nhd "not any('scene' in p and 'failed' in p for p in g.get('problems', []))"
printf 'PASS nhd-ctl scene set 1 1 -> IN1 (1-based, straight apostrophe ack ignored)\n'

# V6. wscene active clears windows; window open, change, adjust, move, close
fire_inject "Activate wscene"
wait_nhd "$WALLS.get('active') == {'type': 'wscene', 'name': 'windowscene'} and $WALLS.get('windows') == {}"
assert_sent 'wscene2 active OfficeVW-windowscene'
fire_inject "win1 open 0 0 2 2 IN1"
wait_nhd "$WALLS.get('windows') == {'win1': {'input': 'in1', 'x': 0, 'y': 0, 'h': 2, 'v': 2}}"
wait_log "any(e['t'] == 'nhd.videowall.OfficeVW.window.win1' and e['p'] == {'input': 'in1', 'x': 0, 'y': 0, 'h': 2, 'v': 2} for e in g)"
assert_sent 'wscene2 window open OfficeVW-windowscene win1 0 0 2 2 IN1-PRESENT'
fire_inject "win1 change -> IN2"
wait_nhd "$WALLS.get('windows',{}).get('win1',{}).get('input') == 'in2'"
assert_sent 'wscene2 window change OfficeVW-windowscene win1 IN2-COLLAB'
fire_inject "win1 adjust 0 0 1 1"
wait_nhd "$WALLS.get('windows') == {'win1': {'input': 'in2', 'x': 0, 'y': 0, 'h': 1, 'v': 1}}"
assert_sent 'wscene2 window adjust OfficeVW-windowscene win1 0 0 1 1'
fire_inject "win1 move top"
wait_nhd "$WALLS.get('windows') == {'win1': {'input': 'in2', 'x': 0, 'y': 0, 'h': 1, 'v': 1, 'layer': 'top'}}"
assert_sent 'wscene2 window move OfficeVW-windowscene win1 top'
fire_inject "win1 close"
wait_nhd "$WALLS.get('windows') == {}"
wait_log "[e['p'] for e in g if e['t'] == 'nhd.videowall.OfficeVW.window.win1'][-1] is None"
assert_sent 'wscene2 window close OfficeVW-windowscene win1'
printf 'PASS nhd-ctl wscene active + window open/change/adjust/move/close\n'

# V7. Unknown scene (NHD_VW_SCENE=Nope): problem reported, nothing sent
deploy_flow Nope OfficeVW
wait_nhd 'g.get("online") is True'
fire_inject "Activate scene"
fire_inject "Logical screen -> IN1"
wait_nhd "any(\"scene 'Nope' not found on video wall OfficeVW\" in p for p in g.get('problems', []))"
sleep 2
assert_not_sent '^scene active OfficeVW-Nope|^vw change OfficeVW-Nope'
printf 'PASS nhd-ctl unknown scene: problem reported, nothing sent\n'

# V8. Real failure texts go to problems with the reason (the flow never sends an unknown name, so the
# simulator pushes the lines it would answer: no 'scene' prefix for scene active, 'failure: <reason>' for wscene2)
"$NR" sim send nhd-ctl 'OfficeVW-Nope does not exist' >/dev/null
wait_nhd "'video wall command failed: OfficeVW-Nope does not exist' in g.get('problems', [])"
"$NR" sim send nhd-ctl 'wscene2 active OfficeVW-Nope failure: OfficeVW-Nope does not exist' >/dev/null
wait_nhd "'video wall command failed: wscene2 active OfficeVW-Nope failure: OfficeVW-Nope does not exist' in g.get('problems', [])"
printf 'PASS nhd-ctl does not exist and failure: <reason> acks -> problems\n'

# V9. Empty lists (live controller replies: header plus blank lines only) empty the stored lists.
# Discovery and Poll Now collapse requests within 3 s, so wait that long before each re-query.
sleep 4
"$NR" sim set nhd-ctl videowall '{"sceneList":"","wsceneList":"","active":"","lscreens":{"OfficeVW-Combined_TopTwo":"IN1-PRESENT","LobbyVW-Grid_Center":"IN1-PRESENT"},"sceneSources":{},"windows":{}}' >/dev/null
fire_inject "Re-query video walls"
wait_nhd "$WALLS.get('scenes') == [] and $WALLS.get('wscenes') == []"
"$NR" sim send nhd-ctl 'Video wall information:' '' '' >/dev/null
wait_nhd "$WALLS.get('lscreens') == {}"
sleep 4
"$NR" sim set nhd-ctl videowall "$VW_SEED" >/dev/null
fire_inject "Re-query video walls"
wait_nhd "$WALLS.get('scenes') == ['Splitmode','Combined'] and $WALLS.get('wscenes') == ['windowscene'] and $WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
printf 'PASS nhd-ctl empty video wall lists, then restored by re-query\n'

# V9b. Two walls on one controller: LobbyVW (scene Grid, logical screen Center, wscene pip) beside OfficeVW.
# Each wall keeps its own lists, logical screens and active scene; state-changed topics carry the wall name.
LOBBY='g.get("videowalls",{}).get("LobbyVW",{})'
wait_nhd "$LOBBY.get('scenes') == ['Grid'] and $LOBBY.get('wscenes') == ['pip'] and $LOBBY.get('lscreens') == {'Grid_Center': 'in1'} and $WALLS.get('scenes') == ['Splitmode','Combined'] and $WALLS.get('wscenes') == ['windowscene'] and $WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
wait_nhd "not $LOBBY.get('active') and $WALLS.get('active') == {'type': 'wscene', 'name': 'windowscene'}"
printf 'PASS nhd-ctl two walls: discovery and vw get split per wall\n'

# scene active on LobbyVW sets only LobbyVW's active; the re-query shows the simulator's reset of its logical screen
fire_inject_id test_lobby_scene
wait_nhd "$LOBBY.get('active') == {'type': 'scene', 'name': 'Grid'} and $WALLS.get('active') == {'type': 'wscene', 'name': 'windowscene'}"
assert_sent 'scene active LobbyVW-Grid'
wait_nhd "$LOBBY.get('lscreens') == {'Grid_Center': 'SOURCE1'} and $WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
wait_log "[e['p'] for e in g if e['t'] == 'nhd.videowall.LobbyVW.active'][-1] == {'type': 'scene', 'name': 'Grid'} and [e['p'] for e in g if e['t'] == 'nhd.videowall.OfficeVW.active'][-1] == {'type': 'wscene', 'name': 'windowscene'}"
printf 'PASS nhd-ctl two walls: scene active on LobbyVW leaves OfficeVW alone\n'

# vw change on one wall leaves the other wall's logical screen alone, in both directions
fire_inject_id test_lobby_lscreen_in2
wait_nhd "$LOBBY.get('lscreens') == {'Grid_Center': 'in2'} and $WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'}"
assert_sent 'vw change LobbyVW-Grid_Center IN2-COLLAB'
wait_log "[e['p'] for e in g if e['t'] == 'nhd.videowall.LobbyVW.lscreen.Grid_Center'][-1] == 'in2' and [e['p'] for e in g if e['t'] == 'nhd.videowall.OfficeVW.lscreen.Combined_TopTwo'][-1] == 'in1'"
fire_inject_id test_office_lscreen_in2
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in2'} and $LOBBY.get('lscreens') == {'Grid_Center': 'in2'}"
assert_sent 'vw change OfficeVW-Combined_TopTwo IN2-COLLAB'
[ "$(sim_state videowall | python3 -c 'import json,sys; print(json.load(sys.stdin)["lscreens"]["LobbyVW-Grid_Center"])')" = "IN2-COLLAB" ] || { echo "FAIL nhd-ctl: OfficeVW change moved the LobbyVW logical screen in the simulator" >&2; exit 1; }
printf 'PASS nhd-ctl two walls: vw change stays on its own wall\n'

# wscene active on LobbyVW replaces only LobbyVW's active, and a wscene clears only that wall's windows
fire_inject_id test_lobby_wscene
wait_nhd "$LOBBY.get('active') == {'type': 'wscene', 'name': 'pip'} and $LOBBY.get('windows') == {} and $WALLS.get('active') == {'type': 'wscene', 'name': 'windowscene'}"
assert_sent 'wscene2 active LobbyVW-pip'
printf 'PASS nhd-ctl two walls: wscene active on LobbyVW leaves OfficeVW alone\n'

# V10. Every video wall reply was parsed: apart from a deliberate control line (proves the tap sees the debug input)
# and the controller's own "unknown command", nothing reached the unparsed debug
"$NR" sim send nhd-ctl 'zzz control line' >/dev/null
sleep 1
python3 - "http://127.0.0.1:${NR_PORT}/context/global/nhd_unparsed?store=default" <<'PY' || { echo "FAIL nhd-ctl: unparsed lines reached the debug node" >&2; exit 1; }
import json, sys, urllib.request
body = urllib.request.urlopen(sys.argv[1], timeout=3).read().decode("utf-8").strip()
d = json.loads(body) if body else {}
lines = [] if d.get("format") == "undefined" else json.loads(d["msg"])   # undefined: nothing was ever unparsed
bad = [l for l in lines if not l.startswith("unknown command")]
if bad != ["zzz control line"]:
    print("unparsed:", bad, file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl no video wall reply reached the unparsed debug\n'
printf 'DRIVER TEST PASS: nhd-ctl\n'
