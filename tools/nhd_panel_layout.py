#!/usr/bin/env python3
"""Reusable 10-inch (1280x800) WTP panel layout generator for NetworkHD + Lock Screen + Video Wall sites.

Produces a Synergy Touch Panel `.panel.json` (with blanked device credentials) preserving the base
panel's metadata (background, device UUID/tpID/presetCommandsTab, theme, network, etc.).

Pages: P1 Home (status banner + Displays On/Off), P2 Lock (LOCK1), P3 Zones, P9 Zone displays,
(unless --no-videowall) P4 Video Walls, P5 Scenes and P6 Wall Routing, P7 Service, and P8 Service
keypad (LOCK2). P3..P6 share one 92 px top bar:
Back | Zones | Video Wall | Multiview (P6 replaces Multiview with Scenes; P9 is a drill-down
from P3 with Back | Zone On | Zone Off; P7 has Back | Service | Home).
Every page stays within the recommended 18 buttons (`MAX_BUTTONS_PER_PAGE`).
Every status of every button must pass `check_button_text_fit`, also with the longest runtime
labels the flow components push (`runtime_text_samples`); `build_nhd_panel` raises otherwise.

Usage:
  python3 tools/nhd_panel_layout.py --base BASE.json --out OUT.panel.json [--check] [--background IMAGE] \
      [--title "Lock demo"] [--subtitle "Enter the PIN to reach Routing"] [--no-videowall]
"""

from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

CANVAS_WIDTH = 1280
CANVAS_HEIGHT = 800
FLOAT_EPSILON = 1e-9
CREDENTIAL_FIELDS = ("ip", "username", "password")
MAX_BUTTONS_PER_PAGE = 18  # vendor-recommended maxTouchButtonCount; kept as a design rule (style guide quirks table)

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
WS_TEXT_MUTED = _color("WsTextMuted", 0x7F, 0x8A, 0x98)            # #7f8a98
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




# ---------------------------------------------------------------------------
# Text fit
# ---------------------------------------------------------------------------

LINE_HEIGHT = 1.35   # rendered line height per point of font size
CHAR_WIDTH = 0.62    # average glyph advance per point of font size
ITEM_GAP = 8         # vertical gap between stacked icon / text1 / text2
PAD_V = 16           # total vertical padding inside a button
PAD_H = 20           # total horizontal padding inside a button

# Longest realistic labels the flow components push at runtime (feedback replaces text1/text2).
RUNTIME_LABEL = "Conference PC 12"
RUNTIME_PAGE = "10/12"
BACK_PATHS = ("NHD_BACK", "NHD_VW_BACK_W", "NHD_VW_BACK_SC", "NHD_VW_BACK_TG", "NHD_SVC_BACK")
_PAGER_RE = re.compile(r"_(UP|DN|PREV|NEXT)$")
_SLOT_RE = re.compile(r"^NHD_(Z_Z|Z_D|Z_SRC|VW_W|VW_SC|VW_SRC|VW_TG)\d+$")
_PWR_RE = re.compile(r"^NHD_Z_(DISP|ZONE)_(ON|OFF)$")


def runtime_text_samples(path: str) -> List[Tuple[str, str]]:
    """Worst-case (text1, text2) pairs the flow can push to the button at `path`."""
    if _PAGER_RE.search(path):
        return [("", "1/1"), ("", RUNTIME_PAGE)]
    if re.match(r"^NHD_Z_(Z|D)\d+$", path):
        return [
            ("All Displays", "Mixed · on 10 of 12"),
            ("Conference Rm 12", "Offline"),
            ("Whole zone", RUNTIME_LABEL + " · on 10 of 12"),
            (RUNTIME_LABEL, "Unrouted"),
        ]
    if re.match(r"^NHD_(Z|Z9|VW)_SRC\d+$", path):
        return [
            (RUNTIME_LABEL, "Offline"),
            (RUNTIME_LABEL, "IN12"),
        ]
    if _PWR_RE.match(path):
        return [
            ("Display Off", "Whole zone · off 10 of 12"),
            ("Zone Off", RUNTIME_LABEL + " · off 10 of 12"),
            ("Zone On", "Offline"),
        ]
    if _SLOT_RE.match(path):
        return [
            (RUNTIME_LABEL, RUNTIME_LABEL),
            (RUNTIME_LABEL, "hold to recall"),
            (RUNTIME_LABEL, "No active scene"),
            (RUNTIME_LABEL, "Unrouted"),
            ("Combined", "Multiview"),
        ]
    if path in BACK_PATHS:
        return [("Back", "Hold: Lock"), ("Back", "Hold to lock")]
    if path == "NHD_Z_BACK":
        return [("Back", "Zones")]
    if path == "NHD_HOME_STATUS":
        return [
            ("NHD Online", "Up 99d 23:59"),
            ("NHD Online", "Online"),
            ("NHD Offline", "Waiting..."),
            ("NHD Offline", "Offline"),
        ]
    if path in ("NHD_HOME_DISP_ON", "NHD_HOME_DISP_OFF"):
        return [
            ("Displays On", "No ack: OUT1, OUT2, OUT3, OUT4, OUT5"),
            ("Displays Off", "All acked"),
            ("Displays On", "Waiting..."),
            ("Displays Off", "No decoders"),
            ("Displays On", "Offline"),
        ]
    if re.match(r"^NHD_SVC_CAT\d+$", path):
        return [
            ("All endpoints", "Rebooting 12:34"),
            ("Encoders", "12 encoders"),
            ("Controller", "Offline"),
            ("Zones", "12 zones"),
        ]
    if re.match(r"^NHD_SVC_TGT\d+$", path):
        return [
            (RUNTIME_LABEL, "hold 3 s to reboot"),
            (RUNTIME_LABEL, "Rebooting 12:34"),
            ("All endpoints", "hold 3 s to reboot"),
            (RUNTIME_LABEL, "Offline"),
        ]
    if path in ("LOCK1_PIN", "LOCK2_PIN"):
        return [("Wrong PIN", ""), ("•" * 8, "")]
    return []


