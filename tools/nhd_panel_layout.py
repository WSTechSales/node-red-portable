#!/usr/bin/env python3
"""Reusable 10-inch (1280x800) WTP panel layout generator for NetworkHD + Lock Screen + Video Wall sites.

Produces a Synergy Touch Panel `.panel.json` (with blanked device credentials) preserving the base
panel's metadata (background, device UUID/tpID/presetCommandsTab, theme, network, etc.).

Usage:
  python3 tools/nhd_panel_layout.py --base BASE.panel.json --out OUT.panel.json \
      [--title "Lock demo"] [--subtitle "Enter the PIN to reach Routing"] [--no-videowall]
"""

from __future__ import annotations

import argparse
import copy
import json
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

CANVAS_WIDTH = 1280
CANVAS_HEIGHT = 800
FLOAT_EPSILON = 1e-9
CREDENTIAL_FIELDS = ("ip", "username", "password")


def to_safe_float(value: float) -> float:
    """Return a float with a tiny fractional offset so JS round-trips keep it a Dart double."""
    return float(round(value)) + FLOAT_EPSILON


def _argb(r: int, g: int, b: int, a: int = 255) -> int:
    return (a << 24) | (r << 16) | (g << 8) | b


def _color(name: str, r: int, g: int, b: int) -> Dict[str, Any]:
    return {"name": name, "value": _argb(r, g, b), "opacity": 100, "flag": 0}


WHITE = _color("White", 255, 255, 255)
SLATE_TEXT = _color("Slate300", 203, 213, 225)
DARK_NAVY = _color("DarkNavy", 15, 23, 42)
DARK_SLATE = _color("DarkSlate", 30, 41, 59)
SLATE_NAV = _color("SlateNav", 51, 65, 85)
TEAL_700 = _color("Teal700", 0, 121, 107)
TEAL_500 = _color("Teal500", 0, 150, 136)
EMERALD_600 = _color("Emerald600", 5, 150, 105)
RED_700 = _color("Red700", 183, 28, 28)


def _status(
    status_id: int,
    *,
    bg: Dict[str, Any],
    opacity: int = 100,
    text1: str = "",
    text1_size: int = 28,
    text1_color: Optional[Dict[str, Any]] = None,
    text2: str = "",
    text2_size: int = 18,
    text2_color: Optional[Dict[str, Any]] = None,
    disable: bool = False,
) -> Dict[str, Any]:
    return {
        "id": int(status_id),
        "disableComponent": bool(disable),
        "icon": None,
        "backgroundFill": dict(bg),
        "backgroundFillOpacity": int(opacity),
        "text1": text1,
        "text1FontSize": int(text1_size),
        "text1Color": dict(text1_color or WHITE),
        "text1Alignment": "center",
        "text2": text2,
        "text2FontSize": int(text2_size),
        "text2Color": dict(text2_color or SLATE_TEXT),
        "text2Alignment": "center",
    }


def _element(
    rect: Sequence[int],
    *,
    page_path: str,
    path: str,
    name: str,
    statuses: List[Dict[str, Any]],
    dynamic_text: bool = False,
    page_flip_to: str = "",
    show_pressed: bool = True,
) -> Dict[str, Any]:
    coords = [to_safe_float(v) for v in rect]
    return {
        "position": list(coords),
        "outRect": list(coords),
        "shape": "entire",
        "outShape": "normal",
        "button": {
            "device": None,
            "type": "setAndGet",
            "path": path,
            "pagePath": page_path,
            "name": name,
            "surname": "",
            "longPressInterval": 0,
            "allowingDynamicText": bool(dynamic_text),
            "pageFlipEnabled": bool(page_flip_to),
            "pageFlipToId": page_flip_to,
            "showPressedState": bool(show_pressed),
            "statuses": statuses,
        },
    }


def _page(component_id: str, name: str, elements: List[Dict[str, Any]]) -> Dict[str, Any]:
    return {
        "tab": {
            "name": name,
            "componentID": component_id,
        },
        "layout": {
            "elements": elements,
            "type": "custom",
            "gridColumnCount": 32,
            "gridRowCount": 32,
            "displayGrid": True,
            "snapToGrid": False,
            "canvasWidth": to_safe_float(CANVAS_WIDTH),
            "canvasHeight": to_safe_float(CANVAS_HEIGHT),
        },
        "background": None,
    }


