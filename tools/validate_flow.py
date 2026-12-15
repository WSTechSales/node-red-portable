#!/usr/bin/env python3
"""Node-RED flow export validator for AV control flows (Python 3.9+ stdlib only)."""

from __future__ import annotations

import argparse
import json
import re
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Set, Tuple

IP_RE = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}\b")
ENV_VAR_RE = re.compile(r"^\$\{[A-Za-z0-9_.-]+\}$")
JSONATA_STATUS_RE = re.compile(r'"status"\s*:\s*"?(\d+)')
FUNC_STATUS_RE = re.compile(r'["\']?status["\']?\s*:\s*["\']?(\d+)')
EXCLUDED_IPS = {"0.0.0.0", "127.0.0.1"}


class InputError(Exception):
    """Raised when an input file cannot be read or has invalid structure."""


@dataclass
class Finding:
    level: str
    code: str
    tab: str
    id: str
    name: str
    message: str


def _tab_map(flow: List[Dict[str, Any]]) -> Dict[str, str]:
    tabs: Dict[str, str] = {}
    for node in flow:
        nid = node.get("id")
        if not isinstance(nid, str):
            continue
        ntype = node.get("type")
        if ntype == "tab":
            tabs[nid] = str(node.get("label") or node.get("name") or nid)
        elif ntype == "subflow":
            tabs[nid] = f"subflow:{node.get('name') or nid}"
    return tabs


def _node_tab(node: Dict[str, Any], tabs: Dict[str, str]) -> str:
    ntype = node.get("type")
    if ntype == "tab":
        return str(node.get("label") or node.get("name") or node.get("id") or "tab")
    if ntype == "subflow":
        return f"subflow:{node.get('name') or node.get('id') or ''}"
    z = node.get("z")
    if isinstance(z, str) and z:
        return tabs.get(z, z)
    return "global"


def _node_name(node: Dict[str, Any]) -> str:
    return str(node.get("name") or node.get("label") or node.get("type") or "")


def _finding(
    level: str,
    code: str,
    node: Dict[str, Any],
    tabs: Dict[str, str],
    message: str,
) -> Finding:
    return Finding(
        level=level,
        code=code,
        tab=_node_tab(node, tabs),
        id=str(node.get("id") or ""),
        name=_node_name(node),
        message=message,
    )