def _status_fit_errors(
    where: str, status: Dict[str, Any], width: float, height: float, text1: str, text2: str
) -> List[str]:
    icon = status.get("icon")
    icon_h = float(icon["height"]) if icon else 0.0
    f1 = float(status["text1FontSize"])
    f2 = float(status["text2FontSize"])
    items = (1 if icon else 0) + (1 if text1 else 0) + (1 if text2 else 0)
    need_h = (
        icon_h
        + (f1 * LINE_HEIGHT if text1 else 0.0)
        + (f2 * LINE_HEIGHT if text2 else 0.0)
        + ITEM_GAP * max(0, items - 1)
        + PAD_V
    )
    need_w = max(len(text1) * f1 * CHAR_WIDTH, len(text2) * f2 * CHAR_WIDTH) + PAD_H
    errors = []
    if need_h > height:
        errors.append(f"{where}: needs {need_h:.1f}px height, has {height:.1f}px")
    if need_w > width:
        errors.append(f"{where}: needs {need_w:.1f}px width, has {width:.1f}px")
    return errors


def check_button_text_fit(
    el: Dict[str, Any], runtime_texts: Sequence[Tuple[str, str]] = ()
) -> List[str]:
    """Return overflow errors for every status of `el`, with its own text and each runtime pair."""
    left, top, right, bottom = el["position"]
    width, height = right - left, bottom - top
    btn = el["button"]
    errors: List[str] = []
    for st in btn["statuses"]:
        texts = [(st["text1"], st["text2"])] + list(runtime_texts)
        for text1, text2 in texts:
            where = f"{btn['path']} status {st['id']} ({text1!r}, {text2!r})"
            errors.extend(_status_fit_errors(where, st, width, height, text1, text2))
    return errors


def check_panel_text_fit(panel: Dict[str, Any]) -> List[str]:
    """Text-fit errors for every button on every page, including runtime label samples."""
    errors: List[str] = []
    for page in panel["pages"]:
        cid = page["tab"]["componentID"]
        for el in page["layout"]["elements"]:
            path = el["button"]["path"]
            errors.extend(f"{cid}/{e}" for e in check_button_text_fit(el, runtime_text_samples(path)))
    return errors


# ---------------------------------------------------------------------------
# Shared status sets
# ---------------------------------------------------------------------------


def _pager_statuses(
    icon_name: str,
    page_text: str,
    *,
    icon_size: int,
    text2_size: int,
) -> List[Dict[str, Any]]:
    return [
        _status(
            1,
            bg=WS_SURFACE_ELEVATED,
            opacity=88,
            icon=_icon(icon_name, WS_TEXT_SECONDARY, icon_size),
            text1="",
            text1_size=text2_size,
            text1_color=WS_TEXT_PRIMARY,
            text2=page_text,
            text2_size=text2_size,
            text2_color=WS_TEXT_SECONDARY,
        ),
        _status(
            2,
            bg=WS_SURFACE_DARK,
            opacity=45,
            icon=_icon(icon_name, WS_TEXT_DISABLED, icon_size),
            text1="",
            text1_size=text2_size,
            text1_color=WS_TEXT_DISABLED,
            text2=page_text,
            text2_size=text2_size,
            text2_color=WS_TEXT_DISABLED,
            disable=True,
        ),
    ]


