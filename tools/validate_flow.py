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
JSONATA_STATUS_KEY_RE = re.compile(r'["\']status["\']\s*:')
LITERAL_STATUS_RE = re.compile(r'^\s*(?:(\d+)|"(\d+)"|\'(\d+)\')\s*$')
FUNC_STATUS_RE = re.compile(r'["\']?status["\']?\s*:\s*["\']?(\d+)')
EXCLUDED_IPS = {"0.0.0.0", "127.0.0.1"}
DEFAULT_COMPONENTS_DIR = Path(__file__).resolve().parent.parent / "components"
LARGE_COMPONENT_FUNCTION_LINES = 150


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


DRIVER_VERSION_RE = re.compile(r"^Driver version:\s*\S+", re.MULTILINE)
LINK_CONTRACT_RE = re.compile(r"^\*{0,2}Link contract\*{0,2}\s*$", re.MULTILINE | re.IGNORECASE)
BACKTICK_RE = re.compile(r"`([^`]+)`")


def _documented_driver_link_ins(flow: List[Dict[str, Any]]) -> Set[Tuple[str, str]]:
    """Return (tab_id, link_in_name) pairs documented in a driver tab's Link contract section."""
    documented: Set[Tuple[str, str]] = set()
    for node in flow:
        if node.get("type") != "tab" or not isinstance(node.get("id"), str):
            continue
        info = node.get("info")
        if not isinstance(info, str) or not DRIVER_VERSION_RE.search(info):
            continue
        match = LINK_CONTRACT_RE.search(info)
        if not match:
            continue
        tab_id = node["id"]
        for line in info[match.end() :].splitlines():
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith("**") and "link" not in stripped.lower():
                break
            if re.search(r"\blink\s+ins?\b", stripped, re.IGNORECASE):
                for token in BACKTICK_RE.findall(stripped):
                    documented.add((tab_id, token.strip()))
    return documented


def _panel_button_roles(
    panel_sources: Optional[Sequence[Tuple[str, Dict[str, Any]]]],
) -> Tuple[Set[Tuple[str, str]], Set[Tuple[str, str]]]:
    """Classify panel-source (tpId, path) pairs into display-only and non-command sets.

    Uses explicit panel-source flags (never button name patterns):
    - display_only: every occurrence has showPressedState is False.
    - non_command: every occurrence is display-only/decorative (showPressedState is False)
      or a local page flip (pageFlipEnabled is True with a non-empty pageFlipToId).
    """
    display_only: Dict[Tuple[str, str], bool] = {}
    non_command: Dict[Tuple[str, str], bool] = {}
    for _, panel in panel_sources or []:
        device = panel.get("device")
        tp_id = str(device.get("tpID") or "") if isinstance(device, dict) else ""
        if not tp_id:
            continue
        for _, buttons in _panel_pages(panel):
            for button in buttons:
                path = button.get("path")
                if not isinstance(path, str) or not path:
                    continue
                is_display = button.get("showPressedState") is False
                is_local_flip = button.get("pageFlipEnabled") is True and bool(button.get("pageFlipToId"))
                key = (tp_id, path)
                display_only[key] = display_only.get(key, True) and is_display
                non_command[key] = non_command.get(key, True) and (is_display or is_local_flip)
    return (
        {k for k, ok in display_only.items() if ok},
        {k for k, ok in non_command.items() if ok},
    )


