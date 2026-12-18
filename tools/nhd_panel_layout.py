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
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

CANVAS_WIDTH = 1280
CANVAS_HEIGHT = 800
FLOAT_EPSILON = 1e-9
CREDENTIAL_FIELDS = ("ip", "username", "password")

# Safe content frame for wyrestorm-dark.jpg (clears left vertical rail/emblem and bottom-right watermark).
SAFE_LEFT = 92
SAFE_TOP = 24
SAFE_RIGHT = 1244
SAFE_BOTTOM = 732

ICONS_DIR = Path(__file__).resolve().parent.parent / "assets" / "panel-icons"


def to_safe_float(value: float) -> float:
    """Return a float with a tiny fractional offset so JS round-trips keep it a Dart double."""
    return float(round(value)) + FLOAT_EPSILON


_f = to_safe_float


def _argb(r: int, g: int, b: int, a: int = 255) -> int:
    return (a << 24) | (r << 16) | (g << 8) | b


def _color(name: str, r: int, g: int, b: int) -> Dict[str, Any]:
    return {"name": name, "value": _argb(r, g, b), "opacity": 100, "flag": 0}


# Official WyreStorm Support Hub (--ws-*) color palette.
WS_SURFACE_DARK = _color("WsSurfaceDark", 0x16, 0x18, 0x1C)        # #16181c
WS_SURFACE_ELEVATED = _color("WsSurfaceElevated", 0x20, 0x23, 0x2A)  # #20232a
WS_SURFACE_ACTION = _color("WsSurfaceAction", 0x36, 0x3E, 0x4B)    # #363e4b
WS_TEAL_DEEP = _color("WsTealDeep", 0x0B, 0x35, 0x30)              # #0b3530
WS_TEAL_ACTION = _color("WsTealAction", 0x20, 0x66, 0x5A)          # #20665a
WS_MINT = _color("WsMint", 0x2D, 0xFF, 0xD8)                       # #2dffd8
WS_TEXT_WHITE = _color("WsTextWhite", 0xFF, 0xFF, 0xFF)            # #ffffff
WS_TEXT_PRIMARY = _color("WsTextPrimary", 0xE3, 0xE3, 0xE3)        # #e3e3e3
WS_TEXT_SUBTLE = _color("WsTextSubtle", 0xD0, 0xD7, 0xE2)          # #d0d7e2
WS_TEXT_SECONDARY = _color("WsTextSecondary", 0xC8, 0xD0, 0xDA)    # #c8d0da
WS_TEXT_DISABLED = _color("WsTextDisabled", 0x9E, 0xA8, 0xB6)      # #9ea8b6
WS_ERROR_BG = _color("WsErrorBg", 0x3B, 0x16, 0x1A)                # #3b161a
WS_ERROR_FG = _color("WsErrorFg", 0xFF, 0x6B, 0x6B)                # #ff6b6b


@lru_cache(maxsize=None)
def _load_svg_xml(name: str) -> str:
    svg_path = ICONS_DIR / f"{name}.svg"
    return svg_path.read_text(encoding="utf-8").strip()


def _icon(name: str, color: Dict[str, Any], size: int = 28) -> Dict[str, Any]:
    return {
        "type": "svg",
        "name": name,
        "xml": _load_svg_xml(name),
        "color": int(color["value"]),
        "width": _f(size),
        "height": _f(size),
    }


def _status(
    status_id: int,
    *,
    bg: Dict[str, Any],
    opacity: int = 100,
    icon: Optional[Dict[str, Any]] = None,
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
        "icon": dict(icon) if icon is not None else None,
        "backgroundFill": dict(bg),
        "backgroundFillOpacity": int(opacity),
        "text1": text1,
        "text1FontSize": int(text1_size),
        "text1Color": dict(text1_color or WS_TEXT_PRIMARY),
        "text1Alignment": "center",
        "text2": text2,
        "text2FontSize": int(text2_size),
        "text2Color": dict(text2_color or WS_TEXT_SECONDARY),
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
    coords = [_f(v) for v in rect]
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
            "canvasWidth": _f(CANVAS_WIDTH),
            "canvasHeight": _f(CANVAS_HEIGHT),
        },
        "background": None,
    }


