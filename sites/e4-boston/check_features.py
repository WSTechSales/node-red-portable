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


def check_refactor_invariants(flow):
    errors = []
    tabs = {n["id"]: n.get("label", n["id"]) for n in flow if n.get("type") == "tab"}
    subflows = {n["id"]: n for n in flow if n.get("type") == "subflow"}
    sf_names = {sf.get("name") for sf in subflows.values()}
    for required in ("hold-press", "expect-confirm", "watchdog"):
        if required not in sf_names:
            errors.append(f"Missing embedded component subflow: {required}")

    room_tab_id = next((tid for tid, lbl in tabs.items() if lbl == "AV Room Control"), None)
    kodi_tab_id = next((tid for tid, lbl in tabs.items() if lbl == "Kodi Control"), None)

    for node in flow:
        nid = node.get("id", "?")
        name = node.get("name", "")
        ntype = node.get("type", "")
        z = node.get("z")
        if ntype == "debug" and node.get("active") is not False:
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
    missing_lits = sorted(src_lits - reb_lits - INTERNAL_TRIGGER_TOKENS)
    if missing_lits:
        errors.append(f"Missing device payloads: {missing_lits}")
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

    src_polls = extract_polls(src)
    reb_polls = extract_polls(reb)
    for key, spec in sorted(src_polls.items()):
        if key not in reb_polls:
            errors.append(f"Missing poll inject: {key}")
        elif reb_polls[key] != spec:
            errors.append(f"Poll mismatch for {key}: expected {spec}, got {reb_polls[key]}")

    errors.extend(check_refactor_invariants(reb))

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
    print(f"Node types delta (tabs): {src_types['tab']} -> {reb_types['tab']}")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    print("PASS: Refactored flow preserves all v14 device commands, panel interfaces, polls, and v4 invariants.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