def check_links(
    flow: List[Dict[str, Any]],
    by_id: Dict[str, Dict[str, Any]],
    tabs: Dict[str, str],
    driver: bool = False,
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
            name = str(node.get("name") or "").strip()
            if driver and name.endswith("State Changed"):
                continue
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
    if not has_dynamic_link_call and not driver:
        documented_driver_ins = _documented_driver_link_ins(flow)
        for node in flow:
            if node.get("type") == "link in" and node.get("id") not in referenced_in_ids:
                key = (str(node.get("z") or ""), str(node.get("name") or "").strip())
                if key in documented_driver_ins:
                    continue
                findings.append(_finding("WARN", "orphan-in", node, tabs, "link in is not referenced by any link out/call"))
    return findings


def check_driver_rules(flow: List[Dict[str, Any]], tabs: Dict[str, str]) -> List[Finding]:
    findings: List[Finding] = []
    tab_nodes = [n for n in flow if n.get("type") == "tab"]
    if len(tab_nodes) != 1:
        anchor = tab_nodes[0] if tab_nodes else {"id": "<flow>", "name": "<flow>"}
        findings.append(
            _finding(
                "ERROR",
                "driver-tab-count",
                anchor,
                tabs,
                f"control driver must contain exactly 1 tab (found {len(tab_nodes)})",
            )
        )
    for node in flow:
        if node.get("type") in {"ui command", "ui feedback"}:
            findings.append(
                _finding(
                    "ERROR",
                    "driver-ui-node",
                    node,
                    tabs,
                    f"control driver must not contain touch panel node '{node.get('type')}'",
                )
            )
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


def check_function_nodes(
    flow: List[Dict[str, Any]], component_subflow_ids: Set[str], tabs: Dict[str, str]
) -> List[Finding]:
    findings: List[Finding] = []
    msg = "function nodes are allowed only inside library component subflows"
    for node in flow:
        if node.get("type") != "function":
            continue
        if node.get("z") not in component_subflow_ids:
            findings.append(_finding("ERROR", "function-node", node, tabs, msg))
        if not str(node.get("info") or "").strip():
            findings.append(_finding("ERROR", "function-no-reason", node, tabs, "function node Description (info) is empty"))
    return findings


def check_large_component_specs(
    flow: List[Dict[str, Any]], components_dir: Path, tabs: Dict[str, str]
) -> List[Finding]:
    """Require components/test/<name>_spec.js for large component function nodes."""
    findings: List[Finding] = []
    subflows = {
        str(n["id"]): n
        for n in flow
        if n.get("type") == "subflow" and isinstance(n.get("id"), str)
    }
    for node in flow:
        if node.get("type") != "function":
            continue
        sf = subflows.get(str(node.get("z") or ""))
        if not sf:
            continue
        name = str(sf.get("name") or "").strip()
        if not name:
            continue
        line_count = len(str(node.get("func") or "").splitlines())
        if line_count <= LARGE_COMPONENT_FUNCTION_LINES:
            continue
        spec_path = components_dir / "test" / f"{name}_spec.js"
        if not spec_path.is_file():
            findings.append(
                _finding(
                    "ERROR",
                    "component-missing-spec",
                    node,
                    tabs,
                    f"large component function node ({line_count} lines) requires test/{name}_spec.js",
                )
            )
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


def check_ui_nodes(
    flow: List[Dict[str, Any]],
    tabs: Dict[str, str],
    display_only_keys: Optional[Set[Tuple[str, str]]] = None,
) -> List[Finding]:
    findings: List[Finding] = []
    seen_commands: Set[Tuple[Any, Any]] = set()
    allowed_display_only = display_only_keys or set()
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
        key = (node.get("tpId"), node.get("path"))
        if node.get("type") == "ui feedback" and key not in seen_commands and key not in allowed_display_only:
            findings.append(
                _finding("WARN", "feedback-no-command", node, tabs, f"no matching ui command for tpId={node.get('tpId')!r}, path={node.get('path')!r}")
            )
    return findings


def _slice_jsonata_value(expr: str, start: int) -> str:
    depth = 0
    quote: Optional[str] = None
    i = start
    n = len(expr)
    while i < n:
        ch = expr[i]
        if quote is not None:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in {'"', "'"}:
                quote = ch
            elif ch in "([{":
                depth += 1
            elif ch in ")]}":
                if depth == 0:
                    break
                depth -= 1
            elif ch == "," and depth == 0:
                break
        i += 1
    return expr[start:i]


def _strip_outer_parens(expr: str) -> str:
    expr = expr.strip()
    while len(expr) >= 2 and expr[0] == "(" and expr[-1] == ")":
        depth = 0
        quote: Optional[str] = None
        wraps_all = True
        i = 0
        n = len(expr)
        while i < n:
            ch = expr[i]
            if quote is not None:
                if ch == "\\" and i + 1 < n:
                    i += 2
                    continue
                if ch == quote:
                    quote = None
            else:
                if ch in {'"', "'"}:
                    quote = ch
                elif ch in "([{":
                    depth += 1
                elif ch in ")]}":
                    depth -= 1
                    if depth == 0 and i < n - 1:
                        wraps_all = False
                        break
            i += 1
        if not wraps_all or depth != 0:
            break
        expr = expr[1:-1].strip()
    return expr


def _extract_status_literals_from_expr(expr: str) -> List[str]:
    expr = _strip_outer_parens(expr)
    if not expr:
        return []
    m = LITERAL_STATUS_RE.match(expr)
    if m:
        return [next(g for g in m.groups() if g is not None)]

    depth = 0
    quote: Optional[str] = None
    q_idx: Optional[int] = None
    ternary_depth = 0
    colon_idx: Optional[int] = None
    i = 0
    n = len(expr)
    while i < n:
        ch = expr[i]
        if quote is not None:
            if ch == "\\" and i + 1 < n:
                i += 2
                continue
            if ch == quote:
                quote = None
        else:
            if ch in {'"', "'"}:
                quote = ch
            elif ch in "([{":
                depth += 1
            elif ch in ")]}":
                if depth > 0:
                    depth -= 1
            elif depth == 0:
                if ch == "?":
                    if q_idx is None:
                        q_idx = i
                    else:
                        ternary_depth += 1
                elif ch == ":" and q_idx is not None:
                    if ternary_depth == 0:
                        colon_idx = i
                        break
                    ternary_depth -= 1
        i += 1

    if q_idx is not None:
        if colon_idx is not None:
            return (
                _extract_status_literals_from_expr(expr[q_idx + 1 : colon_idx])
                + _extract_status_literals_from_expr(expr[colon_idx + 1 :])
            )
        return _extract_status_literals_from_expr(expr[q_idx + 1 :])
    return []


def _extract_jsonata_status_ids(expr: str) -> List[str]:
    statuses: List[str] = []
    for match in JSONATA_STATUS_KEY_RE.finditer(expr):
        val_expr = _slice_jsonata_value(expr, match.end())
        statuses.extend(_extract_status_literals_from_expr(val_expr))
    return statuses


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
                statuses.extend(_extract_jsonata_status_ids(to_val))
    elif ntype == "function" and isinstance(node.get("func"), str):
        statuses.extend(FUNC_STATUS_RE.findall(node["func"]))
    return statuses


def check_panels(
    flow: List[Dict[str, Any]],
    panels: Dict[str, Dict[str, Any]],
    tabs: Dict[str, str],
    non_command_keys: Optional[Set[Tuple[str, str]]] = None,
) -> List[Finding]:
    if not panels:
        return []
    findings: List[Finding] = []
    allowed_non_command = non_command_keys or set()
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
            if (tp_id, btn_path) not in command_keys and (tp_id, btn_path) not in allowed_non_command:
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


LOCK_SCREEN_SUBFLOW = "lock-screen"
LOCK_ENV_DEFAULTS = {"LOCK": "1", "UNLOCK_PAGE": "P3", "RETURN_PAGE": "P1", "LOCK_PAGE": "P2"}
ENV_REF_RE = re.compile(r"^\$\{([A-Za-z0-9_.-]+)\}$")


def _lock_env(
    node: Dict[str, Any], subflow: Dict[str, Any], by_id: Dict[str, Dict[str, Any]]
) -> Tuple[Dict[str, str], List[str]]:
    """Resolve LOCK and the three page settings of one Lock screen instance (instance, then subflow default, then tab env)."""
    values: Dict[str, Any] = dict(LOCK_ENV_DEFAULTS)
    for source in (subflow.get("env"), node.get("env")):
        for item in source if isinstance(source, list) else []:
            if isinstance(item, dict) and item.get("name") in values:
                values[item["name"]] = item.get("value", "")
    tab = by_id.get(str(node.get("z") or ""), {})
    tab_env = {
        item.get("name"): item.get("value")
        for item in (tab.get("env") if isinstance(tab.get("env"), list) else [])
        if isinstance(item, dict)
    }
    resolved: Dict[str, str] = {}
    unresolved: List[str] = []
    for key, value in values.items():
        text = "" if value is None else str(value)
        ref = ENV_REF_RE.match(text)
        if ref:
            if ref.group(1) not in tab_env:
                unresolved.append(f"{key}={text}")
                continue
            text = "" if tab_env[ref.group(1)] is None else str(tab_env[ref.group(1)])
        resolved[key] = text
    return resolved, unresolved


def _panel_pages(panel: Dict[str, Any]) -> List[Tuple[str, List[Dict[str, Any]]]]:
    """(page ID, buttons) for each page of a panel source, in panel order."""
    pages: List[Tuple[str, List[Dict[str, Any]]]] = []
    for page in panel.get("pages") or []:
        if not isinstance(page, dict):
            continue
        tab = page.get("tab") if isinstance(page.get("tab"), dict) else {}
        layout = page.get("layout") if isinstance(page.get("layout"), dict) else {}
        buttons = [
            el["button"]
            for el in layout.get("elements") or []
            if isinstance(el, dict) and isinstance(el.get("button"), dict)
        ]
        pages.append((str(tab.get("componentID") or ""), buttons))
    return pages


def check_lock_gates(
    flow: List[Dict[str, Any]], panel_sources: Sequence[Tuple[str, Dict[str, Any]]], tabs: Dict[str, str]
) -> List[Finding]:
    """ADR 0015: a Lock screen's UNLOCK_PAGE must not be reachable from the panel's start page without its PIN.

    Page moves are every Local page flip plus the component's own Page changes (unlock, Back,
    Relock, lockout return). Another keypad's unlock counts as a move: its PIN must not open this page.
    """
    by_id = _index_nodes(flow)
    subflows = {
        str(n["id"]): n
        for n in flow
        if n.get("type") == "subflow" and n.get("name") == LOCK_SCREEN_SUBFLOW and isinstance(n.get("id"), str)
    }
    instances = [n for n in flow if str(n.get("type") or "").startswith("subflow:") and str(n["type"])[8:] in subflows]
    if not instances:
        return []
    findings: List[Finding] = []
    locks: List[Tuple[Dict[str, Any], Dict[str, str]]] = []
    for node in instances:
        env, unresolved = _lock_env(node, subflows[str(node["type"])[8:]], by_id)
        if unresolved:
            findings.append(
                _finding("WARN", "lock-env-unresolved", node, tabs, f"cannot resolve {', '.join(unresolved)} from the tab env; page gate not checked")
            )
            continue
        locks.append((node, env))

    for source_path, panel in panel_sources:
        pages = _panel_pages(panel)
        if not pages:
            continue
        page_ids = {pid for pid, _ in pages}
        start = pages[0][0]
        # (from, to, label, unlock-of-lock-node-id or None)
        edges: List[Tuple[str, str, str, Optional[str]]] = []
        for pid, buttons in pages:
            for button in buttons:
                target = button.get("pageFlipToId")
                if button.get("pageFlipEnabled") and target:
                    label = button.get("path") or "blank path"
                    edges.append((pid, str(target), f"local flip {label}", None))
        panel_locks = []
        for node, env in locks:
            prefix = f"LOCK{env['LOCK']}_"
            on = {
                suffix: {pid for pid, buttons in pages for b in buttons if b.get("path") == prefix + suffix}
                for suffix in ("BACK", "RELOCK")
            }
            keypads = {
                pid for pid, buttons in pages for b in buttons if re.fullmatch(re.escape(prefix) + r"K[1-9]", str(b.get("path") or ""))
            }
            if not keypads:
                continue
            panel_locks.append((node, env))
            called = env["RETURN_PAGE"]
            for pid in keypads:
                edges.append((pid, env["UNLOCK_PAGE"], f"{prefix}PIN unlock", str(node.get("id"))))
                if called:
                    edges.append((pid, called, f"{prefix}PIN lockout", None))
            if called:
                for pid in on["BACK"]:
                    edges.append((pid, called, f"{prefix}BACK page change", None))
            for pid in on["RELOCK"]:
                edges.append((pid, called or env["LOCK_PAGE"], f"{prefix}RELOCK page change", None))

        for node, env in panel_locks:
            protected = env["UNLOCK_PAGE"]
            where = f"{protected} (panel {Path(source_path).name})"
            if protected not in page_ids:
                findings.append(_finding("WARN", "lock-page-missing", node, tabs, f"UNLOCK_PAGE {where} is not a page of the panel"))
                continue
            came_from: Dict[str, Optional[Tuple[str, str]]] = {start: None}
            queue = [start]
            while queue:
                here = queue.pop(0)
                for frm, to, label, unlock_of in edges:
                    if frm == here and to not in came_from and unlock_of != str(node.get("id")):
                        came_from[to] = (here, label)
                        queue.append(to)
            if protected not in came_from:
                continue
            route: List[str] = []
            step: Optional[str] = protected
            while step is not None and came_from[step] is not None:
                prev, label = came_from[step]  # type: ignore[misc]
                route.append(f"{step} ({label})")
                step = prev
            route.append(f"{start} (start page)")
            findings.append(
                _finding(
                    "ERROR",
                    "lock-page-bypass",
                    node,
                    tabs,
                    f"UNLOCK_PAGE {where} opens without this keypad's PIN: {' -> '.join(reversed(route))} (ADR 0015)",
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


def _node_intrinsic_sig(node: Dict[str, Any]) -> Dict[str, Any]:
    ignored = {"id", "z", "x", "y", "g", "wires"}
    sig = {k: v for k, v in node.items() if k not in ignored}
    if node.get("type") == "function":
        sig["libs"] = node.get("libs") or []
        sig["outputs"] = 1 if node.get("outputs") is None else node.get("outputs")
        sig["initialize"] = node.get("initialize") or ""
        sig["finalize"] = node.get("finalize") or ""
        sig["noerr"] = node.get("noerr") or 0
        sig["timeout"] = node.get("timeout") or 0
    return sig


def _canonical_subflow_content(sf: Dict[str, Any], nodes: List[Dict[str, Any]]) -> str:
    sf_id = str(sf.get("id") or "")
    by_id = {n["id"]: n for n in nodes if isinstance(n.get("id"), str)}
    in_sources: Dict[str, List[int]] = defaultdict(list)
    for idx, port in enumerate(sf.get("in") or []):
        if not isinstance(port, dict):
            continue
        for wire in port.get("wires") or []:
            if isinstance(wire, dict) and isinstance(wire.get("id"), str):
                in_sources[wire["id"]].append(idx)

    out_sinks: Dict[str, List[Tuple[int, int]]] = defaultdict(list)
    for idx, port in enumerate(sf.get("out") or []):
        if not isinstance(port, dict):
            continue
        for wire in port.get("wires") or []:
            if isinstance(wire, dict) and isinstance(wire.get("id"), str):
                out_sinks[wire["id"]].append((idx, int(wire.get("port") or 0)))

    status_sinks: Dict[str, List[int]] = defaultdict(list)
    status_obj = sf.get("status")
    if isinstance(status_obj, dict):
        for wire in status_obj.get("wires") or []:
            if isinstance(wire, dict) and isinstance(wire.get("id"), str):
                status_sinks[wire["id"]].append(int(wire.get("port") or 0))

    labels: Dict[str, str] = {}
    preds: Dict[str, List[Tuple[str, int]]] = defaultdict(list)
    for nid, node in by_id.items():
        labels[nid] = json.dumps(
            {
                "sig": _node_intrinsic_sig(node),
                "in": sorted(in_sources[nid]),
                "out": sorted(out_sinks[nid]),
                "status": sorted(status_sinks[nid]),
            },
            sort_keys=True,
        )
        wires = node.get("wires")
        if isinstance(wires, list):
            for port_idx, port_targets in enumerate(wires):
                if isinstance(port_targets, list):
                    for target_id in port_targets:
                        if isinstance(target_id, str):
                            preds[target_id].append((nid, port_idx))

    for _ in range(len(by_id)):
        new_labels: Dict[str, str] = {}
        for nid, node in by_id.items():
            wires = node.get("wires") if isinstance(node.get("wires"), list) else []
            fwd = [
                sorted(labels.get(tid, str(tid)) for tid in port)
                for port in wires
                if isinstance(port, list)
            ]
            rev = sorted((p_idx, labels[pid]) for pid, p_idx in preds[nid] if pid in labels)
            new_labels[nid] = json.dumps([labels[nid], fwd, rev], sort_keys=True)
        if new_labels == labels:
            break
        labels = new_labels

    ordered_ids = sorted(by_id, key=lambda nid: (labels[nid], nid))
    id_map: Dict[str, str] = {nid: f"n{idx}" for idx, nid in enumerate(ordered_ids)}
    if sf_id:
        id_map[sf_id] = "SUBFLOW"

    canon_env = [
        {"name": e.get("name"), "type": e.get("type", ""), "value": e.get("value", "")}
        for e in (sf.get("env") or [])
        if isinstance(e, dict)
    ]
    canon_in = [
        sorted(
            id_map.get(w["id"], w["id"])
            for w in (port.get("wires") or [])
            if isinstance(w, dict) and isinstance(w.get("id"), str)
        )
        for port in (sf.get("in") or [])
        if isinstance(port, dict)
    ]
    canon_out = [
        sorted(
            [id_map.get(w["id"], w["id"]), int(w.get("port") or 0)]
            for w in (port.get("wires") or [])
            if isinstance(w, dict) and isinstance(w.get("id"), str)
        )
        for port in (sf.get("out") or [])
        if isinstance(port, dict)
    ]
    canon_status = (
        sorted(
            [id_map.get(w["id"], w["id"]), int(w.get("port") or 0)]
            for w in (status_obj.get("wires") or [])
            if isinstance(w, dict) and isinstance(w.get("id"), str)
        )
        if isinstance(status_obj, dict)
        else []
    )
    canon_nodes = []
    for nid in ordered_ids:
        node = by_id[nid]
        wires = node.get("wires") if isinstance(node.get("wires"), list) else []
        canon_wires = [
            sorted(id_map.get(tid, str(tid)) for tid in port)
            for port in wires
            if isinstance(port, list)
        ]
        canon_nodes.append({"id": id_map[nid], "sig": _node_intrinsic_sig(node), "wires": canon_wires})

    return json.dumps(
        {
            "env": canon_env,
            "in": canon_in,
            "out": canon_out,
            "status": canon_status,
            "nodes": canon_nodes,
        },
        sort_keys=True,
    )


def check_component_subflows(
    flow: List[Dict[str, Any]],
    components: Dict[str, Tuple[Dict[str, Any], List[Dict[str, Any]]]],
    tabs: Dict[str, str],
) -> List[Finding]:
    if not components:
        return []
    findings: List[Finding] = []
    nodes_by_z: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for node in flow:
        z = node.get("z")
        if isinstance(z, str) and z:
            nodes_by_z[z].append(node)

    for node in flow:
        if node.get("type") != "subflow":
            continue
        name = node.get("name")
        if not isinstance(name, str) or name not in components:
            continue
        lib_sf, lib_nodes = components[name]
        site_ver = str((node.get("meta") or {}).get("version") or "")
        lib_ver = str((lib_sf.get("meta") or {}).get("version") or "")
        if site_ver != lib_ver:
            findings.append(
                _finding(
                    "WARN",
                    "component-version-drift",
                    node,
                    tabs,
                    f"site uses {name} {site_ver or 'unknown'}, library has {lib_ver or 'unknown'}",
                )
            )
            continue
        site_id = str(node.get("id") or "")
        site_canon = _canonical_subflow_content(node, nodes_by_z.get(site_id, []))
        lib_canon = _canonical_subflow_content(lib_sf, lib_nodes)
        if site_canon != lib_canon:
            findings.append(
                _finding(
                    "ERROR",
                    "component-content-drift",
                    node,
                    tabs,
                    f"subflow '{name}' ({site_ver or 'unversioned'}) differs in functional content from library",
                )
            )
    return findings


def validate_flow(
    flow: List[Dict[str, Any]],
    panels: Optional[Dict[str, Dict[str, Any]]] = None,
    base_flow: Optional[List[Dict[str, Any]]] = None,
    components: Optional[Dict[str, Tuple[Dict[str, Any], List[Dict[str, Any]]]]] = None,
    driver: bool = False,
    panel_sources: Optional[Sequence[Tuple[str, Dict[str, Any]]]] = None,
    components_dir: Optional[Path] = None,
) -> List[Finding]:
    if components is None and DEFAULT_COMPONENTS_DIR.is_dir():
        components = _load_components(DEFAULT_COMPONENTS_DIR)
    tabs = _tab_map(flow)
    by_id = _index_nodes(flow)
    subflow_ids = {str(n["id"]) for n in flow if n.get("type") == "subflow" and isinstance(n.get("id"), str)}
    component_names = set(components) if components else set()
    component_subflow_ids = {
        str(n["id"])
        for n in flow
        if n.get("type") == "subflow"
        and isinstance(n.get("id"), str)
        and isinstance(n.get("name"), str)
        and n["name"] in component_names
    }
    display_only_keys, non_command_keys = _panel_button_roles(panel_sources)
    findings: List[Finding] = []
    findings.extend(check_duplicate_ids(flow, tabs))
    findings.extend(check_dangling_wires(flow, by_id, tabs))
    findings.extend(check_links(flow, by_id, tabs, driver=driver))
    findings.extend(check_no_group(flow, subflow_ids, tabs))
    findings.extend(check_group_overlap(flow, tabs))
    findings.extend(check_group_comments(flow, tabs))
    findings.extend(check_stacked_link_out(flow, tabs))
    findings.extend(check_function_nodes(flow, component_subflow_ids, tabs))
    findings.extend(check_ip_literals(flow, tabs))
    findings.extend(check_tcp_nodes(flow, tabs))
    findings.extend(check_ui_nodes(flow, tabs, display_only_keys=display_only_keys))
    if driver:
        findings.extend(check_driver_rules(flow, tabs))
    if components:
        findings.extend(check_component_subflows(flow, components, tabs))
    if components_dir is not None:
        findings.extend(check_large_component_specs(flow, components_dir, tabs))
    if panels:
        findings.extend(check_panels(flow, panels, tabs, non_command_keys=non_command_keys))
    if panel_sources:
        findings.extend(check_lock_gates(flow, panel_sources, tabs))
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


def _load_panel_sources(paths: Sequence[str]) -> List[Tuple[str, Dict[str, Any]]]:
    """The panel source beside each manifest (`<panel>.json` -> `<panel>.panel.json`), when there is one."""
    sources: List[Tuple[str, Dict[str, Any]]] = []
    for path_str in paths:
        path = Path(path_str)
        source = path.with_name(path.name[: -len(".json")] + ".panel.json") if path.name.endswith(".json") else None
        if source is None or path.name.endswith(".panel.json") or not source.is_file():
            continue
        data = _load_json(str(source))
        if not isinstance(data, dict):
            raise InputError(f"'{source}' must be a panel source object")
        sources.append((str(source), data))
    return sources


def _load_components(dir_path: Path) -> Dict[str, Tuple[Dict[str, Any], List[Dict[str, Any]]]]:
    components: Dict[str, Tuple[Dict[str, Any], List[Dict[str, Any]]]] = {}
    for path in sorted(dir_path.glob("*.json")):
        if path.name in {"package.json", "package-lock.json"}:
            continue
        data = _load_flow(str(path))
        subflows = [n for n in data if n.get("type") == "subflow"]
        if len(subflows) != 1:
            raise InputError(f"'{path}' must contain exactly one subflow definition")
        sf = subflows[0]
        sf_id = sf.get("id")
        sf_name = sf.get("name")
        if not isinstance(sf_id, str) or not sf_id or not isinstance(sf_name, str) or not sf_name:
            raise InputError(f"'{path}' subflow must have non-empty string 'id' and 'name'")
        if sf_name in components:
            raise InputError(f"duplicate component subflow name '{sf_name}' in '{path}'")
        internal = [n for n in data if n.get("z") == sf_id]
        components[sf_name] = (sf, internal)
    return components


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
        help="Touch panel manifest JSON file (repeat for several panels); a <panel>.panel.json beside it is also checked for Lock screen bypasses",
    )
    parser.add_argument("--base", metavar="OLD_EXPORT.json", help="Previous flow export for ID stability check")
    parser.add_argument(
        "--components",
        metavar="DIR",
        default=None,
        help="Component subflow library directory (default: components/ relative to repo root)",
    )
    parser.add_argument(
        "--driver",
        action="store_true",
        help="Validate a standalone control driver (allows unwired * State Changed link outs and public link ins, forbids touch panel nodes)",
    )
    parser.add_argument("--json", action="store_true", help="Output findings as JSON")
    args = parser.parse_args(argv)

    comp_dir = Path(args.components) if args.components is not None else DEFAULT_COMPONENTS_DIR
    try:
        flow = _load_flow(args.flow)
        panels = _load_panels(args.panel) if args.panel else None
        panel_sources = _load_panel_sources(args.panel)
        base_flow = _load_flow(args.base) if args.base else None
        if args.components is not None:
            if not comp_dir.is_dir():
                raise InputError(f"components directory '{args.components}' does not exist")
            components = _load_components(comp_dir)
        else:
            components = _load_components(comp_dir) if comp_dir.is_dir() else {}
    except InputError as exc:
        print(f"Input error: {exc}", file=sys.stderr)
        return 2

    is_library_component = comp_dir.is_dir() and Path(args.flow).resolve().parent == comp_dir.resolve()
    findings = validate_flow(
        flow,
        panels=panels,
        base_flow=base_flow,
        components=components,
        driver=args.driver,
        panel_sources=panel_sources,
        components_dir=comp_dir if is_library_component else None,
    )
    print(format_json(findings) if args.json else format_human(findings))
    return 1 if any(f.level == "ERROR" for f in findings) else 0


if __name__ == "__main__":
    sys.exit(main())
