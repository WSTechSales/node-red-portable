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
ENGINE="${CONTAINER_ENGINE:-}"
if [ -z "$ENGINE" ]; then
  if command -v podman >/dev/null 2>&1; then ENGINE="podman"; elif command -v docker >/dev/null 2>&1; then ENGINE="docker"; fi
fi

cleanup() {
  set +e
  if [ "$STARTED" -eq 1 ]; then
    if [ -n "$ENGINE" ]; then
      "$ENGINE" exec "$NR_CONTAINER" sh -c 'kill $(cat /tmp/nrp-silent.pid 2>/dev/null) 2>/dev/null || true; rm -f /tmp/nrp-silent.pid /tmp/nrp-silent.port /tmp/nrp-silent.cmd' >/dev/null 2>&1 || true
    fi
    "$NR" sim stop all >/dev/null 2>&1 || true
    "$NR" stop >/dev/null 2>&1 || true
    if [ -n "$ENGINE" ]; then
      "$ENGINE" rm -f "$NR_CONTAINER" >/dev/null 2>&1 || true
    fi
  fi
  rm -rf "$WORK_DIR" "$NR_DATA"
}
trap cleanup EXIT

python3 "$REPO_ROOT/tools/validate_flow.py" --driver "$FLOW_SRC"

NHD_PROB_ID="$(python3 -c 'import json,sys; print(next(n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="debug" and n.get("name")=="NHD problems"))' "$FLOW_SRC")"
NHD_WD_ID="$(python3 -c 'import json,sys; print(next(n["id"] for n in json.load(open(sys.argv[1])) if n.get("name")=="NHD Watchdog"))' "$FLOW_SRC")"
DISC_INJ_ID="$(python3 -c 'import json,sys; print(next(n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")=="Discover 0.5s after deploy, then every 5 min"))' "$FLOW_SRC")"

"$NR" start >/dev/null
STARTED=1
"$NR" sim stop all >/dev/null 2>&1 || true
"$NR" sim start nhd-ctl >/dev/null

# Seed standard IN1/IN2/OUT1/OUT2/USB1 aliases plus combined TRX (IN3OUT3), partial (IN4OUTx), and TX-with-combo (IN5OUT5-BAD)
BASE_ALIASES='{"NHD-510-TX-00000001":"IN1-PRESENT","NHD-500-TXv2-00000002":"IN2-COLLAB","NHD-500-RXv2-00000003":"OUT1-MAIN","NHD-500-RXv2-00000004":"OUT2-COLLAB","NHD-USB-TRX-00000005":"USB1-Camera","NHD-500-TRX-00000006":"IN3OUT3-HUDDLE-LOUNGE","NHD-500-TRX-00000007":"IN4OUTx","NHD-510-TX-00000008":"IN5OUT5-BAD"}'
CLEAN_ALIASES='{"NHD-510-TX-00000001":"IN1-PRESENT","NHD-500-TXv2-00000002":"IN2-COLLAB","NHD-500-RXv2-00000003":"OUT1-MAIN","NHD-500-RXv2-00000004":"OUT2-COLLAB","NHD-USB-TRX-00000005":"USB1-Camera"}'
VW_SEED='{"sceneList":" OfficeVW-Splitmode OfficeVW-Combined LobbyVW-Grid","wsceneList":" OfficeVW-windowscene LobbyVW-pip","active":"","lscreens":{"OfficeVW-Combined_TopTwo":"IN1-PRESENT","LobbyVW-Grid_Center":"IN1-PRESENT"},"sceneSources":{},"windows":{}}'
DEVJSON_SEED='[
  "\t{",
  "\t\t\"aliasName\" : \"OUT1-MAIN\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [",
  "\t\t\t{ \"name\" : \"Lobby\", \"sequence\" : 2 },",
  "\t\t\t{ \"name\" : \"Lounge\", \"sequence\" : 2 }",
  "\t\t],",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 1,",
  "\t\t\"trueName\" : \"NHD-500-RXv2-00000003\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"OUT2-COLLAB\",",
  "\t\t\"deviceType\" : \"Receiver\",",
  "\t\t\"group\" : [",
  "\t\t\t{ \"name\" : \"Lobby\", \"sequence\" : 1 }",
  "\t\t],",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 2,",
  "\t\t\"trueName\" : \"NHD-500-RXv2-00000004\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"IN3OUT3-HUDDLE-LOUNGE\",",
  "\t\t\"deviceType\" : \"Transceiver\",",
  "\t\t\"group\" : [",
  "\t\t\t{ \"name\" : \"Lounge\", \"sequence\" : 1 }",
  "\t\t],",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 3,",
  "\t\t\"trueName\" : \"NHD-500-TRX-00000006\"",
  "\t},",
  "\t{",
  "\t\t\"aliasName\" : \"IN1-PRESENT\",",
  "\t\t\"deviceType\" : \"Transmitter\",",
  "\t\t\"group\" : [",
  "\t\t\t{ \"name\" : \"Lobby\", \"sequence\" : 99 },",
  "\t\t\t{ \"name\" : \"ungrouped\", \"sequence\" : 1 }",
  "\t\t],",
  "\t\t\"online\" : true,",
  "\t\t\"sequence\" : 1,",
  "\t\t\"trueName\" : \"NHD-510-TX-00000001\"",
  "\t}",
  "]"
]'
seed_nhd_state() {
  "$NR" sim set nhd-ctl aliases "$BASE_ALIASES" >/dev/null
  "$NR" sim set nhd-ctl all '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL","USB1-Camera":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl video '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl audio '{"OUT1-MAIN":"NULL","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
  "$NR" sim set nhd-ctl sinkpower '{"OUT1-MAIN":"off","OUT2-COLLAB":"off"}' >/dev/null
  "$NR" sim set nhd-ctl cec '{"OUT1-MAIN":"standby","OUT2-COLLAB":"standby"}' >/dev/null
  "$NR" sim set nhd-ctl videowall "$VW_SEED" >/dev/null
  "$NR" sim set nhd-ctl deviceJsonLines "$DEVJSON_SEED" >/dev/null
}
seed_nhd_state

SIM_HOST="$(python3 -c 'import json,sys; print([s["host"] for s in json.loads(sys.argv[1]) if s["name"]=="nhd-ctl"][0])' "$("$NR" sim list)")"

