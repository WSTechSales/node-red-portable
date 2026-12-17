#!/usr/bin/env python3
"""Verify E4 Boston flow preserves every v14 command, panel interface, and poll."""

import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys


ROOT = Path(__file__).resolve().parent
DEFAULT_SOURCE = ROOT / "source" / "E4 Boston v14.json"
DEFAULT_REBUILD = ROOT / "flows" / "e4-boston.json"

INTERNAL_TRIGGER_TOKENS = {"release", "stop"}
ENV_CALL_RE = re.compile(r'^\$env\("([A-Za-z0-9_]+)"\)$')
ENV_INLINE_RE = re.compile(r'\$env\("([A-Za-z0-9_]+)"\)')
STR_LIT_RE = re.compile(r'^"(?:[^"\\]|\\.)*"$')
# E4 Boston alias table the NHD tab would discover (see sites/e4-boston/notes.md); numbers -> aliases.
E4_ENDPOINTS = {
    "inputs": {"1": "IN1-PRESENT", "2": "IN2-COLLAB"},
    "outputs": {"1": "OUT1-MAIN", "2": "OUT2-COLLAB"},
    "usb": {"1": "USB1-Camera"},
}
# The one allowed difference from v14: the camera USB endpoint is renamed to the USB<n> convention.
ALLOWED_RENAMES = {"CameraUSB": "USB1-Camera"}
ENDPOINTS_RE = re.compile(r'^\$lookup\(\$globalContext\("nhd\.endpoints\.(\w+)"\), \$string\((\w+)\)\)$')
JOIN_ALL_RE = re.compile(r'^\$join\(\$each\(\$globalContext\("nhd\.endpoints\.(\w+)"\), function\(\$v\) \{\$v\}\), " "\)$')
GUARD_RE = re.compile(r'^\$exists\((\w+)\) and \1 != "" \? (.+) : ""$')
MISSING_RE = re.compile(r'\$not\(\$exists\((\w+)\)\) \? "(\w+)" & (\w+)')
IDENT_RE = re.compile(r'^[A-Za-z_]\w*$')
NUM_FIELDS = ("input", "output", "usb")
ROOM_ALIAS_LITERALS = (
    "IN1-PRESENT",
    "in1-present",
    "IN2-COLLAB",
    "in2-collab",
    "OUT1-MAIN",
    "out1-main",
    "OUT2-COLLAB",
    "out2-collab",
    "CameraUSB",
    "camerausb",
)


def apply_renames(text):
    for old, new in ALLOWED_RENAMES.items():
        text = text.replace(old, new)
    return text


def split_concat(expr):
    parts, cur, quoted, esc = [], "", False, False
    for ch in expr:
        if quoted:
            cur += ch
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                quoted = False
        elif ch == '"':
            quoted = True
            cur += ch
        elif ch == "&":
            parts.append(cur.strip())
            cur = ""
        else:
            cur += ch
    parts.append(cur.strip())
    return parts


def eval_nhd_expr(expr, msg, env=None):
    """Evaluate the small JSONata subset the NHD command builders use; None means 'not resolvable'."""
    text = expr.strip()
    m = ENDPOINTS_RE.match(text)
    if m:
        value = msg.get(m.group(2))
        return E4_ENDPOINTS[m.group(1)].get(str(value)) if value is not None else None
    m = JOIN_ALL_RE.match(text)
    if m:
        table = E4_ENDPOINTS[m.group(1)]
        return " ".join(table[k] for k in sorted(table, key=int))
    m = GUARD_RE.match(text)
    if m:
        if msg.get(m.group(1)) in (None, ""):
            return ""
        return eval_nhd_expr(m.group(2), msg, env)
    out = []
    for part in split_concat(text):
        if part.startswith('"') and part.endswith('"'):
            out.append(json.loads(part))
        elif ENV_CALL_RE.fullmatch(part):
            name = ENV_CALL_RE.fullmatch(part).group(1)
            if not env or name not in env:
                return None
            out.append(env[name])
        elif IDENT_RE.match(part):
            if msg.get(part) is None:
                return None
            out.append(str(msg[part]))
        else:
            return None
    return "".join(out)


