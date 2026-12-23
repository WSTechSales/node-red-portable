"""Unit tests for tools/nhd_panel_layout.py (stdlib only; runs under unittest and pytest)."""

from __future__ import annotations

import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from typing import Any, Dict, List, Set

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import nhd_panel_layout  # noqa: E402
import panel_source  # noqa: E402

BASE_PANEL_PATH = REPO_ROOT / "sites/lock-demo/panels/lock-demo.panel.json"
VALIDATE_WTP_PATH = REPO_ROOT / "vendor/unpacked/wyrestorm-syn-ctl/scripts/validate-wtp.py"

SAFE_LEFT = 92.0
SAFE_TOP = 24.0
SAFE_RIGHT = 1244.0
SAFE_BOTTOM = 732.0
EPS = 0.001


def _rects_overlap(a: List[float], b: List[float]) -> bool:
    ax0, ay0, ax1, ay1 = a
    bx0, by0, bx1, by1 = b
    return ax0 < bx1 and bx0 < ax1 and ay0 < by1 and by0 < ay1


class NhdPanelLayoutTest(unittest.TestCase):
    base_panel: Dict[str, Any]

    @classmethod
    def setUpClass(cls) -> None:
        cls.base_panel = json.loads(BASE_PANEL_PATH.read_text(encoding="utf-8"))

    def _pages(self, include_videowall: bool = True) -> Dict[str, List[Dict[str, Any]]]:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=include_videowall)
        return {p["tab"]["componentID"]: p["layout"]["elements"] for p in panel["pages"]}

    def _by_path(self, include_videowall: bool = True) -> Dict[str, Dict[str, Any]]:
        return {
            el["button"]["path"]: el
            for els in self._pages(include_videowall).values()
            for el in els
        }

    def test_geometry_safe_frame_and_element_counts(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                pages = self._pages(include_videowall)
                expected_counts = {"P1": 5, "P2": 13, "P3": 18, "P9": 17, "P7": 18, "P8": 13}
                if include_videowall:
                    expected_counts.update({"P4": 12, "P5": 12, "P6": 18})
                self.assertEqual({cid: len(els) for cid, els in pages.items()}, expected_counts)

                for cid, elements in pages.items():
                    self.assertLessEqual(
                        len(elements),
                        nhd_panel_layout.MAX_BUTTONS_PER_PAGE,
                        f"{cid} exceeds Synergy maxTouchButtonCount",
                    )
                    rects: List[List[float]] = []
                    has_flip = False
                    for el in elements:
                        pos = el["position"]
                        out_rect = el["outRect"]
                        self.assertEqual(pos, out_rect)
                        self.assertEqual(len(pos), 4)
                        self.assertTrue(all(isinstance(v, float) for v in pos))
                        left, top, right, bottom = pos
                        self.assertTrue(
                            SAFE_LEFT - EPS <= left < right <= SAFE_RIGHT + EPS,
                            f"X outside safe frame [92, 1244] on {cid}: {pos}",
                        )
                        self.assertTrue(
                            SAFE_TOP - EPS <= top < bottom <= SAFE_BOTTOM + EPS,
                            f"Y outside safe frame [24, 732] on {cid}: {pos}",
                        )
                        for prev in rects:
                            self.assertFalse(
                                _rects_overlap(prev, pos),
                                f"Overlap on {cid}: {prev} vs {pos}",
                            )
                        rects.append(pos)

                        btn = el["button"]
                        if btn.get("pageFlipEnabled") and btn.get("pageFlipToId"):
                            has_flip = True
                    self.assertTrue(has_flip, f"Page {cid} has no pageFlipEnabled button")

    def test_icons_valid_touch_icon_schema(self) -> None:
        pages = self._pages()
        icon_count = 0
        for cid, elements in pages.items():
            for el in elements:
                btn = el["button"]
                path = btn["path"]
                for st in btn["statuses"]:
                    icon = st.get("icon")
                    if icon is None:
                        continue
                    icon_count += 1
                    self.assertEqual(icon.get("type"), "svg", f"Bad icon type on {cid}/{path}")
                    self.assertIsInstance(icon.get("name"), str)
                    self.assertTrue(
                        (nhd_panel_layout.ICONS_DIR / f"{icon['name']}.svg").is_file(),
                        f"Icon {icon['name']!r} not in assets/panel-icons on {cid}/{path}",
                    )
                    xml = icon.get("xml")
                    self.assertIsInstance(xml, str)
                    self.assertIn("<svg", xml, f"Invalid SVG xml on {cid}/{path}")
                    self.assertIn("</svg>", xml, f"Unclosed SVG xml on {cid}/{path}")
                    color = icon.get("color")
                    self.assertIsInstance(color, int)
                    self.assertFalse(isinstance(color, bool))
                    self.assertTrue(
                        0xFF000000 <= color <= 0xFFFFFFFF,
                        f"Icon color not opaque ARGB int on {cid}/{path}: {hex(color)}",
                    )
                    for dim in ("width", "height"):
                        val = icon.get(dim)
                        self.assertIsInstance(
                            val, float, f"Icon {dim} must be float on {cid}/{path}: {val!r}"
                        )
                        self.assertGreater(val, 0.0)

        self.assertGreater(icon_count, 100)

        # Empty slots (status 3) have icon=None; icon-only pager arrows have text1="".
        arrow_paths = {
            "NHD_Z_Z_PREV", "NHD_Z_Z_NEXT", "NHD_Z_D_PREV", "NHD_Z_D_NEXT",
            "NHD_Z_SRC_PREV", "NHD_Z_SRC_NEXT", "NHD_Z9_SRC_PREV", "NHD_Z9_SRC_NEXT",
            "NHD_VW_W_PREV", "NHD_VW_W_NEXT",
            "NHD_VW_SC_PREV", "NHD_VW_SC_NEXT",
            "NHD_VW_TG_PREV", "NHD_VW_TG_NEXT",
            "NHD_VW_SRC_PREV", "NHD_VW_SRC_NEXT",
            "NHD_SVC_CAT_PREV", "NHD_SVC_CAT_NEXT",
            "NHD_SVC_TGT_PREV", "NHD_SVC_TGT_NEXT",
        }
        seen_arrows: Set[str] = set()
        for elements in pages.values():
            for el in elements:
                btn = el["button"]
                path = btn["path"]
                if path in arrow_paths:
                    seen_arrows.add(path)
                    for st in btn["statuses"]:
                        self.assertEqual(st["text1"], "", f"Arrow {path} should have empty text1")
                        self.assertIsNotNone(st["icon"], f"Arrow {path} missing SVG icon")
                if len(btn["statuses"]) == 3:
                    empty_st = btn["statuses"][2]
                    self.assertEqual(empty_st["id"], 3)
                    self.assertIsNone(empty_st["icon"])
                    self.assertTrue(empty_st["disableComponent"])
                    self.assertEqual(empty_st["text1"], "")
                    self.assertEqual(empty_st["text2"], "")
        self.assertEqual(seen_arrows, arrow_paths)

    def test_preserves_base_metadata_and_blanks_credentials(self) -> None:
        dirty = json.loads(json.dumps(self.base_panel))
        dirty["device"]["ip"] = "10.0.0.50"
        dirty["device"]["username"] = "admin"
        dirty["device"]["password"] = "secret"
        dirty["device"]["uuid"] = "11111111-2222-3333-4444-555555555555"

        panel = nhd_panel_layout.build_nhd_panel(
            dirty, title="Boardroom", subtitle="Tap Routing"
        )
        self.assertEqual(panel["device"]["ip"], "")
        self.assertEqual(panel["device"]["username"], "")
        self.assertEqual(panel["device"]["password"], "")
        self.assertEqual(panel["device"]["uuid"], "11111111-2222-3333-4444-555555555555")
        self.assertEqual(panel["device"]["tpID"], self.base_panel["device"]["tpID"])
        self.assertEqual(panel["background"], self.base_panel["background"])
        self.assertEqual(panel["theme"], self.base_panel["theme"])
        self.assertEqual(panel["fileVersion"], self.base_panel["fileVersion"])
        self.assertEqual(
            panel["pages"][0]["layout"]["elements"][0]["button"]["statuses"][0]["text1"],
            "Boardroom",
        )
        self.assertEqual(
            panel["pages"][0]["layout"]["elements"][0]["button"]["statuses"][0]["text2"],
            "Tap Routing",
        )
        # Base panel must not be mutated.
        self.assertEqual(dirty["device"]["ip"], "10.0.0.50")

    def test_manifest_from_panel_full(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=True)
        manifest = panel_source.manifest_from_panel(panel)
        self.assertEqual(manifest["tpId"], "1")

        pager = [1, 2]
        slot = [1, 2, 3]
        expected_statuses: Dict[str, List[int]] = {
            "P1_TITLE": [1],
            "NHD_HOME_STATUS": [1, 2],
            "LOCK1_OPEN": [1],
            "NHD_HOME_DISP_ON": [1, 2],
            "NHD_HOME_DISP_OFF": [1, 2],
            "LOCK1_PIN": [1, 2],
            "LOCK1_BACK": [1],
            "LOCK1_DEL": [1],
            **{f"LOCK1_K{d}": [1] for d in range(10)},
            # P7 Service
            "NHD_SVC_BACK": [1],
            "P7_TITLE": [1],
            "P7_HOME": [1],
            "NHD_SVC_CAT_PREV": pager,
            "NHD_SVC_CAT_NEXT": pager,
            **{f"NHD_SVC_CAT{i}": slot for i in range(1, 6)},
            "NHD_SVC_TGT_PREV": pager,
            "NHD_SVC_TGT_NEXT": pager,
            **{f"NHD_SVC_TGT{i}": slot for i in range(1, 7)},
            # P8 Service Lock (LOCK2)
            "LOCK2_PIN": [1, 2],
            "LOCK2_BACK": [1],
            "LOCK2_DEL": [1],
            **{f"LOCK2_K{d}": [1] for d in range(10)},
            # P3 Zones
            "NHD_BACK": [1],
            "P3_MODE_DISP": [1],
            "P3_MODE_VW": [1],
            "P3_MODE_MV": [1],
            "NHD_Z_Z_PREV": pager,
            "NHD_Z_Z_NEXT": pager,
            **{f"NHD_Z_Z{i}": slot for i in range(1, 7)},
            "NHD_Z_SRC_PREV": pager,
            "NHD_Z_SRC_NEXT": pager,
            **{f"NHD_Z_SRC{i}": slot for i in range(1, 5)},
            # P9 Zone displays
            "NHD_Z9_SRC_PREV": pager,
            "NHD_Z9_SRC_NEXT": pager,
            **{f"NHD_Z9_SRC{i}": slot for i in range(1, 5)},
            "NHD_Z_BACK": [1],
            "NHD_Z_ZONE_ON": [1, 2],
            "NHD_Z_ZONE_OFF": [1, 2],
            "NHD_Z_D_PREV": pager,
            "NHD_Z_D_NEXT": pager,
            **{f"NHD_Z_D{i}": slot for i in range(1, 5)},
            "NHD_Z_DISP_ON": [1, 2],
            "NHD_Z_DISP_OFF": [1, 2],
            # P4 Video Walls
            "NHD_VW_BACK_W": [1],
            "P4_MODE_DISP": [1],
            "P4_MODE_VW": [1],
            "P4_MODE_MV": [1],
            "NHD_VW_W_PREV": pager,
            "NHD_VW_W_NEXT": pager,
            **{f"NHD_VW_W{i}": slot for i in range(1, 7)},
            # P5 Scenes
            "NHD_VW_BACK_SC": [1],
            "P5_MODE_DISP": [1],
            "P5_MODE_VW": [1],
            "P5_MODE_MV": [1],
            "NHD_VW_SC_PREV": pager,
            "NHD_VW_SC_NEXT": pager,
            **{f"NHD_VW_SC{i}": slot for i in range(1, 7)},
            # P6 Wall Routing
            "NHD_VW_BACK_TG": [1],
            "P6_MODE_DISP": [1],
            "P6_MODE_VW": [1],
            "NHD_VW_SCENES": [1],
            "NHD_VW_TG_PREV": pager,
            "NHD_VW_TG_NEXT": pager,
            **{f"NHD_VW_TG{i}": slot for i in range(1, 7)},
            "NHD_VW_SRC_PREV": pager,
            "NHD_VW_SRC_NEXT": pager,
            **{f"NHD_VW_SRC{i}": slot for i in range(1, 5)},
        }

        self.assertEqual(set(manifest["buttons"].keys()), set(expected_statuses.keys()))
        for path, statuses in expected_statuses.items():
            self.assertEqual(
                manifest["buttons"][path],
                {"type": "Button", "statuses": statuses},
                f"Mismatch for {path}",
            )

    def test_manifest_from_panel_without_videowall(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=False)
        manifest = panel_source.manifest_from_panel(panel)
        self.assertFalse(any(path.startswith("NHD_VW_") for path in manifest["buttons"]))
        self.assertFalse(any(path[:2] in ("P4", "P5", "P6") for path in manifest["buttons"]))
        self.assertIn("LOCK1_OPEN", manifest["buttons"])
        self.assertIn("NHD_BACK", manifest["buttons"])
        self.assertIn("NHD_Z_Z1", manifest["buttons"])
        self.assertIn("NHD_Z_D1", manifest["buttons"])
        self.assertIn("NHD_Z_SRC1", manifest["buttons"])

        by_path = self._by_path(include_videowall=False)
        # Without Video Wall, NHD_BACK must locally pageFlip to P1 so P3 has a local pageFlip.
        nhd_back = by_path["NHD_BACK"]["button"]
        self.assertTrue(nhd_back["pageFlipEnabled"])
        self.assertEqual(nhd_back["pageFlipToId"], "P1")
        # The bar keeps its four buttons; Video Wall becomes a disabled placeholder like Multiview.
        for path in ("P3_MODE_VW", "P3_MODE_MV"):
            btn = by_path[path]["button"]
            self.assertFalse(btn["pageFlipEnabled"], path)
            self.assertTrue(btn["statuses"][0]["disableComponent"], path)
            self.assertEqual(btn["statuses"][0]["backgroundFill"]["value"], 0xFF16181C, path)

    def test_back_buttons_defer_to_flow_when_videowall_present(self) -> None:
        by_path = self._by_path()
        for path in ("NHD_BACK", "NHD_VW_BACK_W", "NHD_VW_BACK_SC", "NHD_VW_BACK_TG", "NHD_SVC_BACK"):
            btn = by_path[path]["button"]
            self.assertFalse(btn["pageFlipEnabled"], path)
            self.assertEqual(btn["pageFlipToId"], "", path)
        # P7 Service uses a dedicated Home button for its local flip to P1.
        p7_home = by_path["P7_HOME"]["button"]
        self.assertTrue(p7_home["pageFlipEnabled"])
        self.assertEqual(p7_home["pageFlipToId"], "P1")

    def test_no_lock_bypass_via_local_page_flip(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                edges: Dict[str, Set[str]] = {}
                for cid, elements in self._pages(include_videowall).items():
                    edges[cid] = {
                        el["button"]["pageFlipToId"]
                        for el in elements
                        if el["button"].get("pageFlipEnabled") and el["button"].get("pageFlipToId")
                    }

                # BFS from P1: neither P1 nor P2 may locally pageFlip to P3..P9.
                visited: Set[str] = set()
                stack = ["P1"]
                while stack:
                    cur = stack.pop()
                    if cur in visited:
                        continue
                    visited.add(cur)
                    stack.extend(edges.get(cur, set()) - visited)

                self.assertEqual(visited, {"P1", "P2"})
                # P8 (Service keypad) flips locally only to P1, never to P7.
                self.assertEqual(edges["P8"], {"P1"})
                # P7 (Service) flips locally only to P1.
                self.assertEqual(edges["P7"], {"P1"})
                # The Service lock is navigation only (Ryan, 2026-12-22): no page flips locally to P7.
                self.assertEqual([cid for cid, to in edges.items() if "P7" in to], [])

    def test_every_element_has_unique_non_empty_path(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                seen: Set[str] = set()
                for cid, elements in self._pages(include_videowall).items():
                    for el in elements:
                        path = el["button"].get("path", "")
                        self.assertIsInstance(path, str)
                        self.assertTrue(
                            path.strip(),
                            f"Empty button.path on {cid} ({el['button'].get('name')!r})",
                        )
                        self.assertNotIn(path, seen, f"Duplicate {path!r} on {cid}")
                        seen.add(path)

                self.assertIn("P1_TITLE", seen)
                self.assertIn("P3_MODE_DISP", seen)
                self.assertIn("P3_MODE_VW", seen)
                self.assertIn("P3_MODE_MV", seen)
                self.assertIn("NHD_Z_BACK", seen)
                for path in ("P4_MODE_VW", "P5_MODE_VW", "P6_MODE_VW", "NHD_VW_SCENES", "NHD_VW_BACK_TG"):
                    self.assertEqual(path in seen, include_videowall, path)

    def test_top_bar_identical_on_p3_to_p6(self) -> None:
        pages = self._pages()
        bar_x = {
            "BACK": (92.0, 302.0),
            "MODE_DISP": (318.0, 616.0),
            "MODE_VW": (632.0, 930.0),
            "RIGHT": (946.0, 1244.0),
        }
        back_paths = {
            "P3": "NHD_BACK", "P4": "NHD_VW_BACK_W", "P5": "NHD_VW_BACK_SC", "P6": "NHD_VW_BACK_TG",
        }
        bar_styles: Dict[str, List[Any]] = {}
        for cid in ("P3", "P4", "P5", "P6"):
            by_path = {el["button"]["path"]: el for el in pages[cid]}
            right_path = "NHD_VW_SCENES" if cid == "P6" else f"{cid}_MODE_MV"
            bar = {
                "BACK": by_path[back_paths[cid]],
                "MODE_DISP": by_path[f"{cid}_MODE_DISP"],
                "MODE_VW": by_path[f"{cid}_MODE_VW"],
                "RIGHT": by_path[right_path],
            }
            for key, el in bar.items():
                left, top, right, bottom = el["position"]
                self.assertAlmostEqual(left, bar_x[key][0], places=3, msg=f"{cid}/{key}")
                self.assertAlmostEqual(right, bar_x[key][1], places=3, msg=f"{cid}/{key}")
                self.assertAlmostEqual(top, 24.0, places=3, msg=f"{cid}/{key}")
                self.assertAlmostEqual(bottom, 116.0, places=3, msg=f"{cid}/{key}")
            bar_paths = {el["button"]["path"] for el in bar.values()}
            for el in pages[cid]:
                if el["button"]["path"] not in bar_paths:
                    _, top, _, bottom = el["position"]
                    self.assertGreaterEqual(top, 132.0 - EPS, f"{cid} content overlaps top bar")

            # Back: high-contrast slate, white arrow, "Back" / "Hold: Lock".
            st = bar["BACK"]["button"]["statuses"][0]
            self.assertEqual(st["backgroundFill"]["value"], 0xFF363E4B)
            self.assertEqual(st["backgroundFillOpacity"], 98)
            self.assertEqual(st["icon"]["name"], "btn-left-arrow")
            self.assertEqual(st["icon"]["color"], 0xFFFFFFFF)
            self.assertEqual(st["icon"]["height"], nhd_panel_layout._f(16))
            self.assertEqual((st["text1"], st["text1FontSize"]), ("Back", 18))
            self.assertEqual(st["text1Color"]["value"], 0xFFFFFFFF)
            self.assertEqual((st["text2"], st["text2FontSize"]), ("Hold: Lock", 12))
            self.assertEqual(st["text2Color"]["value"], 0xFFD0D7E2)

            right_expect = ("Scenes", "btn-multiview") if cid == "P6" else ("Multiview", "btn-full-screen")
            for key, label, icon in (
                ("MODE_DISP", "Zones", "btn-all-display"),
                ("MODE_VW", "Video Wall", "btn-multiview"),
                ("RIGHT", right_expect[0], right_expect[1]),
            ):
                tab = bar[key]["button"]["statuses"][0]
                self.assertEqual((tab["text1"], tab["text1FontSize"], tab["text2"]), (label, 22, ""))
                self.assertEqual(tab["icon"]["name"], icon)
                self.assertEqual(tab["icon"]["height"], nhd_panel_layout._f(22))

            # Pixel-identical: same rects across pages; Back styling identical too.
            bar_styles.setdefault("rects", []).append(
                [bar[k]["position"] for k in ("BACK", "MODE_DISP", "MODE_VW", "RIGHT")]
            )
            bar_styles.setdefault("back", []).append(st)
        self.assertTrue(all(r == bar_styles["rects"][0] for r in bar_styles["rects"]))
        self.assertTrue(all(b == bar_styles["back"][0] for b in bar_styles["back"]))

    def test_top_bar_tab_states(self) -> None:
        by_path = self._by_path()
        mint, elevated, dark = 0xFF2DFFD8, 0xFF20232A, 0xFF16181C

        def tab(path: str) -> Dict[str, Any]:
            return by_path[path]["button"]

        def assert_active(path: str, flip_to: str) -> None:
            btn = tab(path)
            st = btn["statuses"][0]
            self.assertEqual(st["backgroundFill"]["value"], mint, path)
            self.assertEqual(st["backgroundFillOpacity"], 100, path)
            self.assertEqual(st["icon"]["color"], dark, path)
            self.assertEqual(st["text1Color"]["value"], dark, path)
            self.assertEqual(btn["pageFlipEnabled"], bool(flip_to), path)
            self.assertEqual(btn["pageFlipToId"], flip_to, path)
            self.assertEqual(st["disableComponent"], not flip_to, path)

        def assert_inactive(path: str, flip_to: str) -> None:
            btn = tab(path)
            st = btn["statuses"][0]
            self.assertEqual(st["backgroundFill"]["value"], elevated, path)
            self.assertEqual(st["backgroundFillOpacity"], 90, path)
            self.assertEqual(st["icon"]["color"], 0xFFC8D0DA, path)
            self.assertEqual(st["text1Color"]["value"], 0xFFE3E3E3, path)
            self.assertFalse(st["disableComponent"], path)
            self.assertTrue(btn["pageFlipEnabled"], path)
            self.assertEqual(btn["pageFlipToId"], flip_to, path)

        assert_active("P3_MODE_DISP", "")
        assert_inactive("P3_MODE_VW", "P4")
        assert_active("P4_MODE_VW", "")
        for cid in ("P4", "P5", "P6"):
            assert_inactive(f"{cid}_MODE_DISP", "P3")
        for cid in ("P5", "P6"):
            assert_active(f"{cid}_MODE_VW", "P4")
        assert_inactive("NHD_VW_SCENES", "P5")

        for cid in ("P3", "P4", "P5"):
            btn = tab(f"{cid}_MODE_MV")
            st = btn["statuses"][0]
            self.assertEqual(st["backgroundFill"]["value"], dark)
            self.assertEqual(st["backgroundFillOpacity"], 45)
            self.assertEqual(st["icon"]["color"], 0xFF7F8A98)
            self.assertEqual(st["text1Color"]["value"], 0xFF7F8A98)
            self.assertTrue(st["disableComponent"])
            self.assertFalse(btn["pageFlipEnabled"])

        # Brightened secondary and disabled arrow text/icon colors.
        disabled_arrow = by_path["NHD_Z_Z_PREV"]["button"]["statuses"][1]
        self.assertEqual(disabled_arrow["backgroundFillOpacity"], 45)
        self.assertEqual(disabled_arrow["icon"]["color"], 0xFF9EA8B6)
        self.assertEqual(disabled_arrow["text2Color"]["value"], 0xFF9EA8B6)

    def test_card_grids_on_walls_and_scenes(self) -> None:
        pages = self._pages()
        for cid, prefix, label in (("P4", "NHD_VW_W", "Wall"), ("P5", "NHD_VW_SC", "Scene")):
            by_path = {el["button"]["path"]: el for el in pages[cid]}
            prev = by_path[f"{prefix}_PREV"]["position"]
            nxt = by_path[f"{prefix}_NEXT"]["position"]
            self.assertEqual([round(v) for v in prev], [92, 132, 174, 732])
            self.assertEqual([round(v) for v in nxt], [1162, 132, 1244, 732])
            for i in range(1, 7):
                el = by_path[f"{prefix}{i}"]
                left, top, right, bottom = el["position"]
                self.assertAlmostEqual(right - left, 308.0, places=3)
                self.assertAlmostEqual(bottom - top, 292.0, places=3)
                btn = el["button"]
                self.assertTrue(btn["allowingDynamicText"])
                self.assertEqual([st["id"] for st in btn["statuses"]], [1, 2, 3])
                self.assertEqual(btn["statuses"][0]["text1"], f"{label} {i}")
                self.assertEqual(btn["statuses"][0]["icon"]["name"], "btn-multiview")
                self.assertEqual(btn["statuses"][1]["backgroundFill"]["value"], 0xFF0B3530)
                self.assertEqual(btn["statuses"][1]["text1Color"]["value"], 0xFF2DFFD8)

    def test_wall_routing_matches_zones_geometry(self) -> None:
        pages = self._pages()
        p3 = {el["button"]["path"]: el["position"] for el in pages["P3"]}
        p6 = {el["button"]["path"]: el["position"] for el in pages["P6"]}
        pairs = [("NHD_Z_Z_PREV", "NHD_VW_TG_PREV"), ("NHD_Z_Z_NEXT", "NHD_VW_TG_NEXT")]
        pairs += [(f"NHD_Z_Z{i}", f"NHD_VW_TG{i}") for i in range(1, 7)]
        pairs += [("NHD_Z_SRC_PREV", "NHD_VW_SRC_PREV"), ("NHD_Z_SRC_NEXT", "NHD_VW_SRC_NEXT")]
        pairs += [(f"NHD_Z_SRC{i}", f"NHD_VW_SRC{i}") for i in range(1, 5)]
        for p3_path, p6_path in pairs:
            self.assertEqual(p3[p3_path], p6[p6_path], f"{p3_path} vs {p6_path}")
        for page, source, output in (("P3", "Z_SRC", "Z_Z"), ("P9", "Z9_SRC", "Z_D"), ("P6", "VW_SRC", "VW_TG")):
            for element in pages[page]:
                path = element["button"]["path"]
                if path.startswith("NHD_" + source):
                    self.assertLessEqual(round(element["position"][2]), 416, path)
                if path.startswith("NHD_" + output) and path[-1].isdigit():
                    self.assertGreaterEqual(round(element["position"][0]), 436, path)

        by_path = self._by_path()
        target = by_path["NHD_VW_TG1"]["button"]
        self.assertEqual([st["id"] for st in target["statuses"]], [1, 2, 3])
        self.assertEqual(target["statuses"][1]["backgroundFill"]["value"], 0xFF0B3530)
        self.assertEqual(target["statuses"][1]["icon"]["color"], 0xFF2DFFD8)

        p9 = {el["button"]["path"]: el["position"] for el in pages["P9"]}
        for suffix in ("_PREV", "1", "2", "3", "4", "_NEXT"):
            self.assertEqual(p9["NHD_Z9_SRC" + suffix], p3["NHD_Z_SRC" + suffix])
        self.assertEqual(round(p9["NHD_Z_D4"][3]), 630)
        self.assertNotIn("P9_MODE_VW", p9)
        self.assertEqual([round(v) for v in p9["NHD_Z_DISP_ON"]], [436, 642, 834, 732])
        self.assertEqual([round(v) for v in p9["NHD_Z_DISP_OFF"]], [846, 642, 1244, 732])
        self.assertEqual([round(v) for v in p9["NHD_Z_ZONE_ON"]], [318, 24, 773, 116])
        self.assertEqual([round(v) for v in p9["NHD_Z_ZONE_OFF"]], [789, 24, 1244, 116])

    def test_text_fits_every_button_and_status(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                panel = nhd_panel_layout.build_nhd_panel(
                    self.base_panel, include_videowall=include_videowall
                )
                checked = 0
                for page in panel["pages"]:
                    for el in page["layout"]["elements"]:
                        path = el["button"]["path"]
                        samples = nhd_panel_layout.runtime_text_samples(path)
                        self.assertEqual(
                            nhd_panel_layout.check_button_text_fit(el, samples), [], path
                        )
                        # Realistic max-length runtime labels for the buttons that receive them.
                        extras = [extra for applies, extra in (
                            (path in nhd_panel_layout.BACK_PATHS, ("Back", "Hold: Lock")),
                            (path[-1].isdigit() and path.startswith("NHD_"), ("Combined", "Multiview")),
                            (path.endswith(("_UP", "_DN", "_PREV", "_NEXT")), ("", "1/1")),
                        ) if applies]
                        self.assertEqual(
                            nhd_panel_layout.check_button_text_fit(el, extras), [], path
                        )
                        checked += len(el["button"]["statuses"])
                self.assertGreater(checked, 50)
                self.assertEqual(nhd_panel_layout.check_panel_text_fit(panel), [])

        # Runtime samples cover pagers, slots, cards, Back, Home, Service and both PIN displays.
        for path in ("NHD_Z_Z_PREV", "NHD_Z_D_NEXT", "NHD_Z_SRC3", "NHD_Z_DISP_ON",
                     "NHD_Z_ZONE_OFF", "NHD_Z_BACK", "NHD_VW_W_NEXT", "NHD_VW_SC6",
                     "NHD_VW_TG2", "NHD_VW_SRC4", "NHD_VW_BACK_SC", "LOCK1_PIN",
                     "NHD_HOME_STATUS", "NHD_HOME_DISP_ON", "NHD_HOME_DISP_OFF",
                     "NHD_SVC_CAT_PREV", "NHD_SVC_CAT1", "NHD_SVC_TGT1", "NHD_SVC_BACK",
                     "LOCK2_PIN"):
            self.assertTrue(nhd_panel_layout.runtime_text_samples(path), path)

    def test_page_button_limit_enforced(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel)
        self.assertEqual(nhd_panel_layout.check_page_button_limits(panel), [])
        bad = json.loads(json.dumps(panel))
        extra = json.loads(json.dumps(bad["pages"][3]["layout"]["elements"][0]))
        bad["pages"][3]["layout"]["elements"].extend([extra, extra])
        errors = nhd_panel_layout.check_page_button_limits(bad)
        self.assertEqual(len(errors), 1)
        self.assertIn("P9", errors[0])
        self.assertIn("19", errors[0])
        orig = nhd_panel_layout.MAX_BUTTONS_PER_PAGE
        try:
            nhd_panel_layout.MAX_BUTTONS_PER_PAGE = 17
            with self.assertRaises(ValueError):
                nhd_panel_layout.build_nhd_panel(self.base_panel)
        finally:
            nhd_panel_layout.MAX_BUTTONS_PER_PAGE = orig

    def test_text_fit_detects_overflow(self) -> None:
        el = self._by_path()["NHD_Z_Z1"]
        errors = nhd_panel_layout.check_button_text_fit(el, [("X" * 40, "")])
        self.assertTrue(any("width" in e for e in errors), errors)
        tall = json.loads(json.dumps(el))
        tall["button"]["statuses"][0]["text1FontSize"] = 120
        errors = nhd_panel_layout.check_button_text_fit(tall)
        self.assertTrue(any("height" in e for e in errors), errors)
        with self.assertRaises(ValueError):
            nhd_panel_layout.build_nhd_panel(self.base_panel, title="T" * 60)

    def test_keypad_digits_size_and_font(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel)
        for pid, prefix in (("P2", "LOCK1"), ("P8", "LOCK2")):
            pg = next(p for p in panel["pages"] if p["tab"]["componentID"] == pid)
            by_path = {el["button"]["path"]: el for el in pg["layout"]["elements"]}
            for digit in range(10):
                el = by_path[f"{prefix}_K{digit}"]
                left, top, right, bottom = el["position"]
                self.assertGreaterEqual(right - left, 360.0)
                self.assertGreaterEqual(bottom - top, 128.0)
                self.assertGreaterEqual(el["button"]["statuses"][0]["text1FontSize"], 68)

    @unittest.skipUnless(VALIDATE_WTP_PATH.is_file(), "vendor validate-wtp.py not unpacked")
    def test_validate_wtp_passes(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                panel = nhd_panel_layout.build_nhd_panel(
                    self.base_panel, include_videowall=include_videowall
                )
                panel["device"]["ip"] = "192.0.2.1"
                with tempfile.TemporaryDirectory(prefix="nhd-panel-test.") as tmp:
                    panel_file = Path(tmp) / "panel.json"
                    panel_file.write_text(json.dumps(panel, indent=2), encoding="utf-8")
                    result = subprocess.run(
                        [sys.executable, "-I", str(VALIDATE_WTP_PATH), str(panel_file)],
                        capture_output=True,
                        text=True,
                    )
                    self.assertEqual(
                        result.returncode,
                        0,
                        f"validate-wtp.py failed:\n{result.stdout}\n{result.stderr}",
                    )

    def test_check_compares_entire_output_without_writing(self) -> None:
        with tempfile.TemporaryDirectory(prefix="nhd-panel-check.") as tmp:
            out = Path(tmp) / "panels" / "demo.panel.json"
            args = [
                "--base", str(REPO_ROOT / "sites/lock-demo/panel-base.json"),
                "--background", str(REPO_ROOT / "assets/panel-backgrounds/wyrestorm-dark.jpg"),
                "--out", str(out), "--no-videowall",
            ]
            with redirect_stderr(io.StringIO()) as errors:
                self.assertEqual(nhd_panel_layout.main(args + ["--check"]), 1)
            self.assertIn(str(out), errors.getvalue())
            self.assertFalse(out.parent.exists())

            self.assertEqual(nhd_panel_layout.main(args), 0)
            self.assertEqual(nhd_panel_layout.main(args + ["--check"]), 0)
            generated = out.read_bytes()
            for field in ("pages", "theme"):
                with self.subTest(field=field):
                    panel = json.loads(generated)
                    if field == "pages":
                        panel["pages"][0]["layout"]["elements"][0]["button"]["statuses"][0]["text1"] += "!"
                    else:
                        panel["theme"]["name"] += "!"
                    edited = (json.dumps(panel, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
                    out.write_bytes(edited)
                    with redirect_stderr(io.StringIO()) as errors:
                        self.assertEqual(nhd_panel_layout.main(args + ["--check"]), 1)
                    self.assertIn("regenerate", errors.getvalue())
                    self.assertEqual(out.read_bytes(), edited)

    def test_cli_generates_panel(self) -> None:
        with tempfile.TemporaryDirectory(prefix="nhd-panel-cli.") as tmp:
            out_path = Path(tmp) / "out.panel.json"
            rc = nhd_panel_layout.main([
                "--base", str(BASE_PANEL_PATH),
                "--out", str(out_path),
                "--title", "Demo Room",
                "--subtitle", "Unlock to route",
                "--no-videowall",
            ])
            self.assertEqual(rc, 0)
            generated = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(len(generated["pages"]), 6)
            self.assertEqual(
                generated["pages"][0]["layout"]["elements"][0]["button"]["statuses"][0]["text1"],
                "Demo Room",
            )
            self.assertEqual(panel_source.manifest_from_panel(generated)["tpId"], "1")


if __name__ == "__main__":
    unittest.main()