def _pager_statuses(
    icon_name: str,
    page_text: str,
    *,
    icon_size: int = 24,
) -> List[Dict[str, Any]]:
    return [
        _status(
            1,
            bg=WS_SURFACE_ELEVATED,
            opacity=88,
            icon=_icon(icon_name, WS_TEXT_SECONDARY, icon_size),
            text1="",
            text1_size=24,
            text1_color=WS_TEXT_PRIMARY,
            text2=page_text,
            text2_size=16,
            text2_color=WS_TEXT_SECONDARY,
            disable=False,
        ),
        _status(
            2,
            bg=WS_SURFACE_DARK,
            opacity=45,
            icon=_icon(icon_name, WS_TEXT_DISABLED, icon_size),
            text1="",
            text1_size=24,
            text1_color=WS_TEXT_DISABLED,
            text2=page_text,
            text2_size=16,
            text2_color=WS_TEXT_DISABLED,
            disable=True,
        ),
    ]


def _slot_statuses(
    label: str,
    *,
    icon_name: str,
    icon_size: int = 28,
    text1_size: int = 28,
    text2_size: int = 18,
) -> List[Dict[str, Any]]:
    return [
        _status(
            1,
            bg=WS_SURFACE_DARK,
            opacity=90,
            icon=_icon(icon_name, WS_TEXT_PRIMARY, icon_size),
            text1=label,
            text1_size=text1_size,
            text1_color=WS_TEXT_PRIMARY,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_SECONDARY,
            disable=False,
        ),
        _status(
            2,
            bg=WS_TEAL_DEEP,
            opacity=95,
            icon=_icon(icon_name, WS_MINT, icon_size),
            text1=label,
            text1_size=text1_size,
            text1_color=WS_MINT,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_PRIMARY,
            disable=False,
        ),
        _status(
            3,
            bg=WS_SURFACE_DARK,
            opacity=12,
            icon=None,
            text1="",
            text1_size=text1_size,
            text1_color=WS_TEXT_DISABLED,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_DISABLED,
            disable=True,
        ),
    ]


def _build_home_page(title: str, subtitle: str) -> Dict[str, Any]:
    elements = [
        _element(
            [SAFE_LEFT, 48, SAFE_RIGHT, 320],
            page_path="P1",
            path="P1_TITLE",
            name="Title",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_DARK,
                    opacity=80,
                    icon=None,
                    text1=title,
                    text1_size=52,
                    text1_color=WS_TEXT_PRIMARY,
                    text2=subtitle,
                    text2_size=24,
                    text2_color=WS_TEXT_SECONDARY,
                    disable=True,
                )
            ],
        ),
        _element(
            [416, 400, 920, 580],
            page_path="P1",
            path="LOCK1_OPEN",
            name="Routing",
            page_flip_to="P2",
            statuses=[
                _status(
                    1,
                    bg=WS_MINT,
                    opacity=100,
                    icon=_icon("btn-lock", WS_SURFACE_DARK, 36),
                    text1="Routing",
                    text1_size=40,
                    text1_color=WS_SURFACE_DARK,
                    text2="Tap to open",
                    text2_size=22,
                    text2_color=WS_SURFACE_DARK,
                )
            ],
        ),
    ]
    return _page("P1", "Home", elements)


def _build_lock_page() -> Dict[str, Any]:
    elements: List[Dict[str, Any]] = [
        _element(
            [SAFE_LEFT, SAFE_TOP, SAFE_RIGHT, 140],
            page_path="P2",
            path="LOCK1_PIN",
            name="PIN Display",
            dynamic_text=True,
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_DARK,
                    opacity=90,
                    icon=_icon("btn-lock", WS_MINT, 32),
                    text1="Enter PIN",
                    text1_size=44,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="",
                    text2_size=20,
                    text2_color=WS_TEXT_SECONDARY,
                    disable=True,
                ),
                _status(
                    2,
                    bg=WS_ERROR_BG,
                    opacity=95,
                    icon=_icon("btn-lock", WS_ERROR_FG, 32),
                    text1="Enter PIN",
                    text1_size=44,
                    text1_color=WS_ERROR_FG,
                    text2="",
                    text2_size=20,
                    text2_color=WS_ERROR_FG,
                    disable=True,
                ),
            ],
        )
    ]

    # 3x4 keypad filling [92, 158, 1244, 732]: 372x130 keys, 18px h-gap, 18px v-gap.
    col_x = (92, 482, 872)
    col_w = 372
    row_y = (158, 306, 454, 602)
    row_h = 130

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
                        bg=WS_SURFACE_DARK,
                        opacity=90,
                        icon=None,
                        text1=digit,
                        text1_size=68,
                        text1_color=WS_TEXT_PRIMARY,
                        text2="",
                        text2_size=18,
                        text2_color=WS_TEXT_SECONDARY,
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
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-left-arrow", WS_TEXT_SECONDARY, 28),
                    text1="Back",
                    text1_size=34,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="",
                    text2_size=18,
                    text2_color=WS_TEXT_SECONDARY,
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
                    bg=WS_SURFACE_DARK,
                    opacity=90,
                    icon=None,
                    text1="0",
                    text1_size=68,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="",
                    text2_size=18,
                    text2_color=WS_TEXT_SECONDARY,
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
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-backspace", WS_TEXT_PRIMARY, 30),
                    text1="Delete",
                    text1_size=34,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="Hold to clear",
                    text2_size=18,
                    text2_color=WS_TEXT_SECONDARY,
                )
            ],
        )
    )
    return _page("P2", "Lock", elements)