def apply_nhd_rules(node, msg, env=None):
    msg = dict(msg)
    for rule in node.get("rules", []):
        if rule.get("t") != "set" or rule.get("pt") != "msg":
            continue
        prop, tot, to = rule.get("p"), rule.get("tot"), rule.get("to", "")
        if prop == "missing":
            msg["missing"] = [
                f"{label}{msg.get(field)}" for alias, label, field in MISSING_RE.findall(to) if msg.get(alias) is None
            ]
            continue
        if tot == "str":
            msg[prop] = to
        elif tot == "num":
            msg[prop] = int(to)
        elif tot == "json":
            msg[prop] = json.loads(to)
        elif tot == "jsonata":
            msg[prop] = eval_nhd_expr(to, msg, env)
    return msg


def resolve_nhd_commands(flow, start_ids, start_msg=None):
    """Walk the flow (BFS) and return the commands that reach `NHD Telnet`, in order."""
    by_id = {n["id"]: n for n in flow if "id" in n}
    envs = tab_env_map(flow)
    queue = [(sid, dict(start_msg or {})) for sid in start_ids]
    seen = set()
    commands = []
    while queue:
        nid, msg = queue.pop(0)
        node = by_id.get(nid)
        if node is None or (nid, json.dumps(msg, sort_keys=True, default=str)) in seen:
            continue
        seen.add((nid, json.dumps(msg, sort_keys=True, default=str)))
        ntype = node.get("type")
        if ntype == "link out":
            for target in node.get("links", []):
                tnode = by_id.get(target)
                if not tnode:
                    continue
                if tnode.get("name") == "NHD Telnet":
                    payload = msg.get("payload")
                    if isinstance(payload, str) and payload.strip():
                        commands.append(payload)
                else:
                    for port in tnode.get("wires", []):
                        queue.extend((dst, dict(msg)) for dst in port)
            continue
        if ntype == "change":
            msg = apply_nhd_rules(node, msg, envs.get(node.get("z"), {}))
        ports = node.get("wires", [])
        if ntype == "switch" and node.get("name") == "Endpoints known?":
            ports = ports[1:2] if msg.get("missing") else ports[0:1]
        for port in ports:
            queue.extend((dst, dict(msg)) for dst in port)
    return commands


def nhd_mode_sequences(flow):
    """Ordered NHD commands each room mode (`... (NHD)` link in on AV Room Control) sends."""
    tabs = {n["id"]: n.get("label", "") for n in flow if n.get("type") == "tab"}
    seqs = {}
    for node in flow:
        if node.get("type") == "link in" and tabs.get(node.get("z")) == "AV Room Control" and node.get("name", "").endswith("(NHD)"):
            seqs[node["name"]] = [apply_renames(c) for c in resolve_nhd_commands(flow, [node["id"]])]
    return seqs


def nhd_dynamic_commands(flow):
    """Every NHD command the room modes and NHD test injects can send, resolved against E4_ENDPOINTS."""
    tabs = {n["id"]: n.get("label", "") for n in flow if n.get("type") == "tab"}
    starts = []
    for node in flow:
        label = tabs.get(node.get("z"), "")
        if node.get("type") == "link in" and label == "AV Room Control" and node.get("name", "").endswith("(NHD)"):
            starts.append((node["id"], {}))
        if node.get("type") == "inject" and label == "NHD-CTL-PROv2 Control":
            msg = {}
            for prop in node.get("props", []):
                if prop.get("p") not in (None, "payload", "topic") and "v" in prop:
                    msg[prop["p"]] = int(prop["v"]) if prop.get("vt") == "num" else prop["v"]
            if msg or "Poll" in node.get("name", ""):
                starts.append((node["id"], msg))
    found = []
    for sid, msg in starts:
        for cmd in resolve_nhd_commands(flow, [sid], msg):
            if cmd not in found:
                found.append(cmd)
    return found