def _slot_statuses(
    label: str,
    *,
    icon_name: Optional[str],
    icon_size: int = 20,
    text1_size: int,
    text2_size: int,
) -> List[Dict[str, Any]]:
    """Status 1 standby, 2 selected/active (teal + mint), 3 empty (hidden, disabled)."""
    icon_1 = _icon(icon_name, WS_TEXT_PRIMARY, icon_size) if icon_name else None
    icon_2 = _icon(icon_name, WS_MINT, icon_size) if icon_name else None
    return [
        _status(
            1,
            bg=WS_SURFACE_DARK,
            opacity=90,
            icon=icon_1,
            text1=label,
            text1_size=text1_size,
            text1_color=WS_TEXT_PRIMARY,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_SECONDARY,
        ),
        _status(
            2,
            bg=WS_TEAL_DEEP,
            opacity=95,
            icon=icon_2,
            text1=label,
            text1_size=text1_size,
            text1_color=WS_MINT,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_PRIMARY,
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


# ---------------------------------------------------------------------------
# P1 Home and P2 / P8 Lock keypads
# ---------------------------------------------------------------------------


def _build_home_page(title: str, subtitle: str) -> Dict[str, Any]:
    elements = [
        _element(
            [SAFE_LEFT, SAFE_TOP, SAFE_RIGHT, 174],
            page_path="P1",
            path="P1_TITLE",
            name="Title",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_DARK,
                    opacity=80,
                    text1=title,
                    text1_size=46,
                    text1_color=WS_TEXT_PRIMARY,
                    text2=subtitle,
                    text2_size=22,
                    text2_color=WS_TEXT_SECONDARY,
                    disable=True,
                )
            ],
        ),
        _element(
            [SAFE_LEFT, 194, SAFE_RIGHT, 344],
            page_path="P1",
            path="NHD_HOME_STATUS",
            name="NHD Status",
            dynamic_text=True,
            show_pressed=True,
            statuses=[
                _status(
                    1,
                    bg=WS_ERROR_BG,
                    opacity=95,
                    text1="NHD Offline",
                    text1_size=36,
                    text1_color=WS_ERROR_FG,
                    text2="Waiting...",
                    text2_size=20,
                    text2_color=WS_ERROR_FG,
                ),
                _status(
                    2,
                    bg=WS_TEAL_DEEP,
                    opacity=95,
                    text1="NHD Online",
                    text1_size=36,
                    text1_color=WS_MINT,
                    text2="Up 0:00",
                    text2_size=20,
                    text2_color=WS_TEXT_PRIMARY,
                ),
            ],
        ),
        _element(
            [SAFE_LEFT, 372, SAFE_RIGHT, 540],
            page_path="P1",
            path="LOCK1_OPEN",
            name="Control",
            page_flip_to="P2",
            statuses=[
                _status(
                    1,
                    bg=WS_MINT,
                    opacity=100,
                    icon=_icon("btn-lock", WS_SURFACE_DARK, 36),
                    text1="Control",
                    text1_size=40,
                    text1_color=WS_SURFACE_DARK,
                    text2="Tap to open",
                    text2_size=22,
                    text2_color=WS_SURFACE_DARK,
                )
            ],
        ),
        _element(
            [SAFE_LEFT, 568, 658, SAFE_BOTTOM],
            page_path="P1",
            path="NHD_HOME_DISP_ON",
            name="Displays On",
            dynamic_text=True,
            statuses=_power_statuses("Displays On", text1_size=28, text2_size=16),
        ),
        _element(
            [678, 568, SAFE_RIGHT, SAFE_BOTTOM],
            page_path="P1",
            path="NHD_HOME_DISP_OFF",
            name="Displays Off",
            dynamic_text=True,
            statuses=_power_statuses("Displays Off", text1_size=28, text2_size=16),
        ),
    ]
    return _page("P1", "Home", elements)


def _digit_key(rect: Sequence[int], digit: str, *, page_path: str = "P2", lock_prefix: str = "LOCK1") -> Dict[str, Any]:
    return _element(
        rect,
        page_path=page_path,
        path=f"{lock_prefix}_K{digit}",
        name=digit,
        statuses=[
            _status(
                1,
                bg=WS_SURFACE_DARK,
                opacity=90,
                text1=digit,
                text1_size=68,
                text1_color=WS_TEXT_PRIMARY,
            )
        ],
    )


