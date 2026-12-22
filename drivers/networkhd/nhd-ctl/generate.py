#!/usr/bin/env python3
"""Deterministic single-tab generator for the NHD-CTL-PROv2 Control driver.

Reads the core infrastructure from drivers/networkhd/nhd-ctl/nhd-ctl.json (Watchdog,
Discovery, Problems, Polling, Connection, Reply Parser, State Changes, and the
NHD Commands builders) and places cleanly laid-out test control groups for the
exact requested matrix size (--inputs N --outputs M --usb U) on the same
NHD-CTL-PROv2 Control tab.

Usage:
  python3 drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 5 --usb 0 --out /tmp/nhd-2x5.json
  python3 drivers/networkhd/nhd-ctl/generate.py --inputs 2 --outputs 2 --usb 1 --out drivers/networkhd/nhd-ctl/nhd-ctl.json
"""

from __future__ import annotations

import argparse
import copy
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

SCRIPT_DIR = Path(__file__).resolve().parent
BASE_DRIVER = SCRIPT_DIR / "nhd-ctl.json"

VW_TEST_GROUP = "NHD Video Wall (test)"

CORE_GROUP_NAMES = {
    "NHD Commands (by number)",
    "NHD Reboot Commands",
    "NHD Video Wall Commands (by name)",
    "NHD IR, Serial and CEC Commands",
    VW_TEST_GROUP,
    "NHD Discovery (config get name)",
    "NHD Problems",
    "NHD Polling (re-sync)",
    "NHD-CTL-PROv2 Connection (${NHD_IP}:23)",
    "NHD Reply Parser -> global.nhd",
    "NHD State Changes (feedback out)",
}


def _strip_generated_and_old_injects(flow: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], Dict[str, Any], int]:
    """Keep subflows, tab, and the core groups (removing generated groups and old command-group injects).

    Returns (kept_nodes, tab, insert_at) where insert_at is the index in kept_nodes of the
    first removed node (or len(kept_nodes) when nothing was removed), so regenerated nodes
    return to the same position in the array.
    """
    tab = next(n for n in flow if n.get("type") == "tab")
    tid = tab["id"]

    core_group_ids = {
        n["id"]
        for n in flow
        if n.get("type") == "group" and n.get("z") == tid and n.get("name") in CORE_GROUP_NAMES
    }
    cmd_group_id = next(
        n["id"]
        for n in flow
        if n.get("type") == "group" and n.get("z") == tid and n.get("name") == "NHD Commands (by number)"
    )

    drop_ids = set()
    for n in flow:
        if n.get("z") != tid:
            continue
        if n.get("type") == "group" and n["id"] not in core_group_ids:
            drop_ids.add(n["id"])
        elif n.get("g") and n["g"] not in core_group_ids:
            drop_ids.add(n["id"])
        elif n.get("g") == cmd_group_id and n.get("type") in {"inject", "link out"}:
            # Keep -> NHD Telnet and -> NHD Problems Changed inside NHD Commands (by number)
            if n.get("type") == "inject" or n.get("name") == "-> NHD: Video source switch input":
                drop_ids.add(n["id"])

    kept: List[Dict[str, Any]] = []
    insert_at: Optional[int] = None
    for n in flow:
        if n["id"] in drop_ids:
            if insert_at is None:
                insert_at = len(kept)
            continue
        c = copy.deepcopy(n)
        if c.get("type") == "group" and isinstance(c.get("nodes"), list):
            c["nodes"] = [m for m in c["nodes"] if m not in drop_ids]
        kept.append(c)

    if insert_at is None:
        insert_at = len(kept)
    return kept, next(n for n in kept if n.get("type") == "tab"), insert_at