def _relock_button(page_path: str) -> Dict[str, Any]:
    return _element(
        [24, 20, 214, 100],
        page_path=page_path,
        path="LOCK1_RELOCK",
        name="Lock",
        page_flip_to="P1",
        statuses=[
            _status(
                1,
                bg=SLATE_NAV,
                opacity=90,
                text1="Lock",
                text1_size=30,
                text2="",
                text2_size=18,
            )
        ],
    )


def _pager_statuses(arrow: str, page_text: str, arrow_size: int = 28) -> List[Dict[str, Any]]:
    return [
        _status(
            1,
            bg=SLATE_NAV,
            opacity=90,
            text1=arrow,
            text1_size=arrow_size,
            text2=page_text,
            text2_size=16,
            disable=False,
        ),
        _status(
            2,
            bg=DARK_NAVY,
            opacity=25,
            text1=arrow,
            text1_size=arrow_size,
            text2=page_text,
            text2_size=16,
            disable=True,
        ),
    ]


def _slot_statuses(
    label: str,
    *,
    active_bg: Dict[str, Any],
    text1_size: int = 32,
    text2_size: int = 20,
) -> List[Dict[str, Any]]:
    return [
        _status(
            1,
            bg=DARK_SLATE,
            opacity=88,
            text1=label,
            text1_size=text1_size,
            text2="",
            text2_size=text2_size,
            disable=False,
        ),
        _status(
            2,
            bg=active_bg,
            opacity=100,
            text1=label,
            text1_size=text1_size,
            text2="",
            text2_size=text2_size,
            disable=False,
        ),
        _status(
            3,
            bg=DARK_NAVY,
            opacity=15,
            text1="",
            text1_size=text1_size,
            text2="",
            text2_size=text2_size,
            disable=True,
        ),
    ]


def _build_home_page(title: str, subtitle: str) -> Dict[str, Any]:
    elements = [
        _element(
            [40, 48, 1240, 320],
            page_path="P1",
            path="",
            name="Title",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=DARK_NAVY,
                    opacity=75,
                    text1=title,
                    text1_size=52,
                    text2=subtitle,
                    text2_size=24,
                    disable=True,
                )
            ],
        ),
        _element(
            [380, 400, 900, 580],
            page_path="P1",
            path="",
            name="Routing",
            page_flip_to="P2",
            statuses=[
                _status(
                    1,
                    bg=TEAL_700,
                    opacity=100,
                    text1="Routing",
                    text1_size=40,
                    text2="PIN required",
                    text2_size=22,
                )
            ],
        ),
    ]
    return _page("P1", "Home", elements)


def _build_lock_page() -> Dict[str, Any]:
    elements: List[Dict[str, Any]] = [
        _element(
            [40, 24, 1240, 152],
            page_path="P2",
            path="LOCK1_PIN",
            name="PIN Display",
            dynamic_text=True,
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=DARK_NAVY,
                    opacity=88,
                    text1="Enter PIN",
                    text1_size=48,
                    text2="",
                    text2_size=20,
                    disable=True,
                ),
                _status(
                    2,
                    bg=RED_700,
                    opacity=90,
                    text1="Enter PIN",
                    text1_size=48,
                    text2="",
                    text2_size=20,
                    disable=True,
                ),
            ],
        )
    ]

    # 3x4 grid filling [40, 172, 1240, 776]: 386x136 keys, 21px h-gap, 20px v-gap.
    col_x = (40, 447, 854)
    col_w = 386
    row_y = (172, 328, 484, 640)
    row_h = 136

    digits: List[Tuple[int, int, str]] = [
        (0, 0, "1"), (0, 1, "2"), (0, 2, "3"),
        (1, 0, "4"), (1, 1, "5"), (1, 2, "6"),
        (2, 0, "7"), (2, 1, "8"), (2, 2, "9"),
    ]
    for row, col, digit in digits:
        x0, y0 = col_x[col], row_y[row]
        elements.append(
            _element(
                [x0, y0, x0 + col_w, y0 + row_h],
                page_path="P2",
                path=f"LOCK1_K{digit}",
                name=digit,
                statuses=[
                    _status(
                        1,
                        bg=DARK_SLATE,
                        opacity=90,
                        text1=digit,
                        text1_size=72,
                        text2="",
                        text2_size=18,
                    )
                ],
            )
        )

    # Row 4: Back | 0 | Delete
    y3 = row_y[3]
    elements.append(
        _element(
            [col_x[0], y3, col_x[0] + col_w, y3 + row_h],
            page_path="P2",
            path="LOCK1_BACK",
            name="Back",
            page_flip_to="P1",
            statuses=[
                _status(
                    1,
                    bg=SLATE_NAV,
                    opacity=92,
                    text1="Back",
                    text1_size=36,
                    text2="",
                    text2_size=18,
                )
            ],
        )
    )
    elements.append(
        _element(
            [col_x[1], y3, col_x[1] + col_w, y3 + row_h],
            page_path="P2",
            path="LOCK1_K0",
            name="0",
            statuses=[
                _status(
                    1,
                    bg=DARK_SLATE,
                    opacity=90,
                    text1="0",
                    text1_size=72,
                    text2="",
                    text2_size=18,
                )
            ],
        )
    )
    elements.append(
        _element(
            [col_x[2], y3, col_x[2] + col_w, y3 + row_h],
            page_path="P2",
            path="LOCK1_DEL",
            name="Delete",
            statuses=[
                _status(
                    1,
                    bg=TEAL_700,
                    opacity=85,
                    text1="Delete",
                    text1_size=36,
                    text2="Hold to clear",
                    text2_size=18,
                )
            ],
        )
    )
    return _page("P2", "Lock", elements)