def _index_nodes(flow: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    by_id: Dict[str, Dict[str, Any]] = {}
    for node in flow:
        nid = node.get("id")
        if isinstance(nid, str) and nid not in by_id:
            by_id[nid] = node
    return by_id


def check_duplicate_ids(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    seen: Set[str] = set()
    for node in flow:
        nid = node.get("id")
        if not isinstance(nid, str):
            continue
        if nid in seen:
            findings.append(_finding("ERROR", "dup-id", node, tabs, f"duplicate id '{nid}'"))
        else:
            seen.add(nid)
    return findings


def check_dangling_wires(
    flow: List[Dict[str, Any]], by_id: Dict[str, Dict[str, Any]], tabs: Dict[str, str]
) -> List[Finding]:
    findings: List[Finding] = []
    for node in flow:
        wires = node.get("wires")
        if not isinstance(wires, list):
            continue
        for port in wires:
            if not isinstance(port, list):
                continue
            for target_id in port:
                if not isinstance(target_id, str) or target_id not in by_id:
                    findings.append(
                        _finding("ERROR", "dangling-wire", node, tabs, f"wire target '{target_id}' does not exist")
                    )
    return findings


def check_links(
    flow: List[Dict[str, Any]], by_id: Dict[str, Dict[str, Any]], tabs: Dict[str, str]
) -> List[Finding]:
    findings: List[Finding] = []
    referenced_in_ids: Set[str] = set()
    has_dynamic_link_call = False
    for node in flow:
        ntype = node.get("type")
        if ntype == "link out" and node.get("mode", "link") != "link":
            continue
        if ntype not in {"link out", "link call"}:
            continue
        links = node.get("links") if isinstance(node.get("links"), list) else []
        if ntype == "link out" and not links:
            findings.append(_finding("ERROR", "unlinked-out", node, tabs, "link out has empty links"))
            continue
        if ntype == "link call" and (node.get("linkType") == "dynamic" or not links):
            has_dynamic_link_call = True
        for target_id in links:
            target = by_id.get(target_id) if isinstance(target_id, str) else None
            if target is None or target.get("type") != "link in":
                findings.append(
                    _finding("ERROR", "dangling-link", node, tabs, f"link target '{target_id}' is not a valid link in")
                )
            else:
                referenced_in_ids.add(target_id)
    if not has_dynamic_link_call:
        for node in flow:
            if node.get("type") == "link in" and node.get("id") not in referenced_in_ids:
                findings.append(_finding("WARN", "orphan-in", node, tabs, "link in is not referenced by any link out/call"))
    return findings


def check_no_group(
    flow: List[Dict[str, Any]], subflow_ids: Set[str], tabs: Dict[str, str]
) -> List[Finding]:
    findings: List[Finding] = []
    ignored = {"group", "tab", "junction"}
    for node in flow:
        z = node.get("z")
        if not isinstance(z, str) or not z or z in subflow_ids:
            continue
        if node.get("type") in ignored:
            continue
        if node.get("x") is None or node.get("y") is None:
            continue
        if not node.get("g"):
            findings.append(_finding("ERROR", "no-group", node, tabs, "node on tab is not inside a group"))
    return findings


def check_group_overlap(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    by_tab: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for node in flow:
        if node.get("type") == "group" and not node.get("g"):
            by_tab[str(node.get("z") or "")].append(node)
    for groups in by_tab.values():
        for i, g1 in enumerate(groups):
            if not all(isinstance(g1.get(k), (int, float)) for k in ("x", "y", "w", "h")):
                continue
            x1, y1, w1, h1 = g1["x"], g1["y"], g1["w"], g1["h"]
            for g2 in groups[i + 1 :]:
                if not all(isinstance(g2.get(k), (int, float)) for k in ("x", "y", "w", "h")):
                    continue
                x2, y2, w2, h2 = g2["x"], g2["y"], g2["w"], g2["h"]
                if x1 < x2 + w2 and x2 < x1 + w1 and y1 < y2 + h2 and y2 < y1 + h1:
                    findings.append(
                        _finding("ERROR", "group-overlap", g2, tabs, f"top-level group overlaps with '{_node_name(g1)}' ({g1.get('id')})")
                    )
    return findings


def check_group_comments(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    for group in flow:
        if group.get("type") != "group":
            continue
        gid = group.get("id")
        declared = set(group.get("nodes") or []) if isinstance(group.get("nodes"), list) else set()
        members = [
            n for n in flow
            if n.get("id") != gid and (n.get("g") == gid or (not n.get("g") and n.get("id") in declared))
        ]
        if not any(m.get("type") == "comment" for m in members):
            findings.append(_finding("WARN", "group-no-comment", group, tabs, "group has no comment node among direct members"))
            continue
        positioned = [m for m in members if isinstance(m.get("x"), (int, float)) and isinstance(m.get("y"), (int, float))]
        if positioned:
            topmost = min(positioned, key=lambda m: (m["y"], m["x"]))
            if topmost.get("type") != "comment":
                findings.append(
                    _finding("WARN", "comment-not-first", group, tabs, "group's topmost direct member is not a comment")
                )
    return findings


def check_stacked_link_out(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    seen: Dict[Tuple[str, float, float], Dict[str, Any]] = {}
    for node in flow:
        if node.get("type") != "link out":
            continue
        x, y = node.get("x"), node.get("y")
        if not isinstance(x, (int, float)) or not isinstance(y, (int, float)):
            continue
        key = (str(node.get("z") or ""), float(x), float(y))
        if key in seen:
            findings.append(
                _finding("ERROR", "stacked-link-out", node, tabs, f"stacked link out at ({x}, {y}) with {seen[key].get('id')}")
            )
        else:
            seen[key] = node
    return findings


def check_function_nodes(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    msg = "function nodes are allowed only for specific justified tasks (e.g. volume slider handling); explain why in the node's Description"
    for node in flow:
        if node.get("type") != "function":
            continue
        findings.append(_finding("WARN", "function-node", node, tabs, msg))
        if not str(node.get("info") or "").strip():
            findings.append(_finding("ERROR", "function-no-reason", node, tabs, "function node Description (info) is empty"))
    return findings


def _walk_strings(value: Any, path: str = "") -> Iterable[Tuple[str, str]]:
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, dict):
        for k, v in value.items():
            if k == "info":
                continue
            yield from _walk_strings(v, f"{path}.{k}" if path else str(k))
    elif isinstance(value, list):
        for idx, item in enumerate(value):
            yield from _walk_strings(item, f"{path}[{idx}]")


def check_ip_literals(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    for node in flow:
        if node.get("type") in {"comment", "tab"}:
            continue
        for field_path, text in _walk_strings(node):
            for match in IP_RE.finditer(text):
                ip = match.group(0)
                if ip in EXCLUDED_IPS:
                    continue
                if all(0 <= int(part) <= 255 for part in ip.split(".")):
                    findings.append(
                        _finding("ERROR", "ip-literal", node, tabs, f"IPv4 literal {ip} found in '{field_path}'")
                    )
    return findings


def check_tcp_nodes(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    endpoints: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
    for node in flow:
        ntype = node.get("type")
        if ntype == "tcp request":
            raw_server = node.get("server")
        elif ntype == "tcp in" and node.get("server") == "client":
            raw_server = node.get("host")
        elif ntype == "tcp out" and node.get("beserver") in (None, "", "client"):
            raw_server = node.get("host")
        else:
            continue
        server = str(raw_server if raw_server is not None else "").strip()
        port = str(node.get("port") if node.get("port") is not None else "").strip()
        if not ENV_VAR_RE.match(server):
            findings.append(
                _finding("WARN", "tcp-server-not-env", node, tabs, f"TCP server '{server}' is not of the form ${{NAME}}")
            )
        if server or port:
            endpoints[(server, port)].append(node)

    for (server, port), group in endpoints.items():
        if len(group) <= 1:
            continue
        if len(group) == 2 and {n.get("type") for n in group} == {"tcp in", "tcp out"}:
            continue
        has_req = any(n.get("type") == "tcp request" for n in group)
        seen_types: Set[str] = set()
        kept_first = False
        for node in group:
            ntype = str(node.get("type"))
            if has_req:
                if not kept_first:
                    kept_first = True
                    continue
            elif ntype not in seen_types:
                seen_types.add(ntype)
                continue
            findings.append(_finding("ERROR", "tcp-duplicate", node, tabs, f"duplicate TCP client endpoint {server}:{port}"))
    return findings


def check_ui_nodes(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    seen_commands: Set[Tuple[Any, Any]] = set()
    for node in flow:
        ntype = node.get("type")
        if ntype not in {"ui command", "ui feedback"}:
            continue
        tp_id = node.get("tpId")
        if not isinstance(tp_id, str):
            findings.append(_finding("ERROR", "tpid-not-string", node, tabs, f"tpId must be a string, got {type(tp_id).__name__}"))
        if ntype == "ui command":
            if node.get("buttonType") not in {"Button", "Slider"}:
                findings.append(_finding("ERROR", "bad-button-type", node, tabs, f"invalid buttonType '{node.get('buttonType')}'"))
            wires = node.get("wires") if isinstance(node.get("wires"), list) else []
            if node.get("eventType") == "push_release" and (node.get("outputs") != 2 or len(wires) != 2):
                findings.append(
                    _finding("ERROR", "push-release-outputs", node, tabs, "push_release ui command must have outputs=2 and 2 wire arrays")
                )
            key = (tp_id, node.get("path"))
            if key in seen_commands:
                findings.append(_finding("WARN", "dup-ui-command", node, tabs, f"duplicate ui command for tpId={tp_id!r}, path={node.get('path')!r}"))
            else:
                seen_commands.add(key)

    for node in flow:
        if node.get("type") == "ui feedback" and (node.get("tpId"), node.get("path")) not in seen_commands:
            findings.append(
                _finding("WARN", "feedback-no-command", node, tabs, f"no matching ui command for tpId={node.get('tpId')!r}, path={node.get('path')!r}")
            )
    return findings


def _extract_status_ids(node: Dict[str, Any]) -> List[str]:
    ntype = node.get("type")
    statuses: List[str] = []
    if ntype == "change":
        for rule in node.get("rules") or []:
            if not isinstance(rule, dict):
                continue
            if rule.get("p") != "payload" or rule.get("pt", "msg") != "msg":
                continue
            to_val = rule.get("to")
            if not isinstance(to_val, str):
                continue
            if rule.get("tot") == "json":
                try:
                    parsed = json.loads(to_val)
                except (ValueError, TypeError):
                    continue
                if isinstance(parsed, dict) and "status" in parsed and parsed["status"] is not None:
                    statuses.append(str(parsed["status"]))
            elif rule.get("tot") == "jsonata":
                statuses.extend(JSONATA_STATUS_RE.findall(to_val))
    elif ntype == "function" and isinstance(node.get("func"), str):
        statuses.extend(FUNC_STATUS_RE.findall(node["func"]))
    return statuses


def check_panels(
    flow: List[Dict[str, Any]], panels: Dict[str, Dict[str, Any]], tabs: Dict[str, str]
) -> List[Finding]:
    if not panels:
        return []
    findings: List[Finding] = []
    command_keys: Set[Tuple[str, str]] = set()
    feedback_by_id: Dict[str, Dict[str, Any]] = {}
    for node in flow:
        ntype = node.get("type")
        if ntype not in {"ui command", "ui feedback"}:
            continue
        tp_id = node.get("tpId")
        path = node.get("path")
        if not isinstance(tp_id, str) or tp_id not in panels:
            continue
        buttons = panels[tp_id]
        if ntype == "ui command" and isinstance(path, str):
            command_keys.add((tp_id, path))
        if not isinstance(path, str) or path not in buttons:
            findings.append(_finding("ERROR", "path-not-in-panel", node, tabs, f"path '{path}' not found in panel '{tp_id}'"))
        elif ntype == "ui feedback" and isinstance(node.get("id"), str):
            feedback_by_id[node["id"]] = node

    for tp_id, buttons in panels.items():
        for btn_path, btn_spec in buttons.items():
            if not isinstance(btn_spec, dict):
                findings.append(
                    Finding(
                        "WARN",
                        "bad-manifest-button",
                        f"panel:{tp_id}",
                        btn_path,
                        btn_path,
                        f"panel button '{btn_path}' is not an object",
                    )
                )
            if (tp_id, btn_path) not in command_keys:
                findings.append(
                    Finding("WARN", "panel-path-unused", f"panel:{tp_id}", btn_path, btn_path, f"panel path '{btn_path}' has no ui command")
                )

    for node in flow:
        if node.get("type") not in {"change", "function"}:
            continue
        wires = node.get("wires") if isinstance(node.get("wires"), list) else []
        targets = [tid for port in wires if isinstance(port, list) for tid in port if tid in feedback_by_id]
        if not targets:
            continue
        literal_statuses = _extract_status_ids(node)
        for tid in targets:
            fb = feedback_by_id[tid]
            btn_spec = panels[fb["tpId"]][fb["path"]]
            if not isinstance(btn_spec, dict):
                continue
            statuses = btn_spec.get("statuses", [])
            if not isinstance(statuses, list):
                continue
            allowed = {str(s) for s in statuses}
            for status_id in literal_statuses:
                if status_id not in allowed:
                    findings.append(
                        _finding(
                            "ERROR",
                            "status-not-in-button",
                            fb,
                            tabs,
                            f"status '{status_id}' from {node.get('type')} ({node.get('id')}) not in button '{fb['path']}' statuses {sorted(allowed)}",
                        )
                    )
    return findings


def check_base_diff(
    flow: List[Dict[str, Any]], base_flow: List[Dict[str, Any]], tabs: Dict[str, str]
) -> List[Finding]:
    findings: List[Finding] = []
    new_by_id = _index_nodes(flow)
    base_tabs = {**_tab_map(base_flow), **tabs}
    for old in base_flow:
        nid = old.get("id")
        if not isinstance(nid, str):
            continue
        if nid not in new_by_id:
            findings.append(_finding("WARN", "removed-node", old, base_tabs, "node present in base export was removed"))
        elif old.get("type") != new_by_id[nid].get("type"):
            new_node = new_by_id[nid]
            findings.append(
                _finding("ERROR", "type-changed", new_node, tabs, f"node type changed from '{old.get('type')}' to '{new_node.get('type')}'")
            )
    return findings


def validate_flow(
    flow: List[Dict[str, Any]],
    panels: Optional[Dict[str, Dict[str, Any]]] = None,
    base_flow: Optional[List[Dict[str, Any]]] = None,
) -> List[Finding]:
    tabs = _tab_map(flow)
    by_id = _index_nodes(flow)
    subflow_ids = {str(n["id"]) for n in flow if n.get("type") == "subflow" and isinstance(n.get("id"), str)}
    findings: List[Finding] = []
    findings.extend(check_duplicate_ids(flow, tabs))
    findings.extend(check_dangling_wires(flow, by_id, tabs))
    findings.extend(check_links(flow, by_id, tabs))
    findings.extend(check_no_group(flow, subflow_ids, tabs))
    findings.extend(check_group_overlap(flow, tabs))
    findings.extend(check_group_comments(flow, tabs))
    findings.extend(check_stacked_link_out(flow, tabs))
    findings.extend(check_function_nodes(flow, tabs))
    findings.extend(check_ip_literals(flow, tabs))
    findings.extend(check_tcp_nodes(flow, tabs))
    findings.extend(check_ui_nodes(flow, tabs))
    if panels:
        findings.extend(check_panels(flow, panels, tabs))
    if base_flow is not None:
        findings.extend(check_base_diff(flow, base_flow, tabs))
    return findings


def _load_json(path_str: str) -> Any:
    try:
        return json.loads(Path(path_str).read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise InputError(f"cannot read '{path_str}': {exc}") from exc


def _load_flow(path_str: str) -> List[Dict[str, Any]]:
    data = _load_json(path_str)
    if not isinstance(data, list) or not all(isinstance(item, dict) for item in data):
        raise InputError(f"'{path_str}' must contain a JSON array of objects")
    return data


def _load_panels(paths: Sequence[str]) -> Dict[str, Dict[str, Any]]:
    panels: Dict[str, Dict[str, Any]] = {}
    for path_str in paths:
        data = _load_json(path_str)
        tp_id = data.get("tpId") if isinstance(data, dict) else None
        if (
            not isinstance(data, dict)
            or tp_id is None
            or isinstance(tp_id, (bool, list, dict))
            or not isinstance(data.get("buttons"), dict)
        ):
            raise InputError(f"'{path_str}' must be a panel manifest with 'tpId' and dict 'buttons'")
        panels.setdefault(str(tp_id), {}).update(data["buttons"])
    return panels


def format_human(findings: List[Finding]) -> str:
    lines = [f"{f.level} [{f.tab}] {f.name} ({f.id}): {f.message}" for f in findings]
    errors = sum(1 for f in findings if f.level == "ERROR")
    warnings = sum(1 for f in findings if f.level == "WARN")
    lines.append(f"Summary: {errors} error(s), {warnings} warning(s)")
    return "\n".join(lines)


def format_json(findings: List[Finding]) -> str:
    return json.dumps(
        {
            "errors": [asdict(f) for f in findings if f.level == "ERROR"],
            "warnings": [asdict(f) for f in findings if f.level == "WARN"],
        },
        indent=2,
    )


def main(argv: Optional[Sequence[str]] = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Validate a Node-RED AV control flow export.")
    parser.add_argument("flow", metavar="FLOW.json", help="Node-RED flow export JSON file")
    parser.add_argument(
        "--panel",
        action="append",
        default=[],
        metavar="MANIFEST.json",
        help="Touch panel manifest JSON file (repeat for several panels)",
    )
    parser.add_argument("--base", metavar="OLD_EXPORT.json", help="Previous flow export for ID stability check")
    parser.add_argument("--json", action="store_true", help="Output findings as JSON")
    args = parser.parse_args(argv)

    try:
        flow = _load_flow(args.flow)
        panels = _load_panels(args.panel) if args.panel else None
        base_flow = _load_flow(args.base) if args.base else None
    except InputError as exc:
        print(f"Input error: {exc}", file=sys.stderr)
        return 2

    findings = validate_flow(flow, panels=panels, base_flow=base_flow)
    print(format_json(findings) if args.json else format_human(findings))
    return 1 if any(f.level == "ERROR" for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