# Build a test copy of the driver: NHD_IP pointed at the simulator, optional video wall / env overrides,
# optional watchdog timeout override, and test-only function nodes that record State Changed / unparsed lines.
deploy_flow() {
  local scene="${1:-}" wall="${2:-}" env_json="${3:-}" wd_ms="${4:-}" ip_override="${5:-}" disable_poll="${6:-0}" tmp="$WORK_DIR/nhd-ctl-sim.json"
  python3 - "$FLOW_SRC" "$tmp" "${ip_override:-$SIM_HOST}" "$wall" "$scene" "$env_json" "$wd_ms" "$disable_poll" <<'PY'
import json, sys
src, dst, host, wall, scene, env_json, wd_ms, disable_poll = sys.argv[1:9]
flow = json.load(open(src))
vals = {
    "NHD_IP": host,
    "NHD_VW_WALL": wall,
    "NHD_VW_SCENE": scene,
    "NHD_VW_LSCREEN": "TopTwo" if wall else "",
    "NHD_VW_WSCENE": "windowscene" if wall else "",
}
tab = next(n for n in flow if n.get("type") == "tab")
for e in tab.get("env", []):
    if e.get("name") in vals:
        e["value"] = vals[e["name"]]
if env_json:
    overrides = json.loads(env_json)
    by_name = {e["name"]: e for e in tab.get("env", [])}
    for k, spec in overrides.items():
        if isinstance(spec, dict):
            v, t = spec["value"], spec.get("type", "str")
        else:
            v, t = spec, "num"
        if k in by_name:
            by_name[k]["value"] = v
            by_name[k]["type"] = t
        else:
            tab["env"].append({"name": k, "value": v, "type": t})
if wd_ms:
    wd = next(n for n in flow if n.get("name") == "NHD Watchdog")
    wd["env"] = [{"name": "TIMEOUT_MS", "value": str(wd_ms), "type": "num"}]
if disable_poll == "1":
    poll = next(n for n in flow if n.get("type") == "inject" and n.get("name") == "Poll every 30s")
    poll["once"] = False
    poll["repeat"] = ""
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
# test-only injects for Zones (group:<name>) across all decoder-list command link ins
def grp_inject(tid, link_name, **fields):
    link_in = next(n["id"] for n in flow if n.get("type") == "link in" and n.get("name") == link_name)
    props = []
    for k, v in fields.items():
        if isinstance(v, bool):
            props.append({"p": k, "v": "true" if v else "false", "vt": "bool"})
        elif isinstance(v, (list, dict)):
            props.append({"p": k, "v": json.dumps(v), "vt": "json"})
        elif isinstance(v, int):
            props.append({"p": k, "v": str(v), "vt": "num"})
        else:
            props.append({"p": k, "v": str(v), "vt": "str"})
    flow.append({"id": tid, "type": "inject", "z": tab["id"], "name": tid, "props": props,
                 "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 350, "wires": [[tid + "_out"]]})
    flow.append({"id": tid + "_out", "type": "link out", "z": tab["id"], "name": tid, "mode": "link", "links": [link_in], "x": 200, "y": 350, "wires": []})
grp_inject("test_grp_route_lobby", "NHD: Route input \u2192 output", input=1, output="group:Lobby")
grp_inject("test_grp_route_video_lobby", "NHD: Route input \u2192 output", input=2, output="group:Lobby", stream="video")
grp_inject("test_grp_route_audio_lobby", "NHD: Route input \u2192 output", input=2, output="group:Lobby", stream="audio")
grp_inject("test_grp_clear_audio_lobby", "NHD: Clear output", output="group:Lobby", stream="audio")
grp_inject("test_grp_clear_lobby", "NHD: Clear output", output="group:Lobby")
grp_inject("test_grp_sink_on_lobby", "NHD: Sink power output", output="group:Lobby", power="on")
grp_inject("test_grp_sink_off_lobby", "NHD: Sink power output", output="group:Lobby", power="off")
grp_inject("test_grp_cec_on_lobby", "NHD: Display on output", output="group:Lobby")
grp_inject("test_grp_cec_off_lobby", "NHD: Display standby output", output="group:Lobby")
grp_inject("test_grp_route_lounge", "NHD: Route input \u2192 output", input=1, output="group:Lounge")
grp_inject("test_grp_route_mixed", "NHD: Route input \u2192 output", input=2, output=["group:Lobby", 1, 3])
grp_inject("test_grp_route_unknown", "NHD: Route input \u2192 output", input=1, output="group:Nope")
grp_inject("test_grp_sink_unknown", "NHD: Sink power output", output="group:Nope", power="on")
grp_inject("test_grp_cec_unknown", "NHD: Display on output", output="group:Nope")
grp_inject("test_grp_route_empty", "NHD: Route input \u2192 output", input=1, output="group:Empty")
# test-only inject to add an Empty group to global.nhd.groups
flow.append({"id": "test_seed_empty_grp", "type": "inject", "z": tab["id"], "name": "test_seed_empty_grp", "props": [],
             "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 400, "wires": [["test_seed_empty_grp_chg"]]})
flow.append({"id": "test_seed_empty_grp_chg", "type": "change", "z": tab["id"], "name": "test_seed_empty_grp_chg",
             "rules": [{"t": "set", "p": "nhd.groups.Empty", "pt": "global", "to": "[]", "tot": "json"}],
             "action": "", "property": "", "from": "", "to": "", "reg": False, "x": 240, "y": 400, "wires": [[]]})
# second test-only tap: every line that reaches the "NHD unparsed / errors" debug node
dbg = next(n["id"] for n in flow if n.get("type") == "debug" and n.get("name") == "NHD unparsed / errors")
flow.append({"id": "test_tap_unparsed", "type": "function", "z": tab["id"], "name": "test tap unparsed",
             "func": "const l = global.get('nhd_unparsed') || [];\nl.push(msg.payload);\nglobal.set('nhd_unparsed', l);\nreturn null;",
             "outputs": 1, "x": 100, "y": 150, "wires": [[]]})
for n in flow:
    for port in n.get("wires") or []:
        if dbg in port:
            port.append("test_tap_unparsed")
# third test-only tap: every event emitted on NHD Received
flow.append({"id": "test_tap_recv", "type": "function", "z": tab["id"], "name": "test tap recv",
             "func": "const l = global.get('nhd_received') || [];\nl.push({t: msg.topic, p: msg.payload});\nglobal.set('nhd_received', l);\nreturn null;",
             "outputs": 1, "x": 100, "y": 180, "wires": [[]]})
next(n for n in flow if n.get("name") == "NHD Received" and n.get("type") == "link in")["wires"][0].append("test_tap_recv")
# test-only injects for Q33 IR, serial, CEC send and listen
grp_inject("test_sl_ir_tx", "NHD Send IR", endpoint="in1", data="0000 0067 0000 0015")
grp_inject("test_sl_ir_rx", "NHD Send IR", endpoint="out1", data="0000 006D 0022 0002")
grp_inject("test_sl_ir_grp", "NHD Send IR", endpoint="group:Lobby", data="0000 0067 0001")
grp_inject("test_sl_ir_trx_dedup", "NHD Send IR", endpoint=["in3", "out3"], data="0000 0067 0002")
grp_inject("test_sl_ser_def", "NHD Send Serial", endpoint="out1", data="PWR=1")
grp_inject("test_sl_ser_ascii", "NHD Send Serial", endpoint="in1", data="vol +80dB", baud=115200, bits=8, parity="n", stop=1, cr=True, lf=True, hex=False)
grp_inject("test_sl_ser_hex", "NHD Send Serial", endpoint="group:Lobby", data="4c 6f 0D 0A", baud=19200, bits=7, parity="E", stop=2, cr="off", lf="off", hex="on")
grp_inject("test_sl_cec_num", "NHD Send CEC", output=1, data="FF36")
grp_inject("test_sl_cec_grp", "NHD Send CEC", output="group:Lobby", data="4004")
grp_inject("test_sl_cec_mixed", "NHD Send CEC", output=["group:Lounge", 1], data="0000")
grp_inject("test_sl_lst_ir_on", "NHD Listen", endpoint="out1", kind="ir", enabled=True)
grp_inject("test_sl_lst_ir_off", "NHD Listen", endpoint="group:Lobby", kind="ir", enabled=False)
grp_inject("test_sl_lst_ser_on", "NHD Listen", endpoint=["in3", "out3"], kind="serial", enabled="on")
grp_inject("test_sl_lst_ser_off", "NHD Listen", endpoint="in1", kind="serial", enabled="off")
grp_inject("test_sl_lst_cec_on", "NHD Listen", endpoint="group:Lobby", kind="cec", enabled=True)
grp_inject("test_sl_lst_cec_off", "NHD Listen", endpoint="out2", kind="cec", enabled=False)
# Invalid / rejection cases (must report problem and send nothing)
grp_inject("test_sl_bad_ir_quote", "NHD Send IR", endpoint="in1", data='0000 "bad"')
grp_inject("test_sl_bad_ser_quote", "NHD Send Serial", endpoint="out1", data='vol "bad"')
grp_inject("test_sl_bad_ser_spec", "NHD Send Serial", endpoint="out1", data="OK", baud=1234)
grp_inject("test_sl_bad_ser_cr", "NHD Send Serial", endpoint="out1", data="OK", cr=1)
grp_inject("test_sl_bad_ser_lf", "NHD Send Serial", endpoint="out1", data="OK", lf="yes")
grp_inject("test_sl_bad_ser_hex", "NHD Send Serial", endpoint="out1", data="4c 6f", hex="true")
grp_inject("test_sl_bad_ser_hex_gg", "NHD Send Serial", endpoint="out1", data="GG", hex=True)
grp_inject("test_sl_bad_ser_hex_nospace", "NHD Send Serial", endpoint="out1", data="4c6f", hex=True)
grp_inject("test_sl_bad_cec_quote", "NHD Send CEC", output=1, data='FF"36')
grp_inject("test_sl_bad_cec_space", "NHD Send CEC", output=1, data="FF 36")
grp_inject("test_sl_bad_cec_odd", "NHD Send CEC", output=1, data="FF3")
grp_inject("test_sl_bad_cec_tx", "NHD Send CEC", output="in1", data="FF36")
grp_inject("test_sl_bad_lst_kind", "NHD Listen", endpoint="out1", kind="audio", enabled=True)
grp_inject("test_sl_bad_lst_en", "NHD Listen", endpoint="out1", kind="cec")
grp_inject("test_sl_bad_grp", "NHD Send IR", endpoint="group:Nope", data="0000")
grp_inject("test_sl_bad_empty_grp", "NHD Send Serial", endpoint="group:Empty", data="OK")
grp_inject("test_sl_bad_alias", "NHD Send IR", endpoint="in9", data="0000")
grp_inject("test_sl_bad_ep", "NHD Listen", endpoint="usb1", kind="ir", enabled=True)
# Test helper: clear nhd_received and set serialOpen=true to verify deploy reset
flow.append({"id": "test_sl_set_serial_open", "type": "inject", "z": tab["id"], "name": "test_sl_set_serial_open", "props": [],
             "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 420, "wires": [["test_sl_set_serial_open_chg"]]})
flow.append({"id": "test_sl_set_serial_open_chg", "type": "change", "z": tab["id"], "name": "test_sl_set_serial_open_chg",
             "rules": [{"t": "set", "p": "nhd_parser.serialOpen", "pt": "global", "to": "true", "tot": "bool"}],
             "action": "", "property": "", "from": "", "to": "", "reg": False, "x": 240, "y": 420, "wires": [[]]})
# test-only injects for Q34 reboot (controller, encoder, zone, combined TRX, and invalid targets)
grp_inject("test_rb_ctl", "NHD Reboot", endpoint="controller")
grp_inject("test_rb_in1", "NHD Reboot", endpoint="in1")
grp_inject("test_rb_zone_mix", "NHD Reboot", endpoint=["group:Lobby", "in1"])
grp_inject("test_rb_trx", "NHD Reboot", endpoint=["in3", "out3"])
grp_inject("test_rb_bad_missing", "NHD Reboot")
grp_inject("test_rb_bad_empty", "NHD Reboot", endpoint=[])
grp_inject("test_rb_bad_mix_ctl", "NHD Reboot", endpoint=["controller", "in1"])
grp_inject("test_rb_bad_grp", "NHD Reboot", endpoint="group:Nope")
grp_inject("test_rb_bad_grp_case", "NHD Reboot", endpoint="GROUP:Lobby")
grp_inject("test_rb_bad_empty_grp", "NHD Reboot", endpoint="group:Empty")
grp_inject("test_rb_bad_alias", "NHD Reboot", endpoint="in9")
grp_inject("test_rb_bad_partial", "NHD Reboot", endpoint=["in1", "in9"])
grp_inject("test_rb_bad_usb", "NHD Reboot", endpoint="usb1")
grp_inject("test_rb_bad_str", "NHD Reboot", endpoint="bogus")
flow.append({"id": "test_rb_backdate_in1", "type": "inject", "z": tab["id"], "name": "test_rb_backdate_in1", "props": [],
             "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 520, "wires": [["test_rb_backdate_in1_chg"]]})
flow.append({"id": "test_rb_backdate_in1_chg", "type": "change", "z": tab["id"], "name": "test_rb_backdate_in1_chg",
             "rules": [{"t": "set", "p": "nhd_parser.rebootMeta.in1.ackAt", "pt": "global", "to": "$millis() - 100000", "tot": "jsonata"}],
             "action": "", "property": "", "from": "", "to": "", "reg": False, "x": 260, "y": 520, "wires": [[]]})
flow.append({"id": "test_rb_set_reboot_open", "type": "inject", "z": tab["id"], "name": "test_rb_set_reboot_open", "props": [],
             "repeat": "", "crontab": "", "once": False, "onceDelay": 0.1, "topic": "", "x": 100, "y": 470, "wires": [["test_rb_set_reboot_open_chg"]]})
flow.append({"id": "test_rb_set_reboot_open_chg", "type": "change", "z": tab["id"], "name": "test_rb_set_reboot_open_chg",
             "rules": [{"t": "set", "p": "nhd_parser.rebootOpen", "pt": "global", "to": "true", "tot": "bool"}],
             "action": "", "property": "", "from": "", "to": "", "reg": False, "x": 240, "y": 470, "wires": [[]]})
json.dump(flow, open(dst, "w"))
PY
  "$NR" deploy "$tmp" >/dev/null
}

deploy_flow

wait_ctx() {
  local key="$1" expr="$2" max_tries="${3:-20}" tries=0 raw="" val=""
  while [ "$tries" -lt "$max_tries" ]; do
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

wait_nhd() { wait_ctx nhd "$1" "${2:-20}"; }
# Messages the test tap saw on NHD State Changed: list of {t: topic, p: payload}; g is that list.
wait_log() { wait_ctx nhd_testlog "$1" "${2:-20}"; }

# Wait until a node's status on Node-RED's /comms WebSocket matches fill, shape and text.
# Uses Python stdlib only (no external websocket dependency).
node_status_wait() {
  local node_id="$1" want_fill="$2" want_shape="$3" want_text="$4" timeout_s="${5:-6}"
  python3 - "$NR_PORT" "$node_id" "$want_fill" "$want_shape" "$want_text" "$timeout_s" <<'PY'
import base64, hashlib, json, os, socket, struct, sys, time

port = int(sys.argv[1])
node_id = sys.argv[2]
want_fill = sys.argv[3]
want_shape = sys.argv[4]
want_text = sys.argv[5]
timeout_s = float(sys.argv[6])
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
    sock.sendall(bytes(hdr) + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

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
        and st.get("shape") == want_shape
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
    send_frame(sock, 0x1, json.dumps({"subscribe": topic}).encode("utf-8"))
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
        elif opcode == 0x0 and frag_active:
            frag.extend(payload)
            if fin:
                frag_active = False
        else:
            continue
        if frag_active:
            continue
        try:
            msgs = json.loads(frag.decode("utf-8"))
        except Exception:
            continue
        if isinstance(msgs, dict):
            msgs = [msgs]
        for m in msgs:
            if isinstance(m, dict) and m.get("topic") == topic:
                last = m.get("data")
                if matches(last):
                    print(json.dumps(last))
                    sys.exit(0)
except Exception as exc:
    print(f"FAIL nhd-ctl status {topic}: want {want_fill}/{want_shape}/{want_text!r} last={last!r} err={exc}", file=sys.stderr)
    sys.exit(1)
finally:
    if sock is not None:
        try:
            sock.close()
        except Exception:
            pass
print(f"FAIL nhd-ctl status {topic}: want {want_fill}/{want_shape}/{want_text!r} last={last!r}", file=sys.stderr)
sys.exit(1)
PY
}

nhd_status_wait() {
  node_status_wait "$NHD_PROB_ID" "$1" dot "$2" "${3:-6}" >/dev/null
}

wd_status_wait() {
  node_status_wait "$NHD_WD_ID" "$1" "$2" "$3" "${4:-8}" >/dev/null
}

fire_inject() {
  local name="$1" inj_id=""
  inj_id="$(python3 -c 'import json,sys; print([n["id"] for n in json.load(open(sys.argv[1])) if n.get("type")=="inject" and n.get("name")==sys.argv[2]][0])' "$FLOW_SRC" "$name")"
  python3 -c 'import sys,urllib.request; urllib.request.urlopen(urllib.request.Request(sys.argv[1], data=b"", method="POST"), timeout=5)' "http://127.0.0.1:${NR_PORT}/inject/${inj_id}"
}

nhd_discover() {
  sleep 3.2
  fire_inject_id "$DISC_INJ_ID"
}

# sim_in prints the commands the simulator received (one per line); sim_state prints one state key as JSON.
sim_in() {
  "$NR" sim show nhd-ctl | python3 -c 'import json,sys; [print(e["text"]) for e in json.load(sys.stdin)["log"] if e["dir"] == "in"]'
}
sim_snapshot() {
  "$NR" sim show nhd-ctl > "$1"
}
wait_sim_cmds_since() {
  local snap="$1" timeout_s="$2" want_json="$3"
  local deadline=$((SECONDS + timeout_s))
  while [ "$SECONDS" -le "$deadline" ]; do
    "$NR" sim show nhd-ctl > "$WORK_DIR/sim-after.json" 2>/dev/null || true
    if python3 - "$snap" "$WORK_DIR/sim-after.json" "$want_json" <<'PY'
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
want = json.loads(sys.argv[3])
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
lines = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
remaining = list(lines)
for cmd in want:
    if cmd in remaining:
        remaining.remove(cmd)
    else:
        sys.exit(1)
sys.exit(0)
PY
    then
      return 0
    fi
    sleep 0.2
  done
  printf 'FAIL nhd-ctl: timed out waiting for simulator commands %s\n' "$want_json" >&2
  exit 1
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
nhd_status_wait red "4 problem(s)"
printf 'PASS nhd-ctl combined TRX alias registers IN3 and OUT3; partial/bad combo -> problems (red 4 problem(s))\n'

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
assert_sent 'config set device audio volume up analog OUT1-MAIN'
printf 'PASS nhd-ctl analog volume up + mute/unmute\n'

# 8. Display power (CEC onetouchplay / standby) and per-output displayPowerAt ack timestamp
fire_inject "Display on OUT1"
wait_nhd 'g.get("displayPower",{}).get("out1") == "on" and isinstance(g.get("displayPowerAt",{}).get("out1"), int)'
wait_log "any(e['t'] == 'nhd.displayPower.out1' and e['p'] == 'on' for e in g)"
DPA_T1="$(python3 -c 'import json,sys,urllib.request; d=json.loads(urllib.request.urlopen(sys.argv[1],timeout=3).read()); print(json.loads(d["msg"])["displayPowerAt"]["out1"])' "http://127.0.0.1:${NR_PORT}/context/global/nhd?store=default")"
DP_COUNT_1="$(python3 -c 'import json,sys,urllib.request; d=json.loads(urllib.request.urlopen(sys.argv[1],timeout=3).read()); log=json.loads(d["msg"]); print(sum(1 for e in log if e["t"]=="nhd.displayPower.out1"))' "http://127.0.0.1:${NR_PORT}/context/global/nhd_testlog?store=default")"
wait_log "any(e['t'] == 'nhd.displayPowerAt.out1' and e['p'] == ${DPA_T1} for e in g)"
assert_sent 'config set device cec onetouchplay OUT1-MAIN'
# Repeat on -> on echo must advance displayPowerAt and emit nhd.displayPowerAt.out1 even though rbe suppresses nhd.displayPower.out1
sleep 0.05
fire_inject "Display on OUT1"
wait_nhd "g.get('displayPower',{}).get('out1') == 'on' and isinstance(g.get('displayPowerAt',{}).get('out1'), int) and g['displayPowerAt']['out1'] > ${DPA_T1}"
DPA_T2="$(python3 -c 'import json,sys,urllib.request; d=json.loads(urllib.request.urlopen(sys.argv[1],timeout=3).read()); print(json.loads(d["msg"])["displayPowerAt"]["out1"])' "http://127.0.0.1:${NR_PORT}/context/global/nhd?store=default")"
wait_log "any(e['t'] == 'nhd.displayPowerAt.out1' and e['p'] == ${DPA_T2} for e in g)"
DP_COUNT_2="$(python3 -c 'import json,sys,urllib.request; d=json.loads(urllib.request.urlopen(sys.argv[1],timeout=3).read()); log=json.loads(d["msg"]); print(sum(1 for e in log if e["t"]=="nhd.displayPower.out1"))' "http://127.0.0.1:${NR_PORT}/context/global/nhd_testlog?store=default")"
if [ "$DP_COUNT_2" != "$DP_COUNT_1" ]; then
  printf 'FAIL nhd-ctl displayPowerAt: expected rbe to suppress duplicate nhd.displayPower.out1 (%s -> %s)\n' "$DP_COUNT_1" "$DP_COUNT_2" >&2
  exit 1
fi
fire_inject "Display standby OUT1"
wait_nhd "g.get('displayPower',{}).get('out1') == 'standby' and isinstance(g.get('displayPowerAt',{}).get('out1'), int) and g['displayPowerAt']['out1'] > ${DPA_T2}"
DPA_T3="$(python3 -c 'import json,sys,urllib.request; d=json.loads(urllib.request.urlopen(sys.argv[1],timeout=3).read()); print(json.loads(d["msg"])["displayPowerAt"]["out1"])' "http://127.0.0.1:${NR_PORT}/context/global/nhd?store=default")"
wait_log "any(e['t'] == 'nhd.displayPower.out1' and e['p'] == 'standby' for e in g)"
wait_log "any(e['t'] == 'nhd.displayPowerAt.out1' and e['p'] == ${DPA_T3} for e in g)"
assert_sent 'config set device cec standby OUT1-MAIN'
printf 'PASS nhd-ctl displayPower + displayPowerAt (CEC on/repeat-on/standby)\n'

# 9. Input port (video_source_switch hdmi / usb-c)
fire_inject "IN1 use USB-C"
wait_nhd 'g.get("inputPort",{}).get("in1") == "usb-c"'
wait_log "any(e['t'] == 'nhd.inputPort.in1' and e['p'] == 'usb-c' for e in g)"
assert_sent 'config set device info video_source_switch=usb-c IN1-PRESENT'
fire_inject "IN1 use HDMI"
wait_nhd 'g.get("inputPort",{}).get("in1") == "hdmi"'
wait_log "any(e['t'] == 'nhd.inputPort.in1' and e['p'] == 'hdmi' for e in g)"
assert_sent 'config set device info video_source_switch=hdmi IN1-PRESENT'
printf 'PASS nhd-ctl inputPort (video_source_switch hdmi/usb-c)\n'

# 10. endpointsOnline (devicelist is ..., including combined TRX expanding to in3 + out3)
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("endpointsOnline") == ["in1","in2","out1","in3","out3"]'
wait_log "any(e['t'] == 'nhd.endpointsOnline' and e['p'] == ['in1','in2','out1','in3','out3'] for e in g)"
printf 'PASS nhd-ctl endpointsOnline (devicelist incl. combined TRX)\n'

# 11. notify re-query (unsolicited notify video/endpoint triggers poll and refreshes state)
"$NR" sim set nhd-ctl video '{"OUT1-MAIN":"IN2-COLLAB","OUT2-COLLAB":"NULL","IN3OUT3-HUDDLE-LOUNGE":"NULL"}' >/dev/null
sim_snapshot "$WORK_DIR/notify-video-b.json"
"$NR" sim send nhd-ctl 'notify video found OUT1-MAIN IN2-COLLAB' >/dev/null
wait_sim_cmds_since "$WORK_DIR/notify-video-b.json" 8 '["matrix video get OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE","matrix usb get USB1-Camera","config get devicelist"]'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in2"'
sleep 2.5
sim_snapshot "$WORK_DIR/notify-ep-b.json"
"$NR" sim send nhd-ctl 'notify endpoint online OUT2-COLLAB' >/dev/null
wait_sim_cmds_since "$WORK_DIR/notify-ep-b.json" 8 '["matrix video get OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE","matrix usb get USB1-Camera","config get devicelist"]'
printf 'PASS nhd-ctl notify video + notify endpoint trigger re-query\n'

# 12. Q5: Aliases with spaces (regular and combined) are reported as unrecognised and excluded; clean map turns green
"$NR" sim set nhd-ctl aliases '{"NHD-510-TX-00000001":"IN1-PRESENT","NHD-500-TXv2-00000002":"IN2-COLLAB","NHD-500-TX-00000006":"IN3-West Hall","NHD-500-TRX-00000007":"IN4OUT4-East Wing","NHD-500-RXv2-00000003":"OUT1-MAIN","NHD-500-RXv2-00000004":"OUT2-COLLAB","NHD-USB-TRX-00000005":"USB1-Camera"}' >/dev/null
nhd_discover
wait_nhd 'sorted(g.get("problems", [])) == ["NHD-500-TRX-00000007: unrecognised alias IN4OUT4-East Wing", "NHD-500-TX-00000006: unrecognised alias IN3-West Hall"] and g.get("endpoints") == {"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and "3" not in g["endpoints"]["inputs"] and "4" not in g["endpoints"]["inputs"] and "4" not in g["endpoints"]["outputs"]'
nhd_status_wait red "2 problem(s)"
printf 'PASS nhd-ctl Q5 aliases with spaces (regular + combined) -> unrecognised (red 2 problem(s))\n'

# A single discovered USB2 must still report the gap before it.
"$NR" sim set nhd-ctl aliases "${CLEAN_ALIASES/USB1-Camera/USB2-Camera}" >/dev/null
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL","USB2-Camera":"NULL"}' >/dev/null
nhd_discover
wait_nhd 'g.get("problems") == ["USB1 is missing (numbering has a gap)"] and g.get("endpoints", {}).get("usb") == {"2":"USB2-Camera"}'
nhd_status_wait red "1 problem(s)"
printf 'PASS nhd-ctl discovery reports missing USB1 when only USB2 is present\n'

"$NR" sim set nhd-ctl aliases "$CLEAN_ALIASES" >/dev/null
nhd_discover
CLEAN_MAP='g.get("problems") == [] and g.get("endpoints") == {"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and g.get("ids") == {"in1-present":"in1","in2-collab":"in2","out1-main":"out1","out2-collab":"out2","usb1-camera":"usb1"}'
wait_nhd "$CLEAN_MAP"
"$NR" sim set nhd-ctl usb '{"USB1-Camera":"NULL"}' >/dev/null
nhd_status_wait green "endpoints ok"
printf 'PASS nhd-ctl Q8 clean discovery clears problems (green endpoints ok)\n'

# 13. Q6: Silent discovery keeps confirmed endpoints/ids and reports "no endpoints discovered"
SILENT_PRED='"discovered" not in g and g.get("problems") == ["no endpoints discovered"] and g.get("endpoints") == {"inputs":{"1":"IN1-PRESENT","2":"IN2-COLLAB"},"outputs":{"1":"OUT1-MAIN","2":"OUT2-COLLAB"},"usb":{"1":"USB1-Camera"}} and g.get("ids") == {"in1-present":"in1","in2-collab":"in2","out1-main":"out1","out2-collab":"out2","usb1-camera":"usb1"}'
wait_parser() { wait_ctx nhd_parser "$1" "${2:-20}"; }

# 13a. Silent periodic rediscovery
"$NR" sim set nhd-ctl aliases '{}' >/dev/null
sim_snapshot "$WORK_DIR/disc-per-b.json"
nhd_discover
wait_sim_cmds_since "$WORK_DIR/disc-per-b.json" 8 '["config get name"]'
wait_nhd "$SILENT_PRED" 8
wait_parser 'g.get("discovered") == {}' 8
nhd_status_wait red "1 problem(s)"
"$NR" sim set nhd-ctl aliases "$CLEAN_ALIASES" >/dev/null
nhd_discover
wait_nhd "$CLEAN_MAP" 8
nhd_status_wait green "endpoints ok"
printf 'PASS nhd-ctl Q6 silent periodic rediscovery keeps confirmed map, then clears\n'

# 13b. Back-to-back paced discoveries (#1 answered, #2 silent 500 ms later)
sleep 3.5
sim_snapshot "$WORK_DIR/disc-b2b-b.json"
for _i in 1 2 3 4 5 6 7 8 9 10; do
  fire_inject "Sink power on OUT1" >/dev/null
done
fire_inject_id "$DISC_INJ_ID" >/dev/null
sleep 3.2
fire_inject_id "$DISC_INJ_ID" >/dev/null
b2b_deadline=$((SECONDS + 12))
ok_b2b_first=0
while [ "$SECONDS" -le "$b2b_deadline" ]; do
  "$NR" sim show nhd-ctl > "$WORK_DIR/disc-b2b-a.json" 2>/dev/null || true
  if python3 - "$WORK_DIR/disc-b2b-b.json" "$WORK_DIR/disc-b2b-a.json" <<'PY'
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
PY
  then
    "$NR" sim set nhd-ctl aliases '{}' >/dev/null
    ok_b2b_first=1
    break
  fi
  sleep 0.1
done
[ "$ok_b2b_first" -eq 1 ] || { printf 'FAIL nhd-ctl Q6 back-to-back: first config get name never observed\n' >&2; exit 1; }
wait_sim_cmds_since "$WORK_DIR/disc-b2b-b.json" 10 '["config get name","config get name"]'
wait_nhd "$SILENT_PRED" 8
wait_parser 'g.get("discovered") == {}' 8
nhd_status_wait red "1 problem(s)"
"$NR" sim set nhd-ctl aliases "$CLEAN_ALIASES" >/dev/null
nhd_discover
wait_nhd "$CLEAN_MAP" 8
nhd_status_wait green "endpoints ok"
printf 'PASS nhd-ctl Q6 back-to-back discoveries keep confirmed map, then clears\n'

# 13c. Fresh deploy with empty aliases (startup discovery)
"$NR" sim set nhd-ctl aliases '{}' >/dev/null
sim_snapshot "$WORK_DIR/disc-empty-b.json"
deploy_flow
wait_sim_cmds_since "$WORK_DIR/disc-empty-b.json" 8 '["config get name"]'
wait_nhd "$SILENT_PRED" 8
wait_parser 'g.get("discovered") == {}' 8
nhd_status_wait red "1 problem(s)"
"$NR" sim set nhd-ctl aliases "$CLEAN_ALIASES" >/dev/null
nhd_discover
wait_nhd "$CLEAN_MAP" 8
nhd_status_wait green "endpoints ok"
printf 'PASS nhd-ctl Q6 silent startup deploy keeps confirmed map, then clears\n'

# 14. NHD_INPUTS / NHD_OUTPUTS count mismatch and blank/non-numeric guards
deploy_flow "" "" '{"NHD_INPUTS":"3","NHD_OUTPUTS":"1"}'
wait_nhd 'g.get("problems") == ["found 2 input(s) (IN<n>), NHD_INPUTS is 3", "found 2 output(s) (OUT<n>), NHD_OUTPUTS is 1"]' 12
nhd_status_wait red "2 problem(s)"
deploy_flow "" "" '{"NHD_INPUTS":{"value":"","type":"str"},"NHD_OUTPUTS":{"value":"abc","type":"str"}}'
wait_nhd 'g.get("problems") == ["NHD_INPUTS is not set", "NHD_OUTPUTS is not set"]' 12
nhd_status_wait red "2 problem(s)"
printf 'PASS nhd-ctl NHD_INPUTS/NHD_OUTPUTS count mismatch + blank/non-numeric guards\n'

# 15. Watchdog socket lost (simulator stopped) and recovery on reconnect (+ onlineSince)
deploy_flow
wait_nhd 'g.get("online") is True and isinstance(g.get("onlineSince"), int) and g["onlineSince"] > 1700000000000'
ONLINE_SINCE_1="$(python3 -c 'import json,urllib.request; d=json.loads(urllib.request.urlopen("http://127.0.0.1:'"${NR_PORT}"'/context/global/nhd?store=default",timeout=3).read()); print(json.loads(d["msg"])["onlineSince"])')"
wait_log "any(e['t'] == 'nhd.onlineSince' and e['p'] == ${ONLINE_SINCE_1} for e in g)"
wd_status_wait green dot "online"
"$NR" sim stop nhd-ctl >/dev/null
wait_nhd 'g.get("online") is False and g.get("onlineSince") is None' 10
wait_log "[e['p'] for e in g if e['t'] == 'nhd.onlineSince'][-1] is None"
wd_status_wait red ring "offline – socket lost"
sleep 0.1
"$NR" sim start nhd-ctl nhd-ctl "$SIM_HOST" >/dev/null
seed_nhd_state
wait_nhd "g.get('online') is True and isinstance(g.get('onlineSince'), int) and g['onlineSince'] > ${ONLINE_SINCE_1}" 35
wd_status_wait green dot "online"
printf 'PASS nhd-ctl watchdog socket lost -> offline (onlineSince null) and recovers with new onlineSince\n'

# 16. Watchdog offline on reply silence (TIMEOUT_MS=3000 with silent loopback TCP server inside the container)
"$ENGINE" exec -d "$NR_CONTAINER" node -e '
const fs = require("fs");
const net = require("net");
const conns = new Set();
fs.writeFileSync("/tmp/nrp-silent.pid", String(process.pid));
const srv = net.createServer((c) => {
  conns.add(c);
  c.on("data", () => {});
  c.on("close", () => conns.delete(c));
  c.on("error", () => conns.delete(c));
});
srv.listen(0, "127.0.0.1", () => {
  fs.writeFileSync("/tmp/nrp-silent.port", String(srv.address().port));
});
setInterval(() => {
  if (fs.existsSync("/tmp/nrp-silent.cmd")) {
    const msg = fs.readFileSync("/tmp/nrp-silent.cmd");
    fs.unlinkSync("/tmp/nrp-silent.cmd");
    for (const c of conns) {
      try { c.write(msg); } catch (_) {}
    }
  }
}, 50);
' >/dev/null
SILENT_PORT=""
for _i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  SILENT_PORT="$("$ENGINE" exec "$NR_CONTAINER" cat /tmp/nrp-silent.port 2>/dev/null || true)"
  [ -n "$SILENT_PORT" ] && break
  sleep 0.2
done
[ -n "$SILENT_PORT" ] || { printf 'FAIL nhd-ctl: in-container silent TCP server did not start\n' >&2; exit 1; }

# Patch tcp request port temporarily to SILENT_PORT and watchdog TIMEOUT_MS=3000 (poll off so silence persists)
python3 - "$FLOW_SRC" "$WORK_DIR/nhd-wd-silent.json" "$SILENT_PORT" <<'PY'
import json, sys
src, dst, port = sys.argv[1:4]
flow = json.load(open(src))
tab = next(n for n in flow if n.get("type") == "tab")
for e in tab.get("env", []):
    if e.get("name") == "NHD_IP":
        e["value"] = "127.0.0.1"
tcp = next(n for n in flow if n.get("type") == "tcp request")
tcp["port"] = str(port)
wd = next(n for n in flow if n.get("name") == "NHD Watchdog")
wd["env"] = [{"name": "TIMEOUT_MS", "value": "3000", "type": "num"}]
poll = next(n for n in flow if n.get("type") == "inject" and n.get("name") == "Poll every 30s")
poll["once"] = False
poll["repeat"] = ""
json.dump(flow, open(dst, "w"))
PY
"$NR" deploy "$WORK_DIR/nhd-wd-silent.json" >/dev/null
sleep 1
"$ENGINE" exec "$NR_CONTAINER" sh -c 'printf "Welcome to NetworkHD\r\n" > /tmp/nrp-silent.cmd' >/dev/null
wait_nhd 'g.get("online") is True' 8
wd_status_wait green dot "online"
wait_nhd 'g.get("online") is False' 10
wd_status_wait red ring "offline – no reply 3 s"
"$ENGINE" exec "$NR_CONTAINER" sh -c 'printf "Welcome to NetworkHD\r\n" > /tmp/nrp-silent.cmd' >/dev/null
wait_nhd 'g.get("online") is True' 8
wd_status_wait green dot "online"
"$ENGINE" exec "$NR_CONTAINER" sh -c 'kill $(cat /tmp/nrp-silent.pid 2>/dev/null) 2>/dev/null || true; rm -f /tmp/nrp-silent.pid /tmp/nrp-silent.port /tmp/nrp-silent.cmd' >/dev/null 2>&1 || true
printf 'PASS nhd-ctl watchdog reply-silence timeout -> offline and recovers on reply\n'

# ---------------------------------------------------------------------------
# Video walls (API Sections 10 and 13.4). The simulator profile seeds wall OfficeVW with scenes
# Splitmode and Combined, logical screen Combined_TopTwo and wscene windowscene.
# ---------------------------------------------------------------------------
"$NR" sim set nhd-ctl aliases "$BASE_ALIASES" >/dev/null
"$NR" sim set nhd-ctl videowall "$VW_SEED" >/dev/null
deploy_flow
wait_nhd 'g.get("online") is True'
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

# V9c. Q13: Published global.nhd holds no parser working state, and vw get / scene get / wscene2 get
# stage in global.nhd_parser until the blank line ending each reply.
get_ctx() {
  python3 - "$1" "http://127.0.0.1:${NR_PORT}/context/global/${1}?store=default" <<'PY'
import json, sys, urllib.request
raw = urllib.request.urlopen(sys.argv[2], timeout=3).read().decode("utf-8").strip()
d = json.loads(raw) if raw else {}
if d.get("format") == "undefined" or "msg" not in d:
    print("null")
else:
    print(d["msg"])
PY
}

# Seed a baseline complete vw get with Row n: lines (including combined TRX IN3OUT3 -> out3)
"$NR" sim send nhd-ctl \
  'Video wall information:' \
  'OfficeVW-Combined_TopTwo IN1-PRESENT' \
  'Row 1: OUT1-MAIN OUT2-COLLAB' \
  'LobbyVW-Grid_Center IN1-PRESENT' \
  'Row 1: OUT2-COLLAB' \
  '' >/dev/null
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in1'} and $WALLS.get('outputs') == {'1': True, '2': True} and $WALLS.get('lscreenOutputs') == {'Combined_TopTwo': {'1': True, '2': True}} and g.get('videowallOutputs') == {'1': True, '2': True} and $LOBBY.get('outputs') == {'2': True} and $LOBBY.get('lscreenOutputs') == {'Grid_Center': {'2': True}}"

# Verify zero private/working keys leaked into global.nhd
FORBIDDEN_KEYS='["_vwSection","_vwCurWall","_vwCurLscreen","_matrixSection","discovered"]'
wait_nhd "not any(k in g for k in $FORBIDDEN_KEYS)"
LOG_BASE="$(get_ctx nhd_testlog | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"

assert_vw_unchanged_and_quiet() {
  local step="$1"
  python3 - "$step" "$LOG_BASE" "$(get_ctx nhd)" "$(get_ctx nhd_testlog)" <<'PY'
import json, sys
step, base, nhd, log = sys.argv[1], int(sys.argv[2]), json.loads(sys.argv[3]), json.loads(sys.argv[4])
for k in ("_vwSection", "_vwCurWall", "_vwCurLscreen", "_matrixSection", "discovered"):
    if k in nhd:
        print(f"FAIL nhd-ctl Q13 ({step}): forbidden key {k!r} in global.nhd", file=sys.stderr)
        sys.exit(1)
vw = nhd.get("videowalls", {}).get("OfficeVW", {})
if vw.get("lscreens") != {"Combined_TopTwo": "in1"}:
    print(f"FAIL nhd-ctl Q13 ({step}): OfficeVW.lscreens changed early: {vw.get('lscreens')}", file=sys.stderr)
    sys.exit(1)
if vw.get("outputs") != {"1": True, "2": True}:
    print(f"FAIL nhd-ctl Q13 ({step}): OfficeVW.outputs changed early: {vw.get('outputs')}", file=sys.stderr)
    sys.exit(1)
if vw.get("lscreenOutputs") != {"Combined_TopTwo": {"1": True, "2": True}}:
    print(f"FAIL nhd-ctl Q13 ({step}): OfficeVW.lscreenOutputs changed early: {vw.get('lscreenOutputs')}", file=sys.stderr)
    sys.exit(1)
if nhd.get("videowallOutputs") != {"1": True, "2": True}:
    print(f"FAIL nhd-ctl Q13 ({step}): videowallOutputs changed early: {nhd.get('videowallOutputs')}", file=sys.stderr)
    sys.exit(1)
new_events = [e for e in log[base:] if e["t"].startswith("nhd.videowall")]
if new_events:
    print(f"FAIL nhd-ctl Q13 ({step}): premature State Changed events: {new_events}", file=sys.stderr)
    sys.exit(1)
PY
}

# Send a replacement vw get one line at a time (2 lscreens on OfficeVW + 1 on LobbyVW)
"$NR" sim send nhd-ctl 'Video wall information:' >/dev/null
wait_parser 'g.get("vwSection") == "vw"' 6
sleep 0.3
assert_vw_unchanged_and_quiet "after header"

"$NR" sim send nhd-ctl 'OfficeVW-Combined_TopTwo IN2-COLLAB' >/dev/null
sleep 0.3
assert_vw_unchanged_and_quiet "after first lscreen"

"$NR" sim send nhd-ctl 'Row 1: IN3OUT3-HUDDLE-LOUNGE OUT2-COLLAB' >/dev/null
sleep 0.3
assert_vw_unchanged_and_quiet "after Row 1"

"$NR" sim send nhd-ctl 'OfficeVW-Combined_Bottom IN1-PRESENT' >/dev/null
sleep 0.3
assert_vw_unchanged_and_quiet "after second OfficeVW lscreen"

"$NR" sim send nhd-ctl 'LobbyVW-Grid_Center IN2-COLLAB' >/dev/null
sleep 0.3
assert_vw_unchanged_and_quiet "after LobbyVW lscreen"

# Blank line ends vw get and commits everything in one write
"$NR" sim send nhd-ctl '' >/dev/null
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in2', 'Combined_Bottom': 'in1'} and $WALLS.get('outputs') == {'2': True, '3': True} and $WALLS.get('lscreenOutputs') == {'Combined_TopTwo': {'2': True, '3': True}} and g.get('videowallOutputs') == {'2': True, '3': True} and $LOBBY.get('lscreens') == {'Grid_Center': 'in2'} and $LOBBY.get('outputs') == {} and $LOBBY.get('lscreenOutputs') == {} and not any(k in g for k in $FORBIDDEN_KEYS)" 8
wait_parser 'g.get("vwSection") == ""' 6
# Check State Changed emitted the new videowallOutputs and all 3 lscreens (flattened across 2 walls)
python3 - "$LOG_BASE" "$(get_ctx nhd_testlog)" <<'PY'
import json, sys
base, log = int(sys.argv[1]), json.loads(sys.argv[2])
new_ev = {(e["t"], json.dumps(e["p"], sort_keys=True)) for e in log[base:] if e["t"].startswith("nhd.videowall")}
want = {
    ("nhd.videowallOutputs", '{"2": true, "3": true}'),
    ("nhd.videowall.OfficeVW.lscreen.Combined_TopTwo", '"in2"'),
    ("nhd.videowall.OfficeVW.lscreen.Combined_Bottom", '"in1"'),
    ("nhd.videowall.LobbyVW.lscreen.Grid_Center", '"in2"'),
}
missing = want - new_ev
if missing:
    print(f"FAIL nhd-ctl Q13 commit events missing: {missing} (got {new_ev})", file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl Q13 vw get buffered until blank line, committed atomically\n'

# Truncated vw get aborted by matrix header leaves published state intact
"$NR" sim send nhd-ctl 'Video wall information:' 'OfficeVW-Combined_TopTwo IN1-PRESENT' >/dev/null
wait_parser 'g.get("vwSection") == "vw"' 6
"$NR" sim send nhd-ctl 'matrix video information:' '' >/dev/null
wait_parser 'g.get("vwSection") == "" and g.get("matrixSection") == "video"' 6
wait_nhd "$WALLS.get('lscreens') == {'Combined_TopTwo': 'in2', 'Combined_Bottom': 'in1'} and g.get('videowallOutputs') == {'2': True, '3': True}" 6
printf 'PASS nhd-ctl Q13 truncated vw get discarded on matrix header\n'

# scene get and wscene2 get also buffer until blank line (do not empty scenes/wscenes on header)
"$NR" sim send nhd-ctl 'scene list:' >/dev/null
wait_parser 'g.get("vwSection") == "scene"' 6
sleep 0.3
wait_nhd "$WALLS.get('scenes') == ['Splitmode','Combined'] and $LOBBY.get('scenes') == ['Grid']" 6
"$NR" sim send nhd-ctl ' OfficeVW-OnlyOne' >/dev/null
sleep 0.3
wait_nhd "$WALLS.get('scenes') == ['Splitmode','Combined'] and $LOBBY.get('scenes') == ['Grid']" 6
"$NR" sim send nhd-ctl '' >/dev/null
wait_nhd "$WALLS.get('scenes') == ['OnlyOne'] and $LOBBY.get('scenes') == []" 6
wait_parser 'g.get("vwSection") == ""' 6

"$NR" sim send nhd-ctl 'wscene2 list:' >/dev/null
wait_parser 'g.get("vwSection") == "wscene"' 6
sleep 0.3
wait_nhd "$WALLS.get('wscenes') == ['windowscene'] and $LOBBY.get('wscenes') == ['pip']" 6
"$NR" sim send nhd-ctl ' OfficeVW-OnlyWin' >/dev/null
sleep 0.3
wait_nhd "$WALLS.get('wscenes') == ['windowscene'] and $LOBBY.get('wscenes') == ['pip']" 6
"$NR" sim send nhd-ctl '' >/dev/null
wait_nhd "$WALLS.get('wscenes') == ['OnlyWin'] and $LOBBY.get('wscenes') == []" 6
wait_parser 'g.get("vwSection") == ""' 6
printf 'PASS nhd-ctl Q13 scene get and wscene2 get buffer until blank line\n'

# Stray Row n: outside vw get reaches unparsed debug
"$NR" sim send nhd-ctl 'Row 1: OUT1-MAIN' >/dev/null
sleep 0.5
wait_ctx nhd_unparsed '"Row 1: OUT1-MAIN" in g' 6
printf 'PASS nhd-ctl Q13 stray Row n: outside vw get goes to unparsed\n'

# V10. Every video wall reply was parsed: apart from the deliberate control lines (proves the tap sees the debug input)
# and the controller's own "unknown command", nothing reached the unparsed debug
"$NR" sim send nhd-ctl 'zzz control line' >/dev/null
sleep 1
python3 - "http://127.0.0.1:${NR_PORT}/context/global/nhd_unparsed?store=default" <<'PY' || { echo "FAIL nhd-ctl: unparsed lines reached the debug node" >&2; exit 1; }
import json, sys, urllib.request
body = urllib.request.urlopen(sys.argv[1], timeout=3).read().decode("utf-8").strip()
d = json.loads(body) if body else {}
lines = [] if d.get("format") == "undefined" else json.loads(d["msg"])   # undefined: nothing was ever unparsed
bad = [l for l in lines if not l.startswith("unknown command")]
if bad != ["Row 1: OUT1-MAIN", "zzz control line"]:
    print("unparsed:", bad, file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl no video wall reply reached the unparsed debug\n'

# Z1. Q32: Console display groups discovered from config get devicejsonstring (sorted by sequence, TX & ungrouped excluded, combined TRX included)
wait_nhd 'g.get("groups") == {"Lobby": ["out2", "out1"], "Lounge": ["out3", "out1"]}' 10
wait_log "any(e['t'] == 'nhd.groups' and e['p'] == {'Lobby': ['out2', 'out1'], 'Lounge': ['out3', 'out1']} for e in g)"
printf 'PASS nhd-ctl Q32 discovery builds global.nhd.groups in sequence order (excl. TX/ungrouped, incl. combined TRX)\n'

# Z2. Q32: group:<name> expands to one command on route, breakaway, clear, sinkpower, CEC, mixed arrays; unknown/empty -> problem, nothing sent
wait_sent() {
  local want="$1" tries=0
  while [ "$tries" -lt 30 ]; do
    if sim_in | grep -Fxq -- "$want"; then return 0; fi
    sleep 0.2
    tries=$((tries + 1))
  done
  printf 'FAIL nhd-ctl: simulator never received: %s\n' "$want" >&2
  exit 1
}

fire_inject_id test_grp_route_lobby
wait_sent 'matrix set IN1-PRESENT OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in1" and g.get("routes",{}).get("video",{}).get("out2") == "in1"'

fire_inject_id test_grp_route_video_lobby
wait_sent 'matrix video set IN2-COLLAB OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in2" and g.get("routes",{}).get("video",{}).get("out2") == "in2"'

fire_inject_id test_grp_route_audio_lobby
wait_sent 'matrix audio set IN2-COLLAB OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("audio",{}).get("out1") == "in2" and g.get("routes",{}).get("audio",{}).get("out2") == "in2"'

fire_inject_id test_grp_clear_audio_lobby
wait_sent 'matrix audio set null OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("audio",{}).get("out1") == "null" and g.get("routes",{}).get("audio",{}).get("out2") == "null"'

fire_inject_id test_grp_clear_lobby
wait_sent 'matrix set null OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "null" and g.get("routes",{}).get("video",{}).get("out2") == "null"'

fire_inject_id test_grp_sink_on_lobby
wait_sent 'config set device sinkpower on OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("sinkPower",{}).get("out1") == "on" and g.get("sinkPower",{}).get("out2") == "on"'

fire_inject_id test_grp_sink_off_lobby
wait_sent 'config set device sinkpower off OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("sinkPower",{}).get("out1") == "off" and g.get("sinkPower",{}).get("out2") == "off"'

fire_inject_id test_grp_cec_on_lobby
wait_sent 'config set device cec onetouchplay OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("displayPower",{}).get("out1") == "on" and g.get("displayPower",{}).get("out2") == "on"'

fire_inject_id test_grp_cec_off_lobby
wait_sent 'config set device cec standby OUT2-COLLAB OUT1-MAIN'
wait_nhd 'g.get("displayPower",{}).get("out1") == "standby" and g.get("displayPower",{}).get("out2") == "standby"'

fire_inject_id test_grp_route_lounge
wait_sent 'matrix set IN1-PRESENT IN3OUT3-HUDDLE-LOUNGE OUT1-MAIN'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out3") == "in1" and g.get("routes",{}).get("video",{}).get("out1") == "in1"'

fire_inject_id test_grp_route_mixed
wait_sent 'matrix set IN2-COLLAB OUT2-COLLAB OUT1-MAIN IN3OUT3-HUDDLE-LOUNGE'
wait_nhd 'g.get("routes",{}).get("video",{}).get("out1") == "in2" and g.get("routes",{}).get("video",{}).get("out2") == "in2" and g.get("routes",{}).get("video",{}).get("out3") == "in2"'
printf 'PASS nhd-ctl Q32 group:<name> expands to one command across route/breakaway/clear/sinkpower/cec/mixed/TRX\n'

# Unknown and empty groups report a problem and send nothing
sim_snapshot "$WORK_DIR/grp-unknown-b.json"
fire_inject_id test_grp_route_unknown
fire_inject_id test_grp_sink_unknown
fire_inject_id test_grp_cec_unknown
wait_nhd '"unknown group Nope" in g.get("problems", [])' 6
fire_inject_id test_seed_empty_grp
sleep 0.3
fire_inject_id test_grp_route_empty
wait_nhd '"empty group Empty" in g.get("problems", [])' 6
sleep 1
"$NR" sim show nhd-ctl > "$WORK_DIR/grp-unknown-a.json"
python3 - "$WORK_DIR/grp-unknown-b.json" "$WORK_DIR/grp-unknown-a.json" <<'PY'
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
sent = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
bad = [s for s in sent if s.startswith(("matrix set", "config set device sinkpower", "config set device cec"))]
if bad:
    print(f"FAIL nhd-ctl Q32: unknown/empty group sent commands: {bad}", file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl Q32 unknown/empty group reports problem and sends nothing\n'

# Z3. Q32 devicejsonstring edge cases: inline JSON, empty inline/multiline, truncated reply, malformed JSON, stray brace
"$NR" sim send nhd-ctl 'device json string: [{"aliasName":"OUT1-MAIN","group":[{"name":"Solo","sequence":1}]}]' >/dev/null
wait_nhd 'g.get("groups") == {"Solo": ["out1"]}' 6
"$NR" sim send nhd-ctl 'device json string:[]' >/dev/null
wait_nhd 'g.get("groups") == {}' 6
"$NR" sim send nhd-ctl 'device json string:[' '{' '"aliasName" : "OUT2-COLLAB",' '"group" : [{ "name" : "Back", "sequence" : 1 }]' '}' ']' >/dev/null
wait_nhd 'g.get("groups") == {"Back": ["out2"]}' 6
"$NR" sim send nhd-ctl 'device json string:[' ']' >/dev/null
wait_nhd 'g.get("groups") == {}' 6
"$NR" sim send nhd-ctl 'device json string:[' '{' '"aliasName" : "OUT1-MAIN",' '"group" : [{ "name" : "Keep", "sequence" : 1 }]' '}' ']' >/dev/null
wait_nhd 'g.get("groups") == {"Keep": ["out1"]}' 6
# Truncated reply interrupted by matrix header preserves previous groups
"$NR" sim send nhd-ctl 'device json string:[' '{' '"aliasName" : "OUT2-COLLAB",' >/dev/null
wait_parser 'g.get("vwSection") == "devicejson"' 6
"$NR" sim send nhd-ctl 'matrix video information:' '' >/dev/null
wait_parser 'g.get("vwSection") == "" and g.get("matrixSection") == "video"' 6
wait_nhd 'g.get("groups") == {"Keep": ["out1"]}' 6
# Malformed JSON triggers catch -> problem, preserves previous groups
"$NR" sim send nhd-ctl 'device json string:[' '{not valid json' ']' >/dev/null
wait_nhd '"invalid devicejsonstring reply" in g.get("problems", []) and g.get("groups") == {"Keep": ["out1"]}' 6
# Stray JSON brace outside devicejson goes to unparsed
"$NR" sim send nhd-ctl '{stray-brace}' >/dev/null
wait_ctx nhd_unparsed '"{stray-brace}" in g' 6
sleep 0.5
python3 - "http://127.0.0.1:${NR_PORT}/context/global/nhd_unparsed?store=default" <<'PY' || { echo "FAIL nhd-ctl Q32: unexpected unparsed lines" >&2; exit 1; }
import json, sys, urllib.request
body = urllib.request.urlopen(sys.argv[1], timeout=3).read().decode("utf-8").strip()
d = json.loads(body) if body else {}
lines = [] if d.get("format") == "undefined" else json.loads(d["msg"])
bad = [l for l in lines if not l.startswith("unknown command")]
if bad != ["Row 1: OUT1-MAIN", "zzz control line", "{stray-brace}"]:
    print("unparsed:", bad, file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl Q32 devicejsonstring inline/empty/truncated/invalid/stray handled cleanly\n'

# Q33. IR, serial and CEC send/listen commands, quoting, group expansion, TRX dedup, rejections, and -> NHD Received events
# Disable periodic 30s polling so the no-poll assertion below cannot race with a scheduled poll
deploy_flow "" "" "" "" "" 1
wait_nhd 'g.get("online") is True' 12
# Restore Lobby/Lounge groups for Q33 command tests
"$NR" sim send nhd-ctl \
  'device json string:[' \
  '{"aliasName":"OUT2-COLLAB","group":[{"name":"Lobby","sequence":1}]},' \
  '{"aliasName":"OUT1-MAIN","group":[{"name":"Lobby","sequence":2},{"name":"Lounge","sequence":2}]},' \
  '{"aliasName":"IN3OUT3-HUDDLE-LOUNGE","group":[{"name":"Lounge","sequence":1}]}' \
  ']' >/dev/null
wait_nhd 'g.get("groups") == {"Lobby": ["out2", "out1"], "Lounge": ["out3", "out1"]}' 6

sim_snapshot "$WORK_DIR/sl-cmds-b.json"
fire_inject_id test_sl_ir_tx
wait_sent 'infrared "0000 0067 0000 0015" IN1-PRESENT'
fire_inject_id test_sl_ir_rx
wait_sent 'infrared "0000 006D 0022 0002" OUT1-MAIN'
fire_inject_id test_sl_ir_grp
wait_sent 'infrared "0000 0067 0001" OUT2-COLLAB'
wait_sent 'infrared "0000 0067 0001" OUT1-MAIN'
fire_inject_id test_sl_ir_trx_dedup
wait_sent 'infrared "0000 0067 0002" IN3OUT3-HUDDLE-LOUNGE'

fire_inject_id test_sl_ser_def
wait_sent 'serial -b 9600-8n1 -r off -n off -h off "PWR=1" OUT1-MAIN'
fire_inject_id test_sl_ser_ascii
wait_sent 'serial -b 115200-8n1 -r on -n on -h off "vol +80dB" IN1-PRESENT'
fire_inject_id test_sl_ser_hex
wait_sent 'serial -b 19200-7e2 -r off -n off -h on "4c 6f 0D 0A" OUT2-COLLAB'
wait_sent 'serial -b 19200-7e2 -r off -n off -h on "4c 6f 0D 0A" OUT1-MAIN'

fire_inject_id test_sl_cec_num
wait_sent 'cec "FF36" OUT1-MAIN'
fire_inject_id test_sl_cec_grp
wait_sent 'cec "4004" OUT2-COLLAB'
wait_sent 'cec "4004" OUT1-MAIN'
fire_inject_id test_sl_cec_mixed
wait_sent 'cec "0000" IN3OUT3-HUDDLE-LOUNGE'

fire_inject_id test_sl_lst_ir_on
wait_sent 'matrix infrared2 set OUT1-MAIN api'
fire_inject_id test_sl_lst_ir_off
wait_sent 'matrix infrared2 set OUT2-COLLAB null'
wait_sent 'matrix infrared2 set OUT1-MAIN null'
fire_inject_id test_sl_lst_ser_on
wait_sent 'matrix serial2 set IN3OUT3-HUDDLE-LOUNGE api'
fire_inject_id test_sl_lst_ser_off
wait_sent 'matrix serial2 set IN1-PRESENT null'
fire_inject_id test_sl_lst_cec_on
wait_sent 'config set device cec notify on OUT2-COLLAB'
wait_sent 'config set device cec notify on OUT1-MAIN'
fire_inject_id test_sl_lst_cec_off
wait_sent 'config set device cec notify off OUT2-COLLAB'

sleep 0.5
"$NR" sim show nhd-ctl > "$WORK_DIR/sl-cmds-a.json"
python3 - "$WORK_DIR/sl-cmds-b.json" "$WORK_DIR/sl-cmds-a.json" <<'PY'
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
sent = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
dedup = sent.count('infrared "0000 0067 0002" IN3OUT3-HUDDLE-LOUNGE')
ser_dedup = sent.count('matrix serial2 set IN3OUT3-HUDDLE-LOUNGE api')
cec_dedup = sent.count('cec "0000" OUT1-MAIN')
if dedup != 1 or ser_dedup != 1 or cec_dedup != 1:
    print(f"FAIL nhd-ctl Q33: expected dedup counts 1/1/1, got {dedup}/{ser_dedup}/{cec_dedup}; sent={sent}", file=sys.stderr)
    sys.exit(1)
# Ensure matrix infrared2/serial2 set did not trigger a poll burst
if any(s in ("matrix video get", "matrix audio get", "matrix usb get") for s in sent):
    print(f"FAIL nhd-ctl Q33: send/listen triggered matrix poll: {sent}", file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl Q33 IR/serial/CEC send and listen expand groups, dedup TRX, and skip polling\n'

# Rejections: double quotes, invalid serial spec, CEC spaces/TX, bad listen kind/enabled, unknown/empty group, missing alias
sim_snapshot "$WORK_DIR/sl-bad-b.json"
fire_inject_id test_seed_empty_grp
sleep 0.3
for tid in \
  test_sl_bad_ir_quote \
  test_sl_bad_ser_quote \
  test_sl_bad_ser_spec \
  test_sl_bad_ser_cr \
  test_sl_bad_ser_lf \
  test_sl_bad_ser_hex \
  test_sl_bad_ser_hex_gg \
  test_sl_bad_ser_hex_nospace \
  test_sl_bad_cec_quote \
  test_sl_bad_cec_space \
  test_sl_bad_cec_odd \
  test_sl_bad_cec_tx \
  test_sl_bad_lst_kind \
  test_sl_bad_lst_en \
  test_sl_bad_grp \
  test_sl_bad_empty_grp \
  test_sl_bad_alias \
  test_sl_bad_ep; do
  fire_inject_id "$tid"
done
wait_nhd 'all(p in g.get("problems", []) for p in [
  "IR data contains double quote",
  "serial data contains double quote",
  "invalid serial settings 1234-8n1",
  "invalid serial cr",
  "invalid serial lf",
  "invalid serial hex",
  "invalid serial hex data",
  "CEC data contains double quote",
  "invalid CEC data",
  "invalid endpoint in1",
  "invalid listen kind audio",
  "invalid listen enabled",
  "unknown group Nope",
  "empty group Empty",
  "no alias for IN9",
  "invalid endpoint usb1"
])' 8
sleep 0.5
"$NR" sim show nhd-ctl > "$WORK_DIR/sl-bad-a.json"
python3 - "$WORK_DIR/sl-bad-b.json" "$WORK_DIR/sl-bad-a.json" <<'PY'
import json, sys
before = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[1])).get("log", [])]
after = [(e.get("t"), e.get("dir"), e.get("text")) for e in json.load(open(sys.argv[2])).get("log", [])]
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
sent = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
bad = [s for s in sent if s.startswith(("infrared ", "serial ", "cec ", "matrix infrared2", "matrix serial2", "config set device cec notify"))]
if bad:
    print(f"FAIL nhd-ctl Q33: invalid commands were sent: {bad}", file=sys.stderr)
    sys.exit(1)
PY
printf 'PASS nhd-ctl Q33 invalid/quoted send and listen commands report problems and send nothing\n'

# Received notifications -> NHD Received (events, not state; global.nhd untouched)
"$NR" sim send nhd-ctl \
  'notify irinfo OUT1-MAIN "0000 0067 0000 0015"' \
  'notify irinfo IN1-PRESENT "0000 006D 0001"' \
  'notify irinfo IN3OUT3-HUDDLE-LOUNGE "0000 006E 0002"' \
  'notify irinfo UNKNOWN-RX "0000 006F"' \
  'notify cecinfo OUT2-COLLAB "FF36"' \
  'notify cecinfo IN3OUT3-HUDDLE-LOUNGE "4004"' >/dev/null
wait_ctx nhd_received 'len(g) >= 6' 6

# serialinfo single-line hex
"$NR" sim send nhd-ctl 'notify serialinfo OUT1-MAIN hex 11:' '4c 6f 0D 0A' >/dev/null
wait_ctx nhd_received 'len(g) >= 7' 6

# serialinfo multi-line hex (exact infolen: 14 + 1 + 14 = 29)
"$NR" sim send nhd-ctl 'notify serialinfo OUT2-COLLAB hex 29:' '4c 6f 72 65 6d' '69 70 73 75 6d' >/dev/null
wait_ctx nhd_received 'len(g) >= 8' 6

# serialinfo multi-line ascii (API 12.2 example: 63 + 1 + 58 = 122)
"$NR" sim send nhd-ctl \
  'notify serialinfo OUT1-MAIN ascii 122:' \
  'Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do' \
  'eiusmod tempor incididunt ut labore et dolore magna aliqua' >/dev/null
wait_ctx nhd_received 'len(g) >= 9' 6

# serialinfo containing lines that look like NHD replies (exact infolen: 15 + 1 + 7 + 1 + 8 = 32; must NOT hit unparsed)
"$NR" sim send nhd-ctl 'notify serialinfo IN1-PRESENT ascii 32:' 'unknown command' '{brace}' 'Row 1: x' >/dev/null
wait_ctx nhd_received 'len(g) >= 10' 6

# serialinfo zero-length flushed immediately, then serialinfo interrupted immediately by notify cecinfo
"$NR" sim send nhd-ctl 'notify serialinfo OUT1-MAIN ascii 0:' >/dev/null
wait_ctx nhd_received 'len(g) >= 11' 6
"$NR" sim send nhd-ctl 'notify serialinfo OUT2-COLLAB ascii 12:' 'PWR=ON' 'notify cecinfo OUT1-MAIN "0F84"' >/dev/null
wait_ctx nhd_received 'len(g) >= 13' 6

# serialinfo preserving leading '>' and surrounding whitespace (exact infolen = 9)
"$NR" sim send nhd-ctl 'notify serialinfo OUT1-MAIN ascii 9:' '>  READY ' >/dev/null
wait_ctx nhd_received 'len(g) >= 14' 6

# serialinfo completed by infolen followed immediately (0ms, same TCP chunk) by a multi-line poll reply
"$NR" sim send nhd-ctl 'notify serialinfo OUT1-MAIN ascii 7:' 'VOL=042' 'matrix video information:' 'IN1-PRESENT OUT1-MAIN' '' >/dev/null
wait_ctx nhd_received 'len(g) >= 15' 6
wait_nhd 'g.get("routes", {}).get("video", {}).get("out1") == "in1"' 6

python3 - "http://127.0.0.1:${NR_PORT}/context/global/nhd_received?store=default" "http://127.0.0.1:${NR_PORT}/context/global/nhd?store=default" "http://127.0.0.1:${NR_PORT}/context/global/nhd_unparsed?store=default" <<'PY'
import json, sys, urllib.request
def get_ctx(url):
    body = urllib.request.urlopen(url, timeout=3).read().decode("utf-8").strip()
    d = json.loads(body) if body else {}
    return None if d.get("format") == "undefined" else json.loads(d["msg"])

recv = get_ctx(sys.argv[1])
nhd = get_ctx(sys.argv[2])
unparsed = get_ctx(sys.argv[3]) or []

expected = [
    {"t": "nhd.received.ir.out1", "p": {"endpoint": "out1", "kind": "ir", "format": "raw", "data": "0000 0067 0000 0015"}},
    {"t": "nhd.received.ir.in1", "p": {"endpoint": "in1", "kind": "ir", "format": "raw", "data": "0000 006D 0001"}},
    {"t": "nhd.received.ir.out3", "p": {"endpoint": "out3", "kind": "ir", "format": "raw", "data": "0000 006E 0002"}},
    {"t": "nhd.received.ir.UNKNOWN-RX", "p": {"endpoint": "UNKNOWN-RX", "kind": "ir", "format": "raw", "data": "0000 006F"}},
    {"t": "nhd.received.cec.out2", "p": {"endpoint": "out2", "kind": "cec", "format": "hex", "data": "FF36"}},
    {"t": "nhd.received.cec.out3", "p": {"endpoint": "out3", "kind": "cec", "format": "hex", "data": "4004"}},
    {"t": "nhd.received.serial.out1", "p": {"endpoint": "out1", "kind": "serial", "format": "hex", "data": "4c 6f 0D 0A"}},
    {"t": "nhd.received.serial.out2", "p": {"endpoint": "out2", "kind": "serial", "format": "hex", "data": "4c 6f 72 65 6d\n69 70 73 75 6d"}},
    {"t": "nhd.received.serial.out1", "p": {"endpoint": "out1", "kind": "serial", "format": "ascii", "data": "Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do\neiusmod tempor incididunt ut labore et dolore magna aliqua"}},
    {"t": "nhd.received.serial.in1", "p": {"endpoint": "in1", "kind": "serial", "format": "ascii", "data": "unknown command\n{brace}\nRow 1: x"}},
    {"t": "nhd.received.serial.out1", "p": {"endpoint": "out1", "kind": "serial", "format": "ascii", "data": ""}},
    {"t": "nhd.received.serial.out2", "p": {"endpoint": "out2", "kind": "serial", "format": "ascii", "data": "PWR=ON"}},
    {"t": "nhd.received.cec.out1", "p": {"endpoint": "out1", "kind": "cec", "format": "hex", "data": "0F84"}},
    {"t": "nhd.received.serial.out1", "p": {"endpoint": "out1", "kind": "serial", "format": "ascii", "data": ">  READY "}},
    {"t": "nhd.received.serial.out1", "p": {"endpoint": "out1", "kind": "serial", "format": "ascii", "data": "VOL=042"}},
]
if recv != expected:
    print("FAIL nhd-ctl Q33: received mismatch", file=sys.stderr)
    print("got:     ", json.dumps(recv, indent=2), file=sys.stderr)
    print("expected:", json.dumps(expected, indent=2), file=sys.stderr)
    sys.exit(1)
if any(k in nhd for k in ("received", "serialOpen", "irinfo", "serialinfo", "cecinfo")):
    print(f"FAIL nhd-ctl Q33: received events leaked into global.nhd: {sorted(nhd.keys())}", file=sys.stderr)
    sys.exit(1)
bad_unp = [l for l in unparsed if not l.startswith("unknown command")]
if bad_unp != ["Row 1: OUT1-MAIN", "zzz control line", "{stray-brace}"]:
    print(f"FAIL nhd-ctl Q33: unexpected unparsed lines after Q33: {bad_unp}", file=sys.stderr)
    sys.exit(1)
PY
# Verify deploy resets global.nhd_parser.serialOpen to false
fire_inject_id test_sl_set_serial_open
wait_parser 'g.get("serialOpen") is True' 6
deploy_flow
wait_parser 'g.get("serialOpen") is False' 6
printf 'PASS nhd-ctl Q33 notify irinfo/serialinfo(hex+ascii multiline+0len+interrupted)/cecinfo emit -> NHD Received events\n'

# Q34 (2.5.0): Reboot controller, endpoints, zones (group:<name>), combined TRX, and rejection cases
# Ensure baseline aliases, groups, and devicelist are active and online
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("online") is True and g.get("rebooting") == {} and g.get("endpoints",{}).get("inputs",{}).get("1") == "IN1-PRESENT" and g.get("groups",{}).get("Lobby") == ["out2","out1"]' 12

# 1. Single encoder reboot: ack sets rebooting.in1, immediate stale devicelist keeps it, offline sets seenOffline, online clears it
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-in1-before.json"
fire_inject_id test_rb_in1
wait_sim_cmds_since "$WORK_DIR/rb-in1-before.json" 8 '["config set device reboot IN1-PRESENT"]'
wait_nhd 'g.get("rebooting") == {"in1": True}' 8
wait_parser 'g.get("rebootMeta", {}).get("in1", {}).get("seenOffline") is False' 6
wait_log "[e['p'] for e in g if e['t'] == 'nhd.rebooting'][-1] == {'in1': True}" 8
# Immediate stale devicelist still listing IN1-PRESENT must NOT clear rebooting.in1
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
sleep 0.5
wait_nhd 'g.get("rebooting") == {"in1": True}' 6
wait_parser 'g.get("rebootMeta", {}).get("in1", {}).get("seenOffline") is False' 6
# Absent from devicelist marks seenOffline=true while keeping rebooting.in1
"$NR" sim set nhd-ctl devicelist '"IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("endpointsOnline") == ["in2","out1","out2","in3","out3"] and g.get("rebooting") == {"in1": True}' 8
wait_parser 'g.get("rebootMeta", {}).get("in1", {}).get("seenOffline") is True' 6
# Back in devicelist after seenOffline clears rebooting.in1 and rebootMeta.in1
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
wait_parser 'g.get("rebootMeta", {}) == {}' 6
wait_log "[e['p'] for e in g if e['t'] == 'nhd.rebooting'][-1] == {}" 8
# Fallback: if devicelist lists endpoint >= REBOOT_CLEAR_MS (90000 ms) after ack without ever seeing it absent, clear it
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-in1-fb-before.json"
fire_inject_id test_rb_in1
wait_sim_cmds_since "$WORK_DIR/rb-in1-fb-before.json" 8 '["config set device reboot IN1-PRESENT"]'
wait_nhd 'g.get("rebooting") == {"in1": True}' 8
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
sleep 0.5
wait_nhd 'g.get("rebooting") == {"in1": True}' 6
fire_inject_id test_rb_backdate_in1
sleep 0.3
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
wait_parser 'g.get("rebootMeta", {}) == {}' 6
printf 'PASS nhd-ctl Q34 single encoder reboot resists stale devicelist, clears after offline->online and REBOOT_CLEAR_MS fallback\n'

# 2. Zone + encoder reboot: expands group:Lobby in sequence order, sets all three without clobbering, clears incrementally after seenOffline
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-zone-before.json"
fire_inject_id test_rb_zone_mix
wait_sim_cmds_since "$WORK_DIR/rb-zone-before.json" 8 '["config set device reboot OUT2-COLLAB OUT1-MAIN IN1-PRESENT"]'
wait_nhd 'g.get("rebooting") == {"out2": True, "out1": True, "in1": True}' 8
# All three go offline
"$NR" sim set nhd-ctl devicelist '"IN2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {"out2": True, "out1": True, "in1": True}' 8
wait_parser 'all(g.get("rebootMeta", {}).get(k, {}).get("seenOffline") is True for k in ["out2","out1","in1"])' 6
# OUT2 returns first; OUT1 and IN1 stay rebooting
"$NR" sim set nhd-ctl devicelist '"IN2-COLLAB OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN2-COLLAB OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {"out1": True, "in1": True}' 8
# OUT1 and IN1 return
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
wait_parser 'g.get("rebootMeta", {}) == {}' 6
printf 'PASS nhd-ctl Q34 zone + endpoint reboot expands in sequence order and clears per endpoint\n'

# 3. Combined TRX deduplication: ["in3", "out3"] sends one alias, sets both in3 and out3, clears both together
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-trx-before.json"
fire_inject_id test_rb_trx
wait_sim_cmds_since "$WORK_DIR/rb-trx-before.json" 8 '["config set device reboot IN3OUT3-HUDDLE-LOUNGE"]'
wait_nhd 'g.get("rebooting") == {"in3": True, "out3": True}' 8
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB' >/dev/null
wait_nhd 'g.get("rebooting") == {"in3": True, "out3": True}' 8
wait_parser 'g.get("rebootMeta", {}).get("in3", {}).get("seenOffline") is True and g.get("rebootMeta", {}).get("out3", {}).get("seenOffline") is True' 6
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
printf 'PASS nhd-ctl Q34 combined TRX reboot deduplicates command and tracks both halves\n'

# 4. Controller reboot: ack sets rebooting.controller, keeps it while offline (onlineSince null), clears on Back online
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-ctl-before.json"
fire_inject_id test_rb_ctl
wait_sim_cmds_since "$WORK_DIR/rb-ctl-before.json" 8 '["config set reboot"]'
wait_nhd 'g.get("rebooting") == {"controller": True}' 8
"$NR" sim stop nhd-ctl >/dev/null
wait_nhd 'g.get("online") is False and g.get("onlineSince") is None and g.get("rebooting") == {"controller": True}' 10
"$NR" sim start nhd-ctl nhd-ctl 127.0.0.11 >/dev/null
seed_nhd_state
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
wait_nhd 'g.get("online") is True and isinstance(g.get("onlineSince"), int) and g.get("rebooting") == {} and g.get("groups",{}).get("Lobby") == ["out2","out1"]' 35
printf 'PASS nhd-ctl Q34 controller reboot persists across offline drop and clears on Back online\n'

# 5. Reboot reply with NO blank line followed immediately (same chunk) by a matrix poll reply + stray unknown token
#    Also verifies a stale devicelist right after ack does NOT clear rebooting.in1
"$NR" sim send nhd-ctl 'the following device will reboot now:' 'IN1-PRESENT' 'matrix video information:' 'IN2-COLLAB OUT1-MAIN' '' >/dev/null
wait_nhd 'g.get("rebooting") == {"in1": True} and g.get("routes", {}).get("video", {}).get("out1") == "in2"' 8
wait_parser 'g.get("rebootOpen") is False' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
sleep 0.5
wait_nhd 'g.get("rebooting") == {"in1": True}' 6
"$NR" sim send nhd-ctl 'devicelist is IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_parser 'g.get("rebootMeta", {}).get("in1", {}).get("seenOffline") is True' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
"$NR" sim send nhd-ctl 'the following device will reboot now:' 'OUT2-COLLAB' 'notanalias' >/dev/null
wait_nhd 'g.get("rebooting") == {"out2": True}' 8
wait_parser 'g.get("rebootOpen") is False' 6
wait_ctx nhd_unparsed '"notanalias" in g' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_parser 'g.get("rebootMeta", {}).get("out2", {}).get("seenOffline") is True' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
printf 'PASS nhd-ctl Q34 reboot list closes cleanly on poll header and unknown token and ignores stale devicelist\n'

# 6. Controller reboot + endpoint reboot coexistence (deterministic: stale devicelist keeps both; seenOffline->online clears out1 while keeping controller; Back online keeps out1)
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
"$NR" sim send nhd-ctl 'system will reboot now' 'the following device will reboot now:' 'OUT1-MAIN' '' >/dev/null
wait_nhd 'g.get("rebooting") == {"controller": True, "out1": True}' 8
# Stale devicelist still listing OUT1-MAIN keeps BOTH controller and out1
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
sleep 0.5
wait_nhd 'g.get("rebooting") == {"controller": True, "out1": True}' 6
# Absent then present clears out1 while preserving controller
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_parser 'g.get("rebootMeta", {}).get("out1", {}).get("seenOffline") is True' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {"controller": True}' 8
# Re-ack out1, keep it in sim devicelist (unseen offline), drop socket, verify rebootOpen resets on socket lost and Back online clears only controller
"$NR" sim send nhd-ctl 'the following device will reboot now:' 'OUT1-MAIN' '' >/dev/null
wait_nhd 'g.get("rebooting") == {"controller": True, "out1": True}' 8
fire_inject_id test_rb_set_reboot_open
wait_parser 'g.get("rebootOpen") is True' 6
"$NR" sim stop nhd-ctl >/dev/null
wait_nhd 'g.get("online") is False and g.get("rebooting") == {"controller": True, "out1": True}' 10
wait_parser 'g.get("rebootOpen") is False' 6
"$NR" sim start nhd-ctl nhd-ctl 127.0.0.11 >/dev/null
seed_nhd_state
"$NR" sim set nhd-ctl devicelist '"IN1-PRESENT IN2-COLLAB OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE"' >/dev/null
wait_nhd 'g.get("online") is True and g.get("rebooting") == {"out1": True}' 35
# Wait for reconnect discovery (ending at config get devicejsonstring) so it cannot overwrite Empty group or rejection problems in test 7
wait_nhd 'any("unrecognised alias IN4OUTx" in p for p in g.get("problems", [])) and g.get("groups",{}).get("Lobby") == ["out2","out1"]' 12
for _ in $(seq 1 20); do
  if "$NR" sim show nhd-ctl | grep -q 'config get devicejsonstring'; then
    sleep 1
    break
  fi
  sleep 0.5
done
# Mark out1 offline then back online -> clears out1 to {}
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_parser 'g.get("rebootMeta", {}).get("out1", {}).get("seenOffline") is True' 6
"$NR" sim send nhd-ctl 'devicelist is IN1-PRESENT IN2-COLLAB OUT1-MAIN OUT2-COLLAB IN3OUT3-HUDDLE-LOUNGE' >/dev/null
wait_nhd 'g.get("rebooting") == {}' 8
printf 'PASS nhd-ctl Q34 controller and endpoint reboot states clear independently and socket loss resets rebootOpen\n'

# 7. Reject invalid reboot targets (report problem, send nothing)
fire_inject_id test_seed_empty_grp
wait_nhd '"Empty" in g.get("groups", {})' 6
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-bad-before.json"
for bad_inj in \
  test_rb_bad_missing \
  test_rb_bad_empty \
  test_rb_bad_mix_ctl \
  test_rb_bad_grp \
  test_rb_bad_grp_case \
  test_rb_bad_empty_grp \
  test_rb_bad_alias \
  test_rb_bad_partial \
  test_rb_bad_usb \
  test_rb_bad_str; do
  fire_inject_id "$bad_inj"
done
wait_nhd 'all(p in g.get("problems", []) for p in ["missing reboot endpoint", "cannot mix controller with endpoints", "unknown group Nope", "invalid endpoint GROUP:Lobby", "empty group Empty", "no alias for IN9", "invalid endpoint usb1", "invalid endpoint bogus"])' 8
sleep 1
"$NR" sim show nhd-ctl > "$WORK_DIR/rb-bad-after.json"
python3 - "$WORK_DIR/rb-bad-before.json" "$WORK_DIR/rb-bad-after.json" <<'PY'
import json, sys
before = [(e["t"], e["dir"], e["text"]) for e in json.load(open(sys.argv[1]))["log"]]
after = [(e["t"], e["dir"], e["text"]) for e in json.load(open(sys.argv[2]))["log"]]
overlap = 0
for k in range(min(len(before), len(after)), 0, -1):
    if before[-k:] == after[:k]:
        overlap = k
        break
sent = [e[2].strip() for e in after[overlap:] if e[1] == "in"]
bad = [s for s in sent if s.startswith(("config set reboot", "config set device reboot"))]
if bad:
    print(f"FAIL nhd-ctl Q34: invalid reboot commands were sent: {bad}", file=sys.stderr)
    sys.exit(1)
PY
# 8. Verify deploy resets global.nhd_parser.rebootOpen to false
fire_inject_id test_rb_set_reboot_open
wait_parser 'g.get("rebootOpen") is True' 6
deploy_flow
wait_parser 'g.get("rebootOpen") is False' 6
printf 'PASS nhd-ctl Q34 invalid reboot targets report problems, send nothing, and deploy resets rebootOpen\n'

# V9d. Q13 in-place upgrade: deploying over a pre-Q13 global.nhd removes the five legacy parser keys
# while leaving published keys intact, and a second deploy is idempotent.
cat > "$WORK_DIR/seed-legacy.json" <<'JSON'
[
  {"id": "seed_tab", "type": "tab", "label": "Seed legacy global.nhd"},
  {"id": "seed_inj", "type": "inject", "z": "seed_tab", "name": "Seed", "props": [], "repeat": "", "crontab": "", "once": true, "onceDelay": "0.05", "topic": "", "x": 120, "y": 80, "wires": [["seed_set"]]},
  {"id": "seed_set", "type": "change", "z": "seed_tab", "name": "Write legacy global.nhd", "rules": [{"t": "set", "p": "nhd", "pt": "global", "to": "{\"_vwSection\":\"vw\",\"_vwCurWall\":\"OldWall\",\"_vwCurLscreen\":\"OldLs\",\"_matrixSection\":\"audio\",\"discovered\":{\"OLD\":\"IN9\"},\"sinkPower\":{\"out9\":\"on\"}}", "tot": "json"}], "action": "", "property": "", "from": "", "to": "", "reg": false, "x": 340, "y": 80, "wires": [[]]}
]
JSON
"$NR" deploy "$WORK_DIR/seed-legacy.json" >/dev/null
wait_nhd 'all(k in g for k in ["_vwSection","_vwCurWall","_vwCurLscreen","_matrixSection","discovered"]) and g.get("sinkPower",{}).get("out9") == "on"' 8
deploy_flow
wait_nhd 'not any(k in g for k in ["_vwSection","_vwCurWall","_vwCurLscreen","_matrixSection","discovered"]) and g.get("sinkPower",{}).get("out9") == "on"' 8
wait_nhd 'g.get("online") is True and g.get("endpoints",{}).get("inputs",{}).get("1") == "IN1-PRESENT" and g.get("sinkPower",{}).get("out9") == "on" and not any(k in g for k in ["_vwSection","_vwCurWall","_vwCurLscreen","_matrixSection","discovered"])' 12
# Second deploy (already migrated) stays clean and preserves published state
deploy_flow
wait_nhd 'g.get("online") is True and g.get("sinkPower",{}).get("out9") == "on" and not any(k in g for k in ["_vwSection","_vwCurWall","_vwCurLscreen","_matrixSection","discovered"])' 12
printf 'PASS nhd-ctl Q13 in-place upgrade deletes legacy keys and keeps published keys\n'
printf 'DRIVER TEST PASS: nhd-ctl\n'