def _build_routing_page(include_videowall: bool) -> Dict[str, Any]:
    elements: List[Dict[str, Any]] = [_relock_button("P3")]

    if include_videowall:
        elements.append(
            _element(
                [230, 20, 470, 100],
                page_path="P3",
                path="",
                name="Video Wall",
                page_flip_to="P4",
                statuses=[
                    _status(
                        1,
                        bg=TEAL_700,
                        opacity=95,
                        text1="Video Wall",
                        text1_size=30,
                        text2="",
                        text2_size=18,
                    )
                ],
            )
        )

    # Left column Inputs: x=24..394 (width 370), y=116..776
    elements.append(
        _element(
            [24, 116, 394, 180],
            page_path="P3",
            path="NHD_IN_UP",
            name="Inputs Up",
            dynamic_text=True,
            statuses=_pager_statuses("▲", "1/1", arrow_size=28),
        )
    )
    for idx in range(4):
        top = 192 + idx * (118 + 12)
        elements.append(
            _element(
                [24, top, 394, top + 118],
                page_path="P3",
                path=f"NHD_IN{idx + 1}",
                name=f"Input {idx + 1}",
                dynamic_text=True,
                statuses=_slot_statuses(
                    f"Input {idx + 1}",
                    active_bg=TEAL_500,
                    text1_size=32,
                    text2_size=20,
                ),
            )
        )
    elements.append(
        _element(
            [24, 712, 394, 776],
            page_path="P3",
            path="NHD_IN_DN",
            name="Inputs Down",
            dynamic_text=True,
            statuses=_pager_statuses("▼", "", arrow_size=28),
        )
    )

    # Right area Outputs: x=418..1256, y=116..776
    elements.append(
        _element(
            [418, 116, 494, 776],
            page_path="P3",
            path="NHD_OUT_PREV",
            name="Outputs Prev",
            dynamic_text=True,
            statuses=_pager_statuses("◀", "1/1", arrow_size=32),
        )
    )
    out_cols = (508, 844)
    out_rows = (116, 341, 566)
    out_num = 1
    for y0 in out_rows:
        for x0 in out_cols:
            elements.append(
                _element(
                    [x0, y0, x0 + 322, y0 + 210],
                    page_path="P3",
                    path=f"NHD_OUT{out_num}",
                    name=f"Output {out_num}",
                    dynamic_text=True,
                    statuses=_slot_statuses(
                        f"Output {out_num}",
                        active_bg=EMERALD_600,
                        text1_size=32,
                        text2_size=22,
                    ),
                )
            )
            out_num += 1
    elements.append(
        _element(
            [1180, 116, 1256, 776],
            page_path="P3",
            path="NHD_OUT_NEXT",
            name="Outputs Next",
            dynamic_text=True,
            statuses=_pager_statuses("▶", "1/1", arrow_size=32),
        )
    )

    return _page("P3", "Routing", elements)