def _build_lock_page(
    *,
    page_path: str = "P2",
    lock_prefix: str = "LOCK1",
    page_name: str = "Lock",
    return_page: str = "P1",
    prompt: str = "Enter PIN",
) -> Dict[str, Any]:
    pin_statuses = [
        _status(
            status_id,
            bg=bg,
            opacity=opacity,
            icon=_icon("btn-lock", icon_color, 28),
            text1=prompt,
            text1_size=40,
            text1_color=text_color,
            text2="",
            text2_size=20,
            text2_color=text_color,
            disable=True,
        )
        for status_id, bg, opacity, icon_color, text_color in (
            (1, WS_SURFACE_DARK, 90, WS_MINT, WS_TEXT_PRIMARY),
            (2, WS_ERROR_BG, 95, WS_ERROR_FG, WS_ERROR_FG),
        )
    ]
    elements: List[Dict[str, Any]] = [
        _element(
            [SAFE_LEFT, SAFE_TOP, SAFE_RIGHT, 140],
            page_path=page_path,
            path=f"{lock_prefix}_PIN",
            name="PIN Display",
            dynamic_text=True,
            show_pressed=False,
            statuses=pin_statuses,
        )
    ]

    # 3x4 keypad filling [92, 158, 1244, 732]: 372x130 keys, 18 px gaps.
    col_x = (92, 482, 872)
    col_w = 372
    row_y = (158, 306, 454, 602)
    row_h = 130

    def key_rect(row: int, col: int) -> List[int]:
        return [col_x[col], row_y[row], col_x[col] + col_w, row_y[row] + row_h]

    for n in range(9):
        elements.append(_digit_key(key_rect(n // 3, n % 3), str(n + 1), page_path=page_path, lock_prefix=lock_prefix))

    elements.append(
        _element(
            key_rect(3, 0),
            page_path=page_path,
            path=f"{lock_prefix}_BACK",
            name="Back",
            page_flip_to=return_page,
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-left-arrow", WS_TEXT_SECONDARY, 28),
                    text1="Back",
                    text1_size=34,
                    text1_color=WS_TEXT_PRIMARY,
                )
            ],
        )
    )
    elements.append(_digit_key(key_rect(3, 1), "0", page_path=page_path, lock_prefix=lock_prefix))
    elements.append(
        _element(
            key_rect(3, 2),
            page_path=page_path,
            path=f"{lock_prefix}_DEL",
            name="Delete",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ELEVATED,
                    opacity=88,
                    icon=_icon("btn-backspace", WS_TEXT_PRIMARY, 24),
                    text1="Delete",
                    text1_size=30,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="Hold to clear",
                    text2_size=16,
                    text2_color=WS_TEXT_SECONDARY,
                )
            ],
        )
    )
    return _page(page_path, page_name, elements)


# ---------------------------------------------------------------------------
# Shared 92 px top bar (P3..P6): Back | Displays | Video Wall | Multiview
# ---------------------------------------------------------------------------

TOP_BAR_TOP = SAFE_TOP
TOP_BAR_BOTTOM = 116
CONTENT_TOP = 132

BACK_X = (92, 302)
TAB_DISP_X = (318, 616)
TAB_VW_X = (632, 930)
TAB_MV_X = (946, 1244)

TAB_ICON_SIZE = 22
TAB_TEXT_SIZE = 22

BACK_PATH_BY_PAGE = dict(zip(("P3", "P4", "P5", "P6"), BACK_PATHS))

# Mode tab styles: (bg, opacity, icon color, text color, disabled).
_TAB_ACTIVE = (WS_MINT, 100, WS_SURFACE_DARK, WS_SURFACE_DARK)
_TAB_INACTIVE = (WS_SURFACE_ELEVATED, 90, WS_TEXT_SECONDARY, WS_TEXT_PRIMARY)
_TAB_PLACEHOLDER = (WS_SURFACE_DARK, 45, WS_TEXT_MUTED, WS_TEXT_MUTED)


def _back_button(page_path: str, page_flip_to: str = "") -> Dict[str, Any]:
    """Tap = back one step, hold 600 ms = Lock (P2); both handled by the flow unless page_flip_to."""
    return _element(
        [BACK_X[0], TOP_BAR_TOP, BACK_X[1], TOP_BAR_BOTTOM],
        page_path=page_path,
        path=BACK_PATH_BY_PAGE[page_path],
        name="Back",
        page_flip_to=page_flip_to,
        statuses=[
            _status(
                1,
                bg=WS_SURFACE_ACTION,
                opacity=98,
                icon=_icon("btn-left-arrow", WS_TEXT_WHITE, 16),
                text1="Back",
                text1_size=18,
                text1_color=WS_TEXT_WHITE,
                text2="Hold: Lock",
                text2_size=12,
                text2_color=WS_TEXT_SUBTLE,
            )
        ],
    )


def _mode_tab(
    x: Tuple[int, int],
    *,
    page_path: str,
    path: str,
    label: str,
    icon_name: str,
    style: Tuple[Dict[str, Any], int, Dict[str, Any], Dict[str, Any]],
    page_flip_to: str = "",
) -> Dict[str, Any]:
    bg, opacity, icon_color, text_color = style
    disabled = not page_flip_to
    return _element(
        [x[0], TOP_BAR_TOP, x[1], TOP_BAR_BOTTOM],
        page_path=page_path,
        path=path,
        name=label,
        page_flip_to=page_flip_to,
        show_pressed=not disabled,
        statuses=[
            _status(
                1,
                bg=bg,
                opacity=opacity,
                icon=_icon(icon_name, icon_color, TAB_ICON_SIZE),
                text1=label,
                text1_size=TAB_TEXT_SIZE,
                text1_color=text_color,
                text2="",
                text2_size=12,
                text2_color=text_color,
                disable=disabled,
            )
        ],
    )