def load_flow(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def tab_env_map(flow):
    envs = {}
    for node in flow:
        if node.get("type") != "tab":
            continue
        envs[node["id"]] = {
            e["name"]: str(e.get("value", ""))
            for e in (node.get("env") or [])
            if isinstance(e, dict) and "name" in e
        }
    return envs


def resolve_jsonata_payload(expr, env_map):
    text = expr.strip()
    if text.startswith("$string({") and text.endswith("})"):
        inner = text[len("$string("):-1]
        if any(m.group(1) not in env_map for m in ENV_INLINE_RE.finditer(inner)):
            return None
        substituted = ENV_INLINE_RE.sub(lambda m: json.dumps(env_map[m.group(1)]), inner)
        if "$" in substituted:
            return None
        obj = json.loads(substituted)
        return json.dumps(obj, separators=(",", ":"))

    parts = [p.strip() for p in text.split("&")]
    out = []
    for part in parts:
        if STR_LIT_RE.fullmatch(part):
            out.append(json.loads(part))
        else:
            m = ENV_CALL_RE.fullmatch(part)
            if not m or m.group(1) not in env_map:
                return None
            out.append(env_map[m.group(1)])
    return "".join(out)


def rule_payload_value(rule, env_map):
    if rule.get("t") != "set" or rule.get("p") != "payload" or rule.get("pt") != "msg":
        return None
    tot = rule.get("tot")
    if tot == "str":
        return rule.get("to", "")
    if tot == "jsonata":
        return resolve_jsonata_payload(rule.get("to", ""), env_map)
    return None


def extract_str_payloads(flow):
    envs = tab_env_map(flow)
    literals = set()
    kodi_rpc = set()
    for node in flow:
        if node.get("type") != "change":
            continue
        env_map = envs.get(node.get("z"), {})
        for rule in node.get("rules", []):
            val = rule_payload_value(rule, env_map)
            if val is None:
                continue
            literals.add(val)
            stripped = val.strip()
            if stripped.startswith("{"):
                obj = json.loads(stripped)
                if "method" in obj:
                    kodi_rpc.add(
                        (
                            obj["method"],
                            json.dumps(obj.get("params"), sort_keys=True),
                        )
                    )
    return literals, kodi_rpc


def extract_ui_nodes(flow):
    commands = set()
    feedbacks = set()
    for node in flow:
        ntype = node.get("type")
        if ntype == "ui command":
            commands.add(
                (
                    node.get("tpId"),
                    node.get("path"),
                    node.get("buttonType"),
                    node.get("eventType"),
                    node.get("outputs"),
                )
            )
        elif ntype == "ui feedback":
            feedbacks.add((node.get("tpId"), node.get("path")))
    return commands, feedbacks


def walk_downstream_str_payloads(flow, start_ids):
    envs = tab_env_map(flow)
    by_id = {n["id"]: n for n in flow if "id" in n}
    seen = set()
    stack = list(start_ids)
    cmds = []
    while stack:
        nid = stack.pop(0)
        if nid in seen or nid not in by_id:
            continue
        seen.add(nid)
        node = by_id[nid]
        if node.get("type") == "link out":
            continue
        if node.get("type") == "change":
            env_map = envs.get(node.get("z"), {})
            for rule in node.get("rules", []):
                val = rule_payload_value(rule, env_map)
                if val is not None:
                    cmds.append(val)
        for port in node.get("wires", []):
            for dst in port:
                stack.append(dst)
    return cmds


def extract_polls(flow):
    tabs = {n["id"]: n.get("label", n["id"]) for n in flow if n.get("type") == "tab"}
    polls = {}
    for node in flow:
        if node.get("type") == "inject" and "Poll" in node.get("name", ""):
            tab = tabs.get(node.get("z"), "global")
            starts = [dst for port in node.get("wires", []) for dst in port]
            if tab.startswith("NHD"):
                # NHD builders look aliases up at runtime: resolve them against E4_ENDPOINTS.
                cmds = tuple(apply_renames(c) for c in resolve_nhd_commands(flow, starts))
            else:
                cmds = tuple(walk_downstream_str_payloads(flow, starts))
            polls[(tab, node.get("name"))] = (
                str(node.get("repeat", "")),
                bool(node.get("once", False)),
                str(node.get("onceDelay", "")),
                cmds,
            )
    return polls


def counts_by_tab(flow):
    tabs = {n["id"]: n.get("label", n["id"]) for n in flow if n.get("type") == "tab"}
    counts = {label: 0 for label in tabs.values()}
    counts["subflow / global"] = 0
    for node in flow:
        if node.get("type") == "tab":
            continue
        label = tabs.get(node.get("z"), "subflow / global")
        counts[label] += 1
    return counts, Counter(n.get("type") for n in flow)


DEBUG_RAW_DEVICE_TABS = {"NHD-CTL-PROv2 Control": "NHD", "APO-VX20-UCv2 Control": "APO", "Kodi Control": "KODI"}
DEBUG_RAW_EXPR = '$env("DEBUG_RAW") = true or $env("DEBUG_RAW") = "true"'


def raw_reply_gates(flow):
    """Each device tab has DEBUG_RAW (bool, false) and an active `<PREFIX> raw replies` debug fed only by a DEBUG_RAW switch."""
    errors, gated = [], set()
    tabs = {n["id"]: n for n in flow if n.get("type") == "tab"}
    for tab in tabs.values():
        prefix = DEBUG_RAW_DEVICE_TABS.get(tab.get("label"))
        if not prefix:
            continue
        env = {e.get("name"): e for e in tab.get("env", [])}
        if env.get("DEBUG_RAW") != {"name": "DEBUG_RAW", "value": "false", "type": "bool"}:
            errors.append(f"{tab['label']} must have env DEBUG_RAW = false (bool), found {env.get('DEBUG_RAW')}")
        dbg = next((n for n in flow if n.get("z") == tab["id"] and n.get("type") == "debug"
                    and n.get("name") == f"{prefix} raw replies"), None)
        if not dbg:
            errors.append(f"{tab['label']} is missing debug '{prefix} raw replies'")
            continue
        feeders = [n for n in flow if any(dbg["id"] in port for port in n.get("wires") or [])]
        if not (len(feeders) == 1 and feeders[0].get("type") == "switch"
                and feeders[0].get("name") == "DEBUG_RAW enabled?"
                and feeders[0].get("propertyType") == "jsonata"
                and feeders[0].get("property") == DEBUG_RAW_EXPR
                and feeders[0].get("rules") == [{"t": "true"}]):
            errors.append(f"'{prefix} raw replies' must be fed only by a 'DEBUG_RAW enabled?' switch")
            continue
        if dbg.get("active") is not True:
            errors.append(f"'{prefix} raw replies' must be active (gated by DEBUG_RAW)")
        gated.add(dbg["id"])
    return gated, errors


def check_refactor_invariants(flow):
    errors = []
    tabs = {n["id"]: n.get("label", n["id"]) for n in flow if n.get("type") == "tab"}
    subflows = {n["id"]: n for n in flow if n.get("type") == "subflow"}
    sf_names = {sf.get("name") for sf in subflows.values()}
    for required in ("hold-press", "expect-confirm", "watchdog"):
        if required not in sf_names:
            errors.append(f"Missing embedded component subflow: {required}")

    gated_raw, raw_errors = raw_reply_gates(flow)
    errors += raw_errors

    room_tab_id = next((tid for tid, lbl in tabs.items() if lbl == "AV Room Control"), None)
    kodi_tab_id = next((tid for tid, lbl in tabs.items() if lbl == "Kodi Control"), None)

    for node in flow:
        nid = node.get("id", "?")
        name = node.get("name", "")
        ntype = node.get("type", "")
        z = node.get("z")
        if ntype == "debug" and node.get("active") is not False:
            if name != "NHD problems" and nid not in gated_raw:
                errors.append(f"Active debug node remains: {name} ({nid})")
        if ntype == "function" and z not in subflows:
            errors.append(f"Bare function node outside subflow: {name} ({nid})")
        serialized = json.dumps(node)
        if '"pt": "flow"' in serialized or "flowContext" in serialized:
            errors.append(f"Flow context reference remains in {name} ({nid})")
        if z == room_tab_id and ntype in {"switch", "change"}:
            if ntype == "switch":
                check_text = json.dumps({"property": node.get("property"), "rules": node.get("rules")})
            else:
                non_topic_rules = [r for r in node.get("rules", []) if r.get("p") != "topic"]
                check_text = json.dumps(non_topic_rules)
            for lit in ROOM_ALIAS_LITERALS:
                if lit in check_text:
                    errors.append(f"Literal endpoint alias {lit!r} in room node {name} ({nid})")
        if z == kodi_tab_id and ntype == "change":
            rules_text = json.dumps(node.get("rules", []))
            for lit in ("/var/home/", "500.mp4", "Control.mp4"):
                if lit in rules_text:
                    errors.append(f"Literal media path {lit!r} in Kodi node {name} ({nid})")
    return errors


def check_numbered_endpoints(flow):
    """Room and device tabs refer to NHD endpoints by number; aliases come from discovery only."""
    errors = []
    tabs = {n["id"]: n for n in flow if n.get("type") == "tab"}
    nhd_tab = next((t for t in tabs.values() if t.get("label", "").startswith("NHD")), {})
    env_names = {e.get("name") for e in nhd_tab.get("env", [])}
    for required in ("NHD_IP", "NHD_INPUTS", "NHD_OUTPUTS"):
        if required not in env_names:
            errors.append(f"NHD tab is missing env var {required}")
    gated_raw, _ = raw_reply_gates(flow)
    problems = [n for n in flow if n.get("type") == "debug" and n.get("active") is not False
                and n["id"] not in gated_raw]
    if len(problems) != 1 or problems[0].get("name") != "NHD problems":
        errors.append(f"Exactly one debug node (NHD problems) must be active, found {[d.get('name') for d in problems]}")
    alias_names = set(ALLOWED_RENAMES) | {"camerausb"}
    for table in E4_ENDPOINTS.values():
        for alias in table.values():
            alias_names |= {alias, alias.lower()}
    alias_names |= {"CameraUSB", "USB1-Camera", "usb1-camera"}
    legacy_env = {"IN1_PRESENT", "IN2_COLLAB", "OUT1_MAIN", "OUT2_COLLAB", "CAMERA_USB"}
    for node in flow:
        if node.get("type") == "tab":
            for e in node.get("env", []):
                if e.get("name") in legacy_env:
                    errors.append(f"Legacy alias env var {e.get('name')} on tab {node.get('label')}")
            continue
        fields = {k: v for k, v in node.items() if k not in ("name", "info", "label")}
        text = json.dumps(fields, ensure_ascii=False)
        for lit in sorted(alias_names):
            if lit in text:
                errors.append(f"Alias literal {lit!r} in node field of {node.get('name', '')} ({node.get('id')})")
        for env in legacy_env:
            if env in text:
                errors.append(f"Legacy alias env var {env} used in {node.get('name', '')} ({node.get('id')})")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    parser.add_argument("--rebuild", type=Path, default=DEFAULT_REBUILD)
    args = parser.parse_args()

    src = load_flow(args.source)
    reb = load_flow(args.rebuild)

    errors = []

    src_lits, src_rpc = extract_str_payloads(src)
    reb_lits, reb_rpc = extract_str_payloads(reb)
    src_lits = {apply_renames(lit) for lit in src_lits}
    dynamic_nhd = nhd_dynamic_commands(reb)
    reb_lits = reb_lits | set(dynamic_nhd)
    missing_lits = sorted(src_lits - reb_lits - INTERNAL_TRIGGER_TOKENS)
    if missing_lits:
        errors.append(f"Missing device payloads: {missing_lits}")
    extra_nhd = sorted(set(dynamic_nhd) - src_lits)
    if extra_nhd:
        errors.append(f"NHD commands not in v14 (after allowed renames {ALLOWED_RENAMES}): {extra_nhd}")
    missing_rpc = sorted(src_rpc - reb_rpc)
    if missing_rpc:
        errors.append(f"Missing Kodi JSON-RPC commands: {missing_rpc}")

    src_cmd, src_fb = extract_ui_nodes(src)
    reb_cmd, reb_fb = extract_ui_nodes(reb)
    if src_cmd != reb_cmd:
        errors.append(
            f"ui command mismatch: missing={sorted(src_cmd - reb_cmd)}, extra={sorted(reb_cmd - src_cmd)}"
        )
    if src_fb != reb_fb:
        errors.append(
            f"ui feedback mismatch: missing={sorted(src_fb - reb_fb)}, extra={sorted(reb_fb - src_fb)}"
        )

    src_modes = nhd_mode_sequences(src)
    reb_modes = nhd_mode_sequences(reb)
    if not src_modes:
        errors.append("No NHD room modes found in v14")
    for mode, cmds in sorted(src_modes.items()):
        if reb_modes.get(mode) != cmds:
            errors.append(f"NHD commands of {mode} differ from v14: expected {cmds}, got {reb_modes.get(mode)}")

    src_polls = extract_polls(src)
    reb_polls = extract_polls(reb)
    for key, spec in sorted(src_polls.items()):
        if key not in reb_polls:
            errors.append(f"Missing poll inject: {key}")
        elif reb_polls[key] != spec:
            errors.append(f"Poll mismatch for {key}: expected {spec}, got {reb_polls[key]}")

    errors.extend(check_refactor_invariants(reb))
    errors.extend(check_numbered_endpoints(reb))

    src_tabs, src_types = counts_by_tab(src)
    reb_tabs, reb_types = counts_by_tab(reb)
    print("Node counts per tab (excluding tab entries):")
    print(f"  {'Scope':<24} {'v14':>6} {'Rebuild':>8} {'Delta':>7}")
    all_scopes = list(dict.fromkeys(list(src_tabs.keys()) + list(reb_tabs.keys())))
    for scope in all_scopes:
        b = src_tabs.get(scope, 0)
        a = reb_tabs.get(scope, 0)
        print(f"  {scope:<24} {b:>6} {a:>8} {a - b:>+7}")
    print(f"  {'Total entries (incl tab)':<24} {len(src):>6} {len(reb):>8} {len(reb) - len(src):>+7}")

    checked_cmds = len(src_lits - INTERNAL_TRIGGER_TOKENS)
    print(
        f"\nChecked: {checked_cmds} device commands/payloads, {len(src_rpc)} Kodi JSON-RPC calls, "
        f"{len(src_cmd)} ui command, {len(src_fb)} ui feedback, {len(src_polls)} poll chains."
    )
    print(f"Per-mode NHD command sequences compared with v14: {sorted(src_modes)}")
    print(f"Resolved {len(dynamic_nhd)} NHD commands against the E4 alias table: {sorted(dynamic_nhd)}")
    print(f"Node types delta (tabs): {src_types['tab']} -> {reb_types['tab']}")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    print("PASS: Refactored flow preserves all v14 device commands, panel interfaces, polls, and v4 invariants.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