def _build_videowall_page() -> Dict[str, Any]:
    elements: List[Dict[str, Any]] = [
        _relock_button("P4"),
        _element(
            [230, 20, 450, 100],
            page_path="P4",
            path="",
            name="Routing",
            page_flip_to="P3",
            statuses=[
                _status(
                    1,
                    bg=TEAL_700,
                    opacity=95,
                    text1="Routing",
                    text1_size=30,
                    text2="",
                    text2_size=18,
                )
            ],
        ),
        _element(
            [474, 20, 1256, 100],
            page_path="P4",
            path="NHD_VW_WALL",
            name="Video Wall Selector",
            dynamic_text=True,
            statuses=[
                _status(
                    1,
                    bg=SLATE_NAV,
                    opacity=92,
                    text1="Video Wall",
                    text1_size=30,
                    text2="Wall",
                    text2_size=18,
                    disable=False,
                ),
                _status(
                    2,
                    bg=DARK_NAVY,
                    opacity=75,
                    text1="Video Wall",
                    text1_size=30,
                    text2="Wall",
                    text2_size=18,
                    disable=True,
                ),
            ],
        ),
    ]

    columns = [
        (24, "NHD_VW_SC", "Scene", TEAL_700, 20),
        (442, "NHD_VW_IN", "Input", TEAL_500, 20),
        (860, "NHD_VW_LS", "Screen", EMERALD_600, 22),
    ]
    col_w = 396
    slot_ys = (192, 366, 540)
    slot_h = 160

    for x0, prefix, label, active_bg, text2_size in columns:
        x1 = x0 + col_w
        elements.append(
            _element(
                [x0, 116, x1, 180],
                page_path="P4",
                path=f"{prefix}_UP",
                name=f"{label}s Up",
                dynamic_text=True,
                statuses=_pager_statuses("▲", "1/1", arrow_size=28),
            )
        )
        for idx, y0 in enumerate(slot_ys, start=1):
            elements.append(
                _element(
                    [x0, y0, x1, y0 + slot_h],
                    page_path="P4",
                    path=f"{prefix}{idx}",
                    name=f"{label} {idx}",
                    dynamic_text=True,
                    statuses=_slot_statuses(
                        f"{label} {idx}",
                        active_bg=active_bg,
                        text1_size=32,
                        text2_size=text2_size,
                    ),
                )
            )
        elements.append(
            _element(
                [x0, 712, x1, 776],
                page_path="P4",
                path=f"{prefix}_DN",
                name=f"{label}s Down",
                dynamic_text=True,
                statuses=_pager_statuses("▼", "", arrow_size=28),
            )
        )

    return _page("P4", "Video Wall", elements)


def build_nhd_panel(
    base_panel: Dict[str, Any],
    *,
    title: str = "Lock demo",
    subtitle: str = "Enter the PIN to reach Routing",
    include_videowall: bool = True,
) -> Dict[str, Any]:
    """Build a 1280x800 NetworkHD + Lock Screen (+ optional Video Wall) panel from base_panel."""
    panel = copy.deepcopy(base_panel)
    device = panel.get("device")
    if isinstance(device, dict):
        for field in CREDENTIAL_FIELDS:
            device[field] = ""

    pages = [
        _build_home_page(title, subtitle),
        _build_lock_page(),
        _build_routing_page(include_videowall),
    ]
    if include_videowall:
        pages.append(_build_videowall_page())

    panel["pages"] = pages
    return panel


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a 1280x800 NHD + Lock Screen panel source JSON.")
    parser.add_argument("--base", type=Path, required=True, help="Base .panel.json to preserve metadata from")
    parser.add_argument("--out", type=Path, required=True, help="Output .panel.json path")
    parser.add_argument("--title", default="Lock demo", help="Home page title")
    parser.add_argument("--subtitle", default="Enter the PIN to reach Routing", help="Home page subtitle")
    parser.add_argument("--no-videowall", action="store_true", help="Omit P4 (Video Wall) and its nav button")
    args = parser.parse_args(argv)

    base_panel = json.loads(args.base.read_text(encoding="utf-8"))
    out_panel = build_nhd_panel(
        base_panel,
        title=args.title,
        subtitle=args.subtitle,
        include_videowall=not args.no_videowall,
    )
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(out_panel, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