def _top_bar(page_path: str, include_videowall: bool = True) -> List[Dict[str, Any]]:
    on_zones = page_path == "P3"
    if on_zones:
        disp = dict(style=_TAB_ACTIVE)
        vw = dict(style=_TAB_INACTIVE, page_flip_to="P4") if include_videowall else dict(style=_TAB_PLACEHOLDER)
    else:
        disp = dict(style=_TAB_INACTIVE, page_flip_to="P3")
        # P4 is the wall picker itself; from P5/P6 the active tab returns to it.
        vw = dict(style=_TAB_ACTIVE, page_flip_to="" if page_path == "P4" else "P4")
    back_flip = "" if include_videowall else "P1"
    right_tab = (
        _mode_tab(
            TAB_MV_X,
            page_path=page_path,
            path="NHD_VW_SCENES",
            label="Scenes",
            icon_name="btn-multiview",
            style=_TAB_INACTIVE,
            page_flip_to="P5",
        )
        if page_path == "P6"
        else _mode_tab(
            TAB_MV_X,
            page_path=page_path,
            path=f"{page_path}_MODE_MV",
            label="Multiview",
            icon_name="btn-full-screen",
            style=_TAB_PLACEHOLDER,
        )
    )
    return [
        _back_button(page_path, back_flip),
        _mode_tab(TAB_DISP_X, page_path=page_path, path=f"{page_path}_MODE_DISP",
                  label="Zones", icon_name="btn-all-display", **disp),
        _mode_tab(TAB_VW_X, page_path=page_path, path=f"{page_path}_MODE_VW",
                  label="Video Wall", icon_name="btn-multiview", **vw),
        right_tab,
    ]


# ---------------------------------------------------------------------------
# Content blocks
# ---------------------------------------------------------------------------

# Left input list (P3, P9, P6): x=92..416, y=132..732.
# 64 px pagers, four 108 px slots, 8 px gaps.
INPUTS_X = (92, 416)
INPUT_PAGER_H = 64
INPUT_SLOT_H = 108
INPUT_GAP = 8

# Output grid (P3, P6): x=436..1244. 72 px pagers, 2x3 grid of 314x192, 12 px gaps.
TARGETS_PREV_X = (436, 508)
TARGETS_COLS = ((520, 834), (846, 1160))
TARGETS_ROWS = ((132, 324), (336, 528), (540, 732))
TARGETS_NEXT_X = (1172, 1244)

# P9 compact display grid (leaves room for Display On / Off row at y=642..732).
P9_DISP_ROWS = ((132, 375), (387, 630))
P9_PWR_TOP = 642
P9_DISP_ON_X = (436, 834)
P9_DISP_OFF_X = (846, 1244)
# P9 top bar
P9_ZONE_ON_X = (318, 773)
P9_ZONE_OFF_X = (789, 1244)

# Card grid (P4 walls, P5 scenes): 82 px pagers, 3x2 grid of 308x292 cards, 16 px gaps.
CARDS_PREV_X = (92, 174)
CARDS_COLS = ((190, 498), (514, 822), (838, 1146))
CARDS_ROWS = ((132, 424), (440, 732))
CARDS_NEXT_X = (1162, 1244)


def _list_column(
    page_path: str,
    prefix: str,
    *,
    prev_suffix: str,
    next_suffix: str,
    label: str,
    icon_name: Optional[str],
    slot_count: int = 4,
    pager_h: int = INPUT_PAGER_H,
    slot_h: int = INPUT_SLOT_H,
    pager_icon_size: int = 18,
    text1_size: int = 20,
    text2_size: int = 14,
) -> List[Dict[str, Any]]:
    x0, x1 = INPUTS_X
    pager = dict(icon_size=pager_icon_size, text2_size=13)
    top = CONTENT_TOP
    elements = [
        _element(
            [x0, top, x1, top + pager_h],
            page_path=page_path,
            path=f"{prefix}_{prev_suffix}",
            name=f"{label}s Prev",
            dynamic_text=True,
            statuses=_pager_statuses("btn-up-arrow", "1/1", **pager),
        )
    ]
    top += pager_h + INPUT_GAP
    for idx in range(1, slot_count + 1):
        elements.append(
            _element(
                [x0, top, x1, top + slot_h],
                page_path=page_path,
                path=f"{prefix}{idx}",
                name=f"{label} {idx}",
                dynamic_text=True,
                statuses=_slot_statuses(
                    f"{label} {idx}",
                    icon_name=icon_name,
                    icon_size=20,
                    text1_size=text1_size,
                    text2_size=text2_size,
                ),
            )
        )
        top += slot_h + INPUT_GAP
    elements.append(
        _element(
            [x0, top, x1, top + pager_h],
            page_path=page_path,
            path=f"{prefix}_{next_suffix}",
            name=f"{label}s Next",
            dynamic_text=True,
            statuses=_pager_statuses("btn-down-arrow", "1/1", **pager),
        )
    )
    return elements