def _build_displays_page(include_videowall: bool) -> Dict[str, Any]:
    # Top bar: y=24..108 (height 84).
    elements: List[Dict[str, Any]] = [
        _element(
            [92, 24, 292, 108],
            page_path="P3",
            path="NHD_BACK",
            name="Back",
            page_flip_to="" if include_videowall else "P1",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ACTION,
                    opacity=98,
                    icon=_icon("btn-left-arrow", WS_TEXT_WHITE, 24),
                    text1="Back",
                    text1_size=24,
                    text1_color=WS_TEXT_WHITE,
                    text2="Hold to lock",
                    text2_size=15,
                    text2_color=WS_TEXT_SUBTLE,
                )
            ],
        ),
        _element(
            [314, 24, 768 if include_videowall else SAFE_RIGHT, 108],
            page_path="P3",
            path="P3_MODE_DISP",
            name="Displays",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_MINT,
                    opacity=100,
                    icon=_icon("btn-all-display", WS_SURFACE_DARK, 26),
                    text1="Displays",
                    text1_size=26,
                    text1_color=WS_SURFACE_DARK,
                    text2="",
                    text2_size=16,
                    text2_color=WS_SURFACE_DARK,
                    disable=True,
                )
            ],
        ),
    ]

    if include_videowall:
        elements.append(
            _element(
                [790, 24, SAFE_RIGHT, 108],
                page_path="P3",
                path="P3_MODE_VW",
                name="Video Wall",
                page_flip_to="P4",
                statuses=[
                    _status(
                        1,
                        bg=WS_SURFACE_ELEVATED,
                        opacity=88,
                        icon=_icon("btn-multiview", WS_TEXT_SECONDARY, 26),
                        text1="Video Wall",
                        text1_size=26,
                        text1_color=WS_TEXT_PRIMARY,
                        text2="",
                        text2_size=16,
                        text2_color=WS_TEXT_SECONDARY,
                    )
                ],
            )
        )

    # Left column Inputs: x=92..424 (width 332), y=124..732 (height 608).
    elements.append(
        _element(
            [92, 124, 424, 179],
            page_path="P3",
            path="NHD_IN_UP",
            name="Inputs Up",
            dynamic_text=True,
            statuses=_pager_statuses("btn-up-arrow", "1/1", icon_size=22),
        )
    )
    for idx in range(4):
        top = 189 + idx * (112 + 10)
        elements.append(
            _element(
                [92, top, 424, top + 112],
                page_path="P3",
                path=f"NHD_IN{idx + 1}",
                name=f"Input {idx + 1}",
                dynamic_text=True,
                statuses=_slot_statuses(
                    f"Input {idx + 1}",
                    icon_name="btn-hdmi",
                    icon_size=28,
                    text1_size=28,
                    text2_size=18,
                ),
            )
        )
    elements.append(
        _element(
            [92, 677, 424, 732],
            page_path="P3",
            path="NHD_IN_DN",
            name="Inputs Down",
            dynamic_text=True,
            statuses=_pager_statuses("btn-down-arrow", "", icon_size=22),
        )
    )

    # Right area Outputs: x=448..1244, y=124..732.
    elements.append(
        _element(
            [448, 124, 520, 732],
            page_path="P3",
            path="NHD_OUT_PREV",
            name="Outputs Prev",
            dynamic_text=True,
            statuses=_pager_statuses("btn-left-arrow", "1/1", icon_size=26),
        )
    )
    out_cols = (534, 853)
    out_rows = (124, 331, 538)
    out_num = 1
    for y0 in out_rows:
        for x0 in out_cols:
            elements.append(
                _element(
                    [x0, y0, x0 + 305, y0 + 194],
                    page_path="P3",
                    path=f"NHD_OUT{out_num}",
                    name=f"Output {out_num}",
                    dynamic_text=True,
                    statuses=_slot_statuses(
                        f"Output {out_num}",
                        icon_name="btn-all-display",
                        icon_size=30,
                        text1_size=28,
                        text2_size=20,
                    ),
                )
            )
            out_num += 1
    elements.append(
        _element(
            [1172, 124, SAFE_RIGHT, 732],
            page_path="P3",
            path="NHD_OUT_NEXT",
            name="Outputs Next",
            dynamic_text=True,
            statuses=_pager_statuses("btn-right-arrow", "1/1", icon_size=26),
        )
    )

    return _page("P3", "Displays", elements)