def generate_driver(
    inputs: int,
    outputs: int,
    usb: int,
    ip: Optional[str] = None,
    debug_raw: Optional[bool] = None,
    base_path: Path = BASE_DRIVER,
) -> List[Dict[str, Any]]:
    if inputs < 1 or outputs < 1 or usb < 0:
        raise ValueError("inputs >= 1, outputs >= 1, usb >= 0 required")

    raw = json.loads(base_path.read_text(encoding="utf-8"))
    flow, tab, insert_at = _strip_generated_and_old_injects(raw)
    tid = tab["id"]
    by_id = {n["id"]: n for n in flow}

    # Update tab env vars
    env_updates: Dict[str, Any] = {
        "NHD_INPUTS": str(inputs),
        "NHD_OUTPUTS": str(outputs),
    }
    if ip is not None:
        env_updates["NHD_IP"] = ip
    if debug_raw is not None:
        env_updates["DEBUG_RAW"] = debug_raw
    for e in tab.get("env", []):
        if e.get("name") in env_updates:
            e["value"] = env_updates[e["name"]]

    # Locate command link-in IDs on the core NHD Commands (by number) group
    link_in: Dict[str, str] = {
        n["name"]: n["id"]
        for n in flow
        if n.get("z") == tid and n.get("type") == "link in"
    }

    # Compact NHD Commands (by number) vertical height since its old test injects moved to generated groups
    cmd_grp = next(n for n in flow if n.get("type") == "group" and n.get("name") == "NHD Commands (by number)")
    cmd_members = [n for n in flow if n.get("g") == cmd_grp["id"] and "y" in n]
    cmd_min_y = min(n["y"] for n in cmd_members)
    cmd_max_y = max(n["y"] for n in cmd_members)
    cmd_grp["y"] = cmd_min_y - 30
    cmd_grp["h"] = (cmd_max_y - cmd_min_y) + 80

    # The fixed Video Wall test group is not sized by the matrix; it is placed below the generated rows.
    vw_grp = next(n for n in flow if n.get("type") == "group" and n.get("name") == VW_TEST_GROUP)
    vw_members = {n["id"] for n in flow if n.get("g") == vw_grp["id"]} | {vw_grp["id"]}

    # Measure top of existing core groups so we can shift all of them cleanly below our generated controls
    core_groups = [n for n in flow if n.get("type") == "group" and n.get("z") == tid and n["id"] != vw_grp["id"]]
    core_top = min(g["y"] for g in core_groups)

    # ID allocator for generated nodes (deterministic prefix drv_nhd_gen_)
    gen_idx = 1

    def gid() -> str:
        nonlocal gen_idx
        s = f"drv_nhd_gen_{gen_idx:04d}"
        gen_idx += 1
        return s

    gen_nodes: List[Dict[str, Any]] = []

    def add_group(name: str, comment: str, x: int, y: int, w: int, h: int, fill: str, stroke: str) -> Dict[str, Any]:
        grpid = gid()
        cmtid = gid()
        grp = {
            "id": grpid,
            "type": "group",
            "z": tid,
            "name": name,
            "style": {"stroke": stroke, "fill": fill, "fill-opacity": "0.5", "label": True, "color": "#000000"},
            "nodes": [cmtid],
            "x": x,
            "y": y,
            "w": w,
            "h": h,
        }
        cmt = {
            "id": cmtid,
            "type": "comment",
            "z": tid,
            "g": grpid,
            "name": comment,
            "info": "",
            "x": x + 220,
            "y": y + 40,
            "wires": [],
        }
        gen_nodes.extend([grp, cmt])
        return grp

    def add_link_out(grp: Dict[str, Any], target_name: str, x: int, y: int) -> str:
        lid = gid()
        node = {
            "id": lid,
            "type": "link out",
            "z": tid,
            "g": grp["id"],
            "name": f"-> {target_name}",
            "mode": "link",
            "links": [link_in[target_name]],
            "x": x,
            "y": y,
            "wires": [],
        }
        grp["nodes"].append(lid)
        gen_nodes.append(node)
        return lid

    def add_inject(grp: Dict[str, Any], name: str, props: List[Dict[str, Any]], x: int, y: int, target_id: str) -> str:
        iid = gid()
        node = {
            "id": iid,
            "type": "inject",
            "z": tid,
            "g": grp["id"],
            "name": name,
            "props": props,
            "repeat": "",
            "crontab": "",
            "once": False,
            "onceDelay": 0.1,
            "topic": "",
            "x": x,
            "y": y,
            "wires": [[target_id]],
        }
        grp["nodes"].append(iid)
        gen_nodes.append(node)
        return iid

    all_outs_json = json.dumps(list(range(1, outputs + 1)))
    left_x = 40
    col_step = 210
    row_step = 50
    gap = 40
    top_y = 20

    # --- Row 1 Left: All-Media Routing (IN1..N -> OUT1..M + Clear + All) ---
    route_cols = inputs + 1  # IN1..INn + Clear
    route_rows = outputs + 1  # OUT1..OUTm + All
    route_w = max(620, 120 + route_cols * col_step + 110)
    route_h = max(210, 90 + (route_rows - 1) * row_step + 50)
    g_route = add_group(
        f"NHD Routing ({inputs}x{outputs})",
        f"Route IN1..IN{inputs} (all streams) or clear OUT1..OUT{outputs}",
        left_x,
        top_y,
        route_w,
        route_h,
        "#d1e7dd",
        "#198754",
    )
    lo_r = add_link_out(g_route, "NHD: Route input → output", left_x + route_w - 50, top_y + 100)
    lo_c = add_link_out(g_route, "NHD: Clear output", left_x + route_w - 50, top_y + 160)
    for o in range(1, outputs + 1):
        y = top_y + 90 + (o - 1) * row_step
        for i in range(1, inputs + 1):
            x = left_x + 110 + (i - 1) * col_step
            add_inject(
                g_route,
                f"Route IN{i} → OUT{o}",
                [{"p": "input", "v": str(i), "vt": "num"}, {"p": "output", "v": str(o), "vt": "num"}],
                x,
                y,
                lo_r,
            )
        add_inject(
            g_route,
            f"Clear OUT{o}",
            [{"p": "output", "v": str(o), "vt": "num"}],
            left_x + 110 + inputs * col_step,
            y,
            lo_c,
        )
    y_all = top_y + 90 + outputs * row_step
    for i in range(1, inputs + 1):
        add_inject(
            g_route,
            f"Route IN{i} → All",
            [{"p": "input", "v": str(i), "vt": "num"}, {"p": "output", "v": all_outs_json, "vt": "json"}],
            left_x + 110 + (i - 1) * col_step,
            y_all,
            lo_r,
        )
    add_inject(
        g_route,
        "Clear All Outputs",
        [{"p": "output", "v": all_outs_json, "vt": "json"}],
        left_x + 110 + inputs * col_step,
        y_all,
        lo_c,
    )

    # --- Row 1 Right: Audio Breakaway (IN1..N -> OUT1..M + Clear) ---
    aud_x = left_x + route_w + gap
    aud_w = route_w
    aud_h = route_h
    g_aud = add_group(
        f"NHD Audio Breakaway ({inputs}x{outputs})",
        f"Route or clear audio stream independently on OUT1..OUT{outputs}",
        aud_x,
        top_y,
        aud_w,
        aud_h,
        "#cfe2ff",
        "#0d6efd",
    )
    lo_ar = add_link_out(g_aud, "NHD: Route input → output", aud_x + aud_w - 50, top_y + 100)
    lo_ac = add_link_out(g_aud, "NHD: Clear output", aud_x + aud_w - 50, top_y + 160)
    for o in range(1, outputs + 1):
        y = top_y + 90 + (o - 1) * row_step
        for i in range(1, inputs + 1):
            x = aud_x + 110 + (i - 1) * col_step
            add_inject(
                g_aud,
                f"Route Audio IN{i} → OUT{o}",
                [
                    {"p": "input", "v": str(i), "vt": "num"},
                    {"p": "output", "v": str(o), "vt": "num"},
                    {"p": "stream", "v": "audio", "vt": "str"},
                ],
                x,
                y,
                lo_ar,
            )
        add_inject(
            g_aud,
            f"Clear Audio OUT{o}",
            [{"p": "output", "v": str(o), "vt": "num"}, {"p": "stream", "v": "audio", "vt": "str"}],
            aud_x + 110 + inputs * col_step,
            y,
            lo_ac,
        )
    add_inject(
        g_aud,
        "Clear Audio All",
        [{"p": "output", "v": all_outs_json, "vt": "json"}, {"p": "stream", "v": "audio", "vt": "str"}],
        aud_x + 110 + inputs * col_step,
        y_all,
        lo_ac,
    )

    # --- Row 2 Left: Display Power (Sink Power & CEC for OUT1..M + All) ---
    row2_y = top_y + route_h + gap
    pwr_w = 1000
    pwr_h = max(270, 90 + outputs * row_step + 50)
    g_pwr = add_group(
        f"NHD Display Power (OUT1..OUT{outputs})",
        "Control HDMI sink power and CEC power per output or all outputs",
        left_x,
        row2_y,
        pwr_w,
        pwr_h,
        "#e2e3e5",
        "#6c757d",
    )
    lo_sink = add_link_out(g_pwr, "NHD: Sink power output", left_x + pwr_w - 50, row2_y + 100)
    lo_cec_on = add_link_out(g_pwr, "NHD: Display on output", left_x + pwr_w - 50, row2_y + 160)
    lo_cec_off = add_link_out(g_pwr, "NHD: Display standby output", left_x + pwr_w - 50, row2_y + 220)
    for o in range(1, outputs + 1):
        y = row2_y + 90 + (o - 1) * row_step
        add_inject(g_pwr, f"Sink power on OUT{o}", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "power", "v": "on", "vt": "str"}], left_x + 120, y, lo_sink)
        add_inject(g_pwr, f"Sink power off OUT{o}", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "power", "v": "off", "vt": "str"}], left_x + 330, y, lo_sink)
        add_inject(g_pwr, f"Display on OUT{o}", [{"p": "output", "v": str(o), "vt": "num"}], left_x + 540, y, lo_cec_on)
        add_inject(g_pwr, f"Display standby OUT{o}", [{"p": "output", "v": str(o), "vt": "num"}], left_x + 750, y, lo_cec_off)
    y_pwr_all = row2_y + 90 + outputs * row_step
    add_inject(g_pwr, "Sink power on All", [{"p": "output", "v": all_outs_json, "vt": "json"}, {"p": "power", "v": "on", "vt": "str"}], left_x + 120, y_pwr_all, lo_sink)
    add_inject(g_pwr, "Sink power off All", [{"p": "output", "v": all_outs_json, "vt": "json"}, {"p": "power", "v": "off", "vt": "str"}], left_x + 330, y_pwr_all, lo_sink)
    add_inject(g_pwr, "Display on All", [{"p": "output", "v": all_outs_json, "vt": "json"}], left_x + 540, y_pwr_all, lo_cec_on)
    add_inject(g_pwr, "Display standby All", [{"p": "output", "v": all_outs_json, "vt": "json"}], left_x + 750, y_pwr_all, lo_cec_off)

    # --- Row 2 Right: Analog Audio Volume & Mute (OUT1..M) ---
    vol_x = left_x + pwr_w + gap
    vol_w = 960
    vol_h = max(180, 90 + (outputs - 1) * row_step + 50)
    g_vol = add_group(
        f"NHD Analog Audio (OUT1..OUT{outputs})",
        "Step analog audio volume or mute/unmute each decoder",
        vol_x,
        row2_y,
        vol_w,
        vol_h,
        "#cfe2ff",
        "#0d6efd",
    )
    lo_vol = add_link_out(g_vol, "NHD: Analog volume output", vol_x + vol_w - 50, row2_y + 110)
    for o in range(1, outputs + 1):
        y = row2_y + 90 + (o - 1) * row_step
        add_inject(g_vol, f"OUT{o} Analog Vol Up", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "action", "v": "up", "vt": "str"}], vol_x + 120, y, lo_vol)
        add_inject(g_vol, f"OUT{o} Analog Vol Down", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "action", "v": "down", "vt": "str"}], vol_x + 320, y, lo_vol)
        add_inject(g_vol, f"OUT{o} Analog Mute", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "action", "v": "mute", "vt": "str"}], vol_x + 520, y, lo_vol)
        add_inject(g_vol, f"OUT{o} Analog Unmute", [{"p": "output", "v": str(o), "vt": "num"}, {"p": "action", "v": "unmute", "vt": "str"}], vol_x + 720, y, lo_vol)

    # --- Row 3 Left: TX Input Port Switch (IN1..N) ---
    row3_y = row2_y + max(pwr_h, vol_h) + gap
    tx_w = 560
    tx_h = max(160, 90 + (inputs - 1) * row_step + 50)
    g_tx = add_group(
        f"NHD TX Port Switch (IN1..IN{inputs})",
        "Switch HDMI / USB-C input port on NHD-510-TX encoders",
        left_x,
        row3_y,
        tx_w,
        tx_h,
        "#fff3cd",
        "#ffc107",
    )
    lo_vsw = add_link_out(g_tx, "NHD: Video source switch input", left_x + tx_w - 50, row3_y + 100)
    for i in range(1, inputs + 1):
        y = row3_y + 90 + (i - 1) * row_step
        add_inject(g_tx, f"IN{i} use HDMI", [{"p": "input", "v": str(i), "vt": "num"}, {"p": "source", "v": "hdmi", "vt": "str"}], left_x + 120, y, lo_vsw)
        add_inject(g_tx, f"IN{i} use USB-C", [{"p": "input", "v": str(i), "vt": "num"}, {"p": "source", "v": "usb-c", "vt": "str"}], left_x + 330, y, lo_vsw)

    # --- Row 3 Right: USB Routing (only when usb > 0) ---
    row3_h = tx_h
    if usb > 0:
        usb_x = left_x + tx_w + gap
        usb_w = max(620, 120 + (inputs + 1) * col_step + 110)
        usb_h = max(210, 90 + (usb - 1) * row_step + 50)
        row3_h = max(row3_h, usb_h)
        g_usb = add_group(
            f"NHD USB Routing (USB1..USB{usb})",
            f"Pair USB1..USB{usb} with IN1..IN{inputs} or clear USB route",
            usb_x,
            row3_y,
            usb_w,
            usb_h,
            "#d1e7dd",
            "#198754",
        )
        lo_ur = add_link_out(g_usb, "NHD: USB n → input", usb_x + usb_w - 50, row3_y + 100)
        lo_uc = add_link_out(g_usb, "NHD: Clear USB n", usb_x + usb_w - 50, row3_y + 160)
        for u in range(1, usb + 1):
            y = row3_y + 90 + (u - 1) * row_step
            for i in range(1, inputs + 1):
                x = usb_x + 110 + (i - 1) * col_step
                add_inject(g_usb, f"USB{u} → IN{i}", [{"p": "usb", "v": str(u), "vt": "num"}, {"p": "input", "v": str(i), "vt": "num"}], x, y, lo_ur)
            add_inject(g_usb, f"Clear USB{u}", [{"p": "usb", "v": str(u), "vt": "num"}], usb_x + 110 + inputs * col_step, y, lo_uc)

    # --- Row 4 Left: Video Wall test controls (fixed size, moved as a block) ---
    row4_y = row3_y + row3_h + gap
    vw_dx, vw_dy = left_x - vw_grp["x"], row4_y - vw_grp["y"]
    for n in flow:
        if n["id"] in vw_members and isinstance(n.get("y"), (int, float)):
            n["x"] += vw_dx
            n["y"] += vw_dy

    # Shift all other core groups and their member nodes cleanly below Row 4
    desired_core_top = row4_y + vw_grp["h"] + gap
    delta_y = desired_core_top - core_top
    for n in flow:
        if n["id"] in vw_members:
            continue
        if n.get("z") == tid and "y" in n and isinstance(n["y"], (int, float)):
            n["y"] += delta_y

    return flow[:insert_at] + gen_nodes + flow[insert_at:]


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate a single-tab NHD-CTL-PROv2 Control driver for a matrix size.")
    parser.add_argument("--inputs", type=int, default=2, help="Number of TX inputs (default: 2)")
    parser.add_argument("--outputs", type=int, default=2, help="Number of RX outputs (default: 2)")
    parser.add_argument("--usb", type=int, default=1, help="Number of USB endpoints (default: 1; 0 omits USB group)")
    parser.add_argument("--ip", type=str, default=None, help="Optional NHD_IP override")
    parser.add_argument("--debug-raw", action="store_true", help="Set DEBUG_RAW to true")
    parser.add_argument("--out", type=Path, required=True, help="Output flow JSON path")
    args = parser.parse_args()

    out_flow = generate_driver(
        inputs=args.inputs,
        outputs=args.outputs,
        usb=args.usb,
        ip=args.ip,
        debug_raw=True if args.debug_raw else None,
    )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(out_flow, indent=4, ensure_ascii=True) + "\n", encoding="utf-8")
    print(f"Generated {args.out} ({args.inputs}x{args.outputs}, usb={args.usb}, {len(out_flow)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