def _power_statuses(label: str, *, text1_size: int = 22, text2_size: int = 14) -> List[Dict[str, Any]]:
    """Status 1 standby / mixed, status 2 all matching (teal + mint)."""
    return [
        _status(
            1,
            bg=WS_SURFACE_ELEVATED,
            opacity=90,
            text1=label,
            text1_size=text1_size,
            text1_color=WS_TEXT_PRIMARY,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_SECONDARY,
        ),
        _status(
            2,
            bg=WS_TEAL_DEEP,
            opacity=95,
            text1=label,
            text1_size=text1_size,
            text1_color=WS_MINT,
            text2="",
            text2_size=text2_size,
            text2_color=WS_TEXT_PRIMARY,
        ),
    ]


def _paged_grid(
    page_path: str,
    *,
    prev_path: str,
    slot_prefix: str,
    next_path: str,
    label: str,
    icon_name: str,
    prev_x: Tuple[int, int],
    cols: Sequence[Tuple[int, int]],
    rows: Sequence[Tuple[int, int]],
    next_x: Tuple[int, int],
    slot_sizes: Dict[str, int],
    bottom: int = SAFE_BOTTOM,
) -> List[Dict[str, Any]]:
    pager = dict(icon_size=26, text2_size=14)
    elements = [
        _element(
            [prev_x[0], CONTENT_TOP, prev_x[1], bottom],
            page_path=page_path,
            path=prev_path,
            name=f"{label}s Prev",
            dynamic_text=True,
            statuses=_pager_statuses("btn-left-arrow", "1/1", **pager),
        )
    ]
    num = 1
    for y0, y1 in rows:
        for x0, x1 in cols:
            elements.append(
                _element(
                    [x0, y0, x1, y1],
                    page_path=page_path,
                    path=f"{slot_prefix}{num}",
                    name=f"{label} {num}",
                    dynamic_text=True,
                    statuses=_slot_statuses(f"{label} {num}", icon_name=icon_name, **slot_sizes),
                )
            )
            num += 1
    elements.append(
        _element(
            [next_x[0], CONTENT_TOP, next_x[1], bottom],
            page_path=page_path,
            path=next_path,
            name=f"{label}s Next",
            dynamic_text=True,
            statuses=_pager_statuses("btn-right-arrow", "1/1", **pager),
        )
    )
    return elements


def _inputs(page_path: str, prefix: str) -> List[Dict[str, Any]]:
    return _list_column(
        page_path, prefix, prev_suffix="PREV", next_suffix="NEXT", label="Input", icon_name="btn-hdmi"
    )


def _outputs_grid(page_path: str, prefix: str, label: str) -> List[Dict[str, Any]]:
    rows = P9_DISP_ROWS if page_path == "P9" else TARGETS_ROWS
    return _paged_grid(
        page_path,
        prev_path=f"{prefix}_PREV",
        slot_prefix=prefix,
        next_path=f"{prefix}_NEXT",
        label=label,
        icon_name="btn-full-screen" if page_path == "P6" else "btn-all-display",
        prev_x=TARGETS_PREV_X,
        cols=TARGETS_COLS,
        rows=rows,
        next_x=TARGETS_NEXT_X,
        slot_sizes=dict(icon_size=28, text1_size=24, text2_size=16 if page_path == "P6" else 15),
        bottom=rows[-1][1],
    )


def _cards_grid(page_path: str, prefix: str, label: str) -> List[Dict[str, Any]]:
    return _paged_grid(
        page_path,
        prev_path=f"{prefix}_PREV",
        slot_prefix=prefix,
        next_path=f"{prefix}_NEXT",
        label=label,
        icon_name="btn-multiview",
        prev_x=CARDS_PREV_X,
        cols=CARDS_COLS,
        rows=CARDS_ROWS,
        next_x=CARDS_NEXT_X,
        slot_sizes=dict(icon_size=48, text1_size=26, text2_size=18),
    )


# ---------------------------------------------------------------------------
# P3, P9, P4..P6
# ---------------------------------------------------------------------------


def _build_zones_page(include_videowall: bool) -> Dict[str, Any]:
    elements = (
        _top_bar("P3", include_videowall)
        + _inputs("P3", "NHD_Z_SRC")
        + _outputs_grid("P3", "NHD_Z_Z", "Zone")
    )
    return _page("P3", "Zones", elements)


