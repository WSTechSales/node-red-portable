"""Unit tests for tools/nhd_panel_layout.py (stdlib only; runs under unittest and pytest)."""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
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

    def test_geometry_safe_frame_and_element_counts(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                panel = nhd_panel_layout.build_nhd_panel(
                    self.base_panel, include_videowall=include_videowall
                )
                pages = panel["pages"]
                self.assertEqual(len(pages), 4 if include_videowall else 3)

                expected_counts = {"P1": 2, "P2": 13, "P3": 17 if include_videowall else 16}
                if include_videowall:
                    expected_counts["P4"] = 18

                for page in pages:
                    cid = page["tab"]["componentID"]
                    elements = page["layout"]["elements"]
                    self.assertLessEqual(len(elements), 18)
                    self.assertEqual(len(elements), expected_counts[cid])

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
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=True)
        icon_count = 0
        for page in panel["pages"]:
            cid = page["tab"]["componentID"]
            for el in page["layout"]["elements"]:
                btn = el["button"]
                path = btn["path"]
                for st in btn["statuses"]:
                    icon = st.get("icon")
                    if icon is None:
                        continue
                    icon_count += 1
                    self.assertEqual(icon.get("type"), "svg", f"Bad icon type on {cid}/{path}")
                    self.assertIsInstance(icon.get("name"), str)
                    self.assertTrue(icon["name"], f"Empty icon name on {cid}/{path}")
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

        self.assertGreater(icon_count, 50)

        # Verify empty slots (status 3) have icon=None and icon-only pager arrows have text1="".
        arrow_paths = {
            "NHD_IN_UP", "NHD_IN_DN", "NHD_OUT_PREV", "NHD_OUT_NEXT",
            "NHD_VW_SC_UP", "NHD_VW_SC_DN",
            "NHD_VW_IN_UP", "NHD_VW_IN_DN",
            "NHD_VW_LS_UP", "NHD_VW_LS_DN",
        }
        seen_arrows: Set[str] = set()
        for page in panel["pages"]:
            for el in page["layout"]["elements"]:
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

        expected_statuses: Dict[str, List[int]] = {
            "P1_TITLE": [1],
            "LOCK1_OPEN": [1],
            "LOCK1_PIN": [1, 2],
            "LOCK1_BACK": [1],
            "LOCK1_DEL": [1],
            **{f"LOCK1_K{d}": [1] for d in range(10)},
            "NHD_BACK": [1],
            "P3_MODE_DISP": [1],
            "P3_MODE_VW": [1],
            "NHD_IN_UP": [1, 2],
            "NHD_IN_DN": [1, 2],
            **{f"NHD_IN{i}": [1, 2, 3] for i in range(1, 5)},
            "NHD_OUT_PREV": [1, 2],
            "NHD_OUT_NEXT": [1, 2],
            **{f"NHD_OUT{i}": [1, 2, 3] for i in range(1, 7)},
            "NHD_VW_BACK": [1],
            "P4_MODE_DISP": [1],
            "P4_MODE_VW": [1],
            "NHD_VW_WALL": [1, 2],
            "NHD_VW_SC_UP": [1, 2],
            "NHD_VW_SC_DN": [1, 2],
            **{f"NHD_VW_SC{i}": [1, 2, 3] for i in range(1, 3)},
            "NHD_VW_IN_UP": [1, 2],
            "NHD_VW_IN_DN": [1, 2],
            **{f"NHD_VW_IN{i}": [1, 2, 3] for i in range(1, 4)},
            "NHD_VW_LS_UP": [1, 2],
            "NHD_VW_LS_DN": [1, 2],
            **{f"NHD_VW_LS{i}": [1, 2, 3] for i in range(1, 4)},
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
        self.assertIn("LOCK1_OPEN", manifest["buttons"])
        self.assertIn("NHD_BACK", manifest["buttons"])
        self.assertIn("NHD_IN1", manifest["buttons"])

        # Without Video Wall, NHD_BACK must locally pageFlip to P1 so P3 has a local pageFlip.
        p3 = next(p for p in panel["pages"] if p["tab"]["componentID"] == "P3")
        nhd_back = next(el for el in p3["layout"]["elements"] if el["button"]["path"] == "NHD_BACK")
        self.assertTrue(nhd_back["button"]["pageFlipEnabled"])
        self.assertEqual(nhd_back["button"]["pageFlipToId"], "P1")

    def test_back_buttons_defer_to_flow_when_videowall_present(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=True)
        p3 = next(p for p in panel["pages"] if p["tab"]["componentID"] == "P3")
        p4 = next(p for p in panel["pages"] if p["tab"]["componentID"] == "P4")
        nhd_back = next(el for el in p3["layout"]["elements"] if el["button"]["path"] == "NHD_BACK")
        vw_back = next(el for el in p4["layout"]["elements"] if el["button"]["path"] == "NHD_VW_BACK")
        self.assertFalse(nhd_back["button"]["pageFlipEnabled"])
        self.assertFalse(vw_back["button"]["pageFlipEnabled"])

    def test_no_lock_bypass_via_local_page_flip(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                panel = nhd_panel_layout.build_nhd_panel(
                    self.base_panel, include_videowall=include_videowall
                )
                edges: Dict[str, Set[str]] = {}
                for page in panel["pages"]:
                    cid = page["tab"]["componentID"]
                    targets: Set[str] = set()
                    for el in page["layout"]["elements"]:
                        btn = el["button"]
                        if btn.get("pageFlipEnabled") and btn.get("pageFlipToId"):
                            targets.add(btn["pageFlipToId"])
                    edges[cid] = targets

                # BFS from P1: neither P1 nor P2 may locally pageFlip to P3 or P4.
                visited: Set[str] = set()
                stack = ["P1"]
                while stack:
                    cur = stack.pop()
                    if cur in visited:
                        continue
                    visited.add(cur)
                    stack.extend(edges.get(cur, set()) - visited)

                self.assertNotIn("P3", visited)
                self.assertNotIn("P4", visited)
                self.assertEqual(visited, {"P1", "P2"})

    def test_every_element_has_unique_non_empty_path(self) -> None:
        for include_videowall in (True, False):
            with self.subTest(include_videowall=include_videowall):
                panel = nhd_panel_layout.build_nhd_panel(
                    self.base_panel, include_videowall=include_videowall
                )
                seen: Set[str] = set()
                for page in panel["pages"]:
                    cid = page["tab"]["componentID"]
                    for el in page["layout"]["elements"]:
                        path = el["button"].get("path", "")
                        self.assertIsInstance(path, str)
                        self.assertTrue(
                            path.strip(),
                            f"Empty button.path on {cid} ({el['button'].get('name')!r})",
                        )
                        self.assertNotIn(path, seen, f"Duplicate button.path {path!r} on {cid}")
                        seen.add(path)

                self.assertIn("P1_TITLE", seen)
                self.assertIn("P3_MODE_DISP", seen)
                if include_videowall:
                    self.assertIn("P3_MODE_VW", seen)
                    self.assertIn("P4_MODE_DISP", seen)
                    self.assertIn("P4_MODE_VW", seen)
                else:
                    self.assertNotIn("P3_MODE_VW", seen)

    def test_top_bar_spacing_and_ux_styling(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel, include_videowall=True)
        by_page = {p["tab"]["componentID"]: p["layout"]["elements"] for p in panel["pages"]}

        # Top bar y=24..108 (height 84), main content y=124..732 on P3 and P4.
        for cid, top_paths in (
            ("P3", {"NHD_BACK", "P3_MODE_DISP", "P3_MODE_VW"}),
            ("P4", {"NHD_VW_BACK", "P4_MODE_DISP", "P4_MODE_VW", "NHD_VW_WALL"}),
        ):
            for el in by_page[cid]:
                path = el["button"]["path"]
                _, top, _, bottom = el["position"]
                if path in top_paths:
                    self.assertAlmostEqual(top, 24.0, places=3, msg=f"{cid}/{path} top")
                    self.assertAlmostEqual(bottom, 108.0, places=3, msg=f"{cid}/{path} bottom")
                else:
                    self.assertGreaterEqual(top, 124.0 - EPS, msg=f"{cid}/{path} overlaps top bar")
                    self.assertLessEqual(bottom, 732.0 + EPS, msg=f"{cid}/{path} below safe frame")

        all_els = {el["button"]["path"]: el for els in by_page.values() for el in els}

        # High-contrast Back buttons on P3 and P4.
        for back_path in ("NHD_BACK", "NHD_VW_BACK"):
            st = all_els[back_path]["button"]["statuses"][0]
            self.assertEqual(st["backgroundFill"]["value"], 0xFF363E4B)
            self.assertEqual(st["backgroundFillOpacity"], 98)
            self.assertEqual(st["icon"]["name"], "btn-left-arrow")
            self.assertEqual(st["icon"]["color"], 0xFFFFFFFF)
            self.assertEqual(st["text1"], "Back")
            self.assertEqual(st["text1FontSize"], 24)
            self.assertEqual(st["text1Color"]["value"], 0xFFFFFFFF)
            self.assertEqual(st["text2"], "Hold to lock")
            self.assertEqual(st["text2FontSize"], 15)
            self.assertEqual(st["text2Color"]["value"], 0xFFD0D7E2)

        # Clean mode tabs without redundant subtitles.
        for tab_path in ("P3_MODE_DISP", "P3_MODE_VW", "P4_MODE_DISP", "P4_MODE_VW"):
            st = all_els[tab_path]["button"]["statuses"][0]
            self.assertEqual(st["text1FontSize"], 26)
            self.assertEqual(st["text2"], "")

        # Brightened secondary and disabled arrow text/icon colors.
        self.assertEqual(nhd_panel_layout.WS_TEXT_SECONDARY["value"], 0xFFC8D0DA)
        self.assertEqual(nhd_panel_layout.WS_TEXT_DISABLED["value"], 0xFF9EA8B6)
        disabled_arrow = all_els["NHD_IN_UP"]["button"]["statuses"][1]
        self.assertEqual(disabled_arrow["backgroundFillOpacity"], 45)
        self.assertEqual(disabled_arrow["icon"]["color"], 0xFF9EA8B6)
        self.assertEqual(disabled_arrow["text2Color"]["value"], 0xFF9EA8B6)

        # NHD_VW_WALL interactive (status 1) vs single-wall disabled (status 2).
        wall_s1, wall_s2 = all_els["NHD_VW_WALL"]["button"]["statuses"]
        self.assertFalse(wall_s1["disableComponent"])
        self.assertEqual(wall_s1["backgroundFill"]["value"], 0xFF20665A)
        self.assertEqual(wall_s1["backgroundFillOpacity"], 95)
        self.assertEqual(wall_s1["icon"]["name"], "btn-multiview")
        self.assertEqual(wall_s1["icon"]["color"], 0xFF2DFFD8)
        self.assertEqual(wall_s1["text1"], "Video Wall")
        self.assertEqual(wall_s1["text1FontSize"], 22)
        self.assertEqual(wall_s1["text1Color"]["value"], 0xFFFFFFFF)
        self.assertEqual(wall_s1["text2"], "Switch wall")
        self.assertEqual(wall_s1["text2FontSize"], 15)
        self.assertEqual(wall_s1["text2Color"]["value"], 0xFFD0D7E2)

        self.assertTrue(wall_s2["disableComponent"])
        self.assertEqual(wall_s2["backgroundFill"]["value"], 0xFF20232A)
        self.assertEqual(wall_s2["backgroundFillOpacity"], 88)
        self.assertEqual(wall_s2["icon"]["color"], 0xFFC8D0DA)
        self.assertEqual(wall_s2["text1"], "Video Wall")
        self.assertEqual(wall_s2["text1FontSize"], 22)
        self.assertEqual(wall_s2["text1Color"]["value"], 0xFFC8D0DA)
        self.assertEqual(wall_s2["text2"], "Video Wall")
        self.assertEqual(wall_s2["text2FontSize"], 15)
        self.assertEqual(wall_s2["text2Color"]["value"], 0xFF9EA8B6)

    def test_keypad_digits_size_and_font(self) -> None:
        panel = nhd_panel_layout.build_nhd_panel(self.base_panel)
        p2 = next(p for p in panel["pages"] if p["tab"]["componentID"] == "P2")
        by_path = {el["button"]["path"]: el for el in p2["layout"]["elements"]}

        for digit in range(10):
            el = by_path[f"LOCK1_K{digit}"]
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
            self.assertEqual(len(generated["pages"]), 3)
            self.assertEqual(
                generated["pages"][0]["layout"]["elements"][0]["button"]["statuses"][0]["text1"],
                "Demo Room",
            )
            self.assertEqual(panel_source.manifest_from_panel(generated)["tpId"], "1")


if __name__ == "__main__":
    unittest.main()