def _build_videowall_page() -> Dict[str, Any]:
    # Top bar: y=24..108 (height 84), 4 elements.
    elements: List[Dict[str, Any]] = [
        _element(
            [92, 24, 262, 108],
            page_path="P4",
            path="NHD_VW_BACK",
            name="Back",
            page_flip_to="",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ACTION,
                    opacity=98,
                    icon=_icon("btn-left-arrow", WS_TEXT_WHITE, 24),
                    text1="Back",
                    text1_size=24,
                    text1_color=WS_TEXT_WHITE,
                    text2="Hold to lock",
                    text2_size=15,
                    text2_color=WS_TEXT_SUBTLE,
                )
            ],
        ),
        _element(
            [280, 24, 580, 108],
            page_path="P4",
            path="P4_MODE_DISP",
            name="Displays",
            page_flip_to="P3",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-all-display", WS_TEXT_SECONDARY, 26),
                    text1="Displays",
                    text1_size=26,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="",
                    text2_size=16,
                    text2_color=WS_TEXT_SECONDARY,
                )
            ],
        ),
        _element(
            [598, 24, 898, 108],
            page_path="P4",
            path="P4_MODE_VW",
            name="Video Wall",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_MINT,
                    opacity=100,
                    icon=_icon("btn-multiview", WS_SURFACE_DARK, 26),
                    text1="Video Wall",
                    text1_size=26,
                    text1_color=WS_SURFACE_DARK,
                    text2="",
                    text2_size=16,
                    text2_color=WS_SURFACE_DARK,
                    disable=True,
                )
            ],
        ),
        _element(
            [916, 24, SAFE_RIGHT, 108],
            page_path="P4",
            path="NHD_VW_WALL",
            name="Video Wall Selector",
            dynamic_text=True,
            statuses=[
                _status(
                    1,
                    bg=WS_TEAL_ACTION,
                    opacity=95,
                    icon=_icon("btn-multiview", WS_MINT, 26),
                    text1="Video Wall",
                    text1_size=22,
                    text1_color=WS_TEXT_WHITE,
                    text2="Switch wall",
                    text2_size=15,
                    text2_color=WS_TEXT_SUBTLE,
                    disable=False,
                ),
                _status(
                    2,
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-multiview", WS_TEXT_SECONDARY, 26),
                    text1="Video Wall",
                    text1_size=22,
                    text1_color=WS_TEXT_SECONDARY,
                    text2="Video Wall",
                    text2_size=15,
                    text2_color=WS_TEXT_DISABLED,
                    disable=True,
                ),
            ],
        ),
    ]

    # Three equal columns across [92..1244], y=124..732 (width 372 each, 18px gap).
    col_w = 372
    columns: List[Tuple[int, str, str, str, int, Sequence[int], int, int]] = [
        # (x0, prefix, label, icon_name, icon_size, slot_ys, slot_h, text2_size)
        (92, "NHD_VW_SC", "Scene", "btn-multiview", 32, (191, 434), 231, 18),
        (482, "NHD_VW_IN", "Input", "btn-hdmi", 28, (188, 351, 514), 154, 18),
        (872, "NHD_VW_LS", "Screen", "btn-full-screen", 28, (188, 351, 514), 154, 20),
    ]

    for x0, prefix, label, icon_name, icon_size, slot_ys, slot_h, text2_size in columns:
        x1 = x0 + col_w
        elements.append(
            _element(
                [x0, 124, x1, 179],
                page_path="P4",
                path=f"{prefix}_UP",
                name=f"{label}s Up",
                dynamic_text=True,
                statuses=_pager_statuses("btn-up-arrow", "1/1", icon_size=22),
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
                        icon_name=icon_name,
                        icon_size=icon_size,
                        text1_size=28,
                        text2_size=text2_size,
                    ),
                )
            )
        elements.append(
            _element(
                [x0, 677, x1, 732],
                page_path="P4",
                path=f"{prefix}_DN",
                name=f"{label}s Down",
                dynamic_text=True,
                statuses=_pager_statuses("btn-down-arrow", "", icon_size=22),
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
        _build_displays_page(include_videowall),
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