def _build_zone_displays_page() -> Dict[str, Any]:
    # Drill-down from P3: Back + 4 power buttons + two paged sets of 4 slots = 17 buttons.
    top_bar = [
        _element(
            [BACK_X[0], TOP_BAR_TOP, BACK_X[1], TOP_BAR_BOTTOM],
            page_path="P9",
            path="NHD_Z_BACK",
            name="Back",
            page_flip_to="P3",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ACTION,
                    opacity=98,
                    icon=_icon("btn-left-arrow", WS_TEXT_WHITE, 16),
                    text1="Back",
                    text1_size=18,
                    text1_color=WS_TEXT_WHITE,
                    text2="Zones",
                    text2_size=12,
                    text2_color=WS_TEXT_SUBTLE,
                )
            ],
        ),
        _element(
            [P9_ZONE_ON_X[0], TOP_BAR_TOP, P9_ZONE_ON_X[1], TOP_BAR_BOTTOM],
            page_path="P9",
            path="NHD_Z_ZONE_ON",
            name="Zone On",
            dynamic_text=True,
            statuses=_power_statuses("Zone On"),
        ),
        _element(
            [P9_ZONE_OFF_X[0], TOP_BAR_TOP, P9_ZONE_OFF_X[1], TOP_BAR_BOTTOM],
            page_path="P9",
            path="NHD_Z_ZONE_OFF",
            name="Zone Off",
            dynamic_text=True,
            statuses=_power_statuses("Zone Off"),
        ),
    ]
    power_row = [
        _element(
            [P9_DISP_ON_X[0], P9_PWR_TOP, P9_DISP_ON_X[1], SAFE_BOTTOM],
            page_path="P9",
            path="NHD_Z_DISP_ON",
            name="Display On",
            dynamic_text=True,
            statuses=_power_statuses("Display On"),
        ),
        _element(
            [P9_DISP_OFF_X[0], P9_PWR_TOP, P9_DISP_OFF_X[1], SAFE_BOTTOM],
            page_path="P9",
            path="NHD_Z_DISP_OFF",
            name="Display Off",
            dynamic_text=True,
            statuses=_power_statuses("Display Off"),
        ),
    ]
    elements = (
        top_bar
        + _inputs("P9", "NHD_Z9_SRC")
        + _outputs_grid("P9", "NHD_Z_D", "Display")
        + power_row
    )
    return _page("P9", "Zone displays", elements)


def _build_walls_page() -> Dict[str, Any]:
    return _page("P4", "Video Walls", _top_bar("P4") + _cards_grid("P4", "NHD_VW_W", "Wall"))


def _build_scenes_page() -> Dict[str, Any]:
    return _page("P5", "Scenes", _top_bar("P5") + _cards_grid("P5", "NHD_VW_SC", "Scene"))


def _build_wall_routing_page() -> Dict[str, Any]:
    elements = (
        _top_bar("P6")
        + _inputs("P6", "NHD_VW_SRC")
        + _outputs_grid("P6", "NHD_VW_TG", "Target")
    )
    return _page("P6", "Wall Routing", elements)


def _build_service_page() -> Dict[str, Any]:
    # Top bar: Back (tap P1 / hold 600 ms relock P8, handled by flow) | Service header | Home (local flip to P1).
    # Total buttons: 3 (top bar) + 7 (5 categories + 2 pagers) + 8 (6 targets + 2 pagers) = 18.
    top_bar = [
        _element(
            [BACK_X[0], TOP_BAR_TOP, BACK_X[1], TOP_BAR_BOTTOM],
            page_path="P7",
            path="NHD_SVC_BACK",
            name="Back",
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_ACTION,
                    opacity=98,
                    icon=_icon("btn-left-arrow", WS_TEXT_WHITE, 16),
                    text1="Back",
                    text1_size=18,
                    text1_color=WS_TEXT_WHITE,
                    text2="Hold: Lock",
                    text2_size=12,
                    text2_color=WS_TEXT_SUBTLE,
                )
            ],
        ),
        _element(
            [TAB_DISP_X[0], TOP_BAR_TOP, TAB_VW_X[1], TOP_BAR_BOTTOM],
            page_path="P7",
            path="P7_TITLE",
            name="Service",
            show_pressed=False,
            statuses=[
                _status(
                    1,
                    bg=WS_SURFACE_DARK,
                    opacity=80,
                    text1="Service",
                    text1_size=26,
                    text1_color=WS_TEXT_PRIMARY,
                    text2="Hold 3 s to reboot",
                    text2_size=14,
                    text2_color=WS_TEXT_SECONDARY,
                    disable=True,
                )
            ],
        ),
        _mode_tab(
            TAB_MV_X,
            page_path="P7",
            path="P7_HOME",
            label="Home",
            icon_name="btn-left-arrow",
            style=_TAB_INACTIVE,
            page_flip_to="P1",
        ),
    ]
    elements = (
        top_bar
        + _list_column(
            "P7",
            "NHD_SVC_CAT",
            prev_suffix="PREV",
            next_suffix="NEXT",
            label="Category",
            icon_name=None,
            slot_count=5,
            pager_h=60,
            slot_h=86,
            pager_icon_size=16,
            text1_size=22,
            text2_size=14,
        )
        + _paged_grid(
            "P7",
            prev_path="NHD_SVC_TGT_PREV",
            slot_prefix="NHD_SVC_TGT",
            next_path="NHD_SVC_TGT_NEXT",
            label="Target",
            icon_name="btn-all-display",
            prev_x=TARGETS_PREV_X,
            cols=TARGETS_COLS,
            rows=TARGETS_ROWS,
            next_x=TARGETS_NEXT_X,
            slot_sizes=dict(icon_size=28, text1_size=24, text2_size=16),
        )
    )
    return _page("P7", "Service", elements)


