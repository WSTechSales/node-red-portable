#!/usr/bin/env python3
"""Verify E4 Boston rebuild preserves every v14 command, panel interface, and poll."""

import argparse
from collections import Counter
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parent
DEFAULT_SOURCE = ROOT / "source" / "E4 Boston v14.json"
DEFAULT_REBUILD = ROOT / "flows" / "e4-boston.json"


def load_flow(path):
    with open(path, encoding="utf-8") as fh:
        return json.load(fh)


def extract_str_payloads(flow):
    literals = set()
    kodi_rpc = set()
    for node in flow:
        if node.get("type") != "change":
            continue
        for rule in node.get("rules", []):
            if (
                rule.get("t") == "set"
                and rule.get("p") == "payload"
                and rule.get("pt") == "msg"
                and rule.get("tot") == "str"
            ):
                val = rule.get("to", "")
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
            for rule in node.get("rules", []):
                if (
                    rule.get("t") == "set"
                    and rule.get("p") == "payload"
                    and rule.get("pt") == "msg"
                    and rule.get("tot") == "str"
                ):
                    cmds.append(rule.get("to", ""))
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
    counts["global"] = 0
    for node in flow:
        if node.get("type") == "tab":
            continue
        label = tabs.get(node.get("z"), "global")
        counts[label] += 1
    return counts, Counter(n.get("type") for n in flow)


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
    missing_lits = sorted(src_lits - reb_lits)
    if missing_lits:
        errors.append(f"Missing literal payloads: {missing_lits}")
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

    print(
        f"\nChecked: {len(src_lits)} literal str payloads, {len(src_rpc)} Kodi JSON-RPC calls, "
        f"{len(src_cmd)} ui command, {len(src_fb)} ui feedback, {len(src_polls)} poll chains."
    )
    print(f"Node types delta (tabs): {src_types['tab']} -> {reb_types['tab']}")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    print("PASS: Rebuild preserves all checked v14 commands, touch panel interfaces, and polls.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