def check_page_button_limits(panel: Dict[str, Any]) -> List[str]:
    """Return errors for any page exceeding the recommended MAX_BUTTONS_PER_PAGE."""
    errors: List[str] = []
    for page in panel["pages"]:
        cid = page["tab"]["componentID"]
        count = len(page["layout"]["elements"])
        if count > MAX_BUTTONS_PER_PAGE:
            errors.append(f"{cid}: {count} buttons exceeds design maximum {MAX_BUTTONS_PER_PAGE}")
    return errors


def build_nhd_panel(
    base_panel: Dict[str, Any],
    *,
    title: str = "Lock demo",
    subtitle: str = "Enter the PIN to reach Routing",
    include_videowall: bool = True,
) -> Dict[str, Any]:
    """Build a 1280x800 NetworkHD + Lock Screen (+ optional Video Wall) panel from base_panel.

    Raises ValueError when any page exceeds MAX_BUTTONS_PER_PAGE or any button's text
    (static or runtime sample) would overflow it.
    """
    panel = copy.deepcopy(base_panel)
    device = panel.get("device")
    if isinstance(device, dict):
        for field in CREDENTIAL_FIELDS:
            device[field] = ""

    pages = [
        _build_home_page(title, subtitle),
        _build_lock_page(),
        _build_zones_page(include_videowall),
        _build_zone_displays_page(),
    ]
    if include_videowall:
        pages += [_build_walls_page(), _build_scenes_page(), _build_wall_routing_page()]
    pages += [
        _build_service_page(),
        _build_lock_page(
            page_path="P8",
            lock_prefix="LOCK2",
            page_name="Service Lock",
            return_page="P1",
            prompt="Service PIN",
        ),
    ]

    panel["pages"] = pages
    limit_errors = check_page_button_limits(panel)
    if limit_errors:
        raise ValueError("Page button limit exceeded:\n  " + "\n  ".join(limit_errors))
    errors = check_panel_text_fit(panel)
    if errors:
        raise ValueError("Text does not fit its button:\n  " + "\n  ".join(errors))
    return panel


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Generate a 1280x800 NHD + Lock Screen panel source JSON.")
    parser.add_argument("--base", type=Path, required=True, help="Base panel JSON to preserve metadata from")
    parser.add_argument("--background", type=Path, help="Replace the base panel's background image bytes")
    parser.add_argument("--out", type=Path, required=True, help="Output .panel.json path")
    parser.add_argument("--check", action="store_true", help="Compare with --out without writing any files")
    parser.add_argument("--title", default="Lock demo", help="Home page title")
    parser.add_argument("--subtitle", default="Enter the PIN to reach Routing", help="Home page subtitle")
    parser.add_argument(
        "--no-videowall", action="store_true", help="Omit P4..P6 (Video Wall pages); the Video Wall tab is disabled"
    )
    args = parser.parse_args(argv)

    try:
        base_panel = json.loads(args.base.read_text(encoding="utf-8"))
        if args.background:
            if not isinstance(base_panel.get("background"), dict):
                raise ValueError(f"{args.base} needs a background object for --background")
            base_panel["background"]["imageBytes"] = list(args.background.read_bytes())
        out_panel = build_nhd_panel(
            base_panel,
            title=args.title,
            subtitle=args.subtitle,
            include_videowall=not args.no_videowall,
        )
        rendered = (json.dumps(out_panel, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
        if args.check:
            if not args.out.is_file() or args.out.read_bytes() != rendered:
                print(
                    f"error: {args.out} is missing or out of date. Rerun without --check to regenerate.",
                    file=sys.stderr,
                )
                return 1
        else:
            args.out.parent.mkdir(parents=True, exist_ok=True)
            args.out.write_bytes(rendered)
    except (OSError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
