"""Unit tests for tools/panel_source.py (Python 3.9+ stdlib only)."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Dict, List, Optional

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import panel_source


def _button(path: Optional[str], kind: str = "setAndGet", statuses: Any = None) -> Dict[str, Any]:
    ids = [1, 2] if statuses is None else statuses
    return {"button": {"type": kind, "path": path, "statuses": [{"id": i} for i in ids] if isinstance(ids, list) else ids}}


def _panel(*pages: List[Dict[str, Any]], tp_id: str = "7") -> Dict[str, Any]:
    return {
        "fileVersion": 0,
        "pages": [{"tab": {"name": f"P{n}"}, "layout": {"elements": els}} for n, els in enumerate(pages, 1)],
        "device": {"uuid": "", "ip": "192.0.2.1", "port": 8899, "tpID": tp_id, "username": "admin", "password": "secret"},
    }


class ManifestFromPanelTests(unittest.TestCase):
    def test_maps_button_types_and_status_ids(self) -> None:
        panel = _panel([_button("BTN1-1"), _button("VOL", "volume", [1]), _button("BTN1-2", statuses=[1, 2, 3])])
        self.assertEqual(
            panel_source.manifest_from_panel(panel),
            {
                "tpId": "7",
                "buttons": {
                    "BTN1-1": {"type": "Button", "statuses": [1, 2]},
                    "VOL": {"type": "Slider", "statuses": [1]},
                    "BTN1-2": {"type": "Button", "statuses": [1, 2, 3]},
                },
            },
        )

    def test_collects_buttons_across_pages_and_skips_elements_without_a_path(self) -> None:
        panel = _panel([_button("A"), {"button": None}, _button("")], [_button("B")])
        self.assertEqual(list(panel_source.manifest_from_panel(panel)["buttons"]), ["A", "B"])

    def test_empty_string_statuses_become_an_empty_list(self) -> None:
        panel = _panel([_button("A", statuses="")])
        self.assertEqual(panel_source.manifest_from_panel(panel)["buttons"]["A"]["statuses"], [])

    def test_same_path_on_two_pages_is_fine_when_identical(self) -> None:
        panel = _panel([_button("NAV")], [_button("NAV")])
        self.assertEqual(list(panel_source.manifest_from_panel(panel)["buttons"]), ["NAV"])

    def test_same_path_with_different_statuses_is_rejected(self) -> None:
        panel = _panel([_button("NAV", statuses=[1, 2])], [_button("NAV", statuses=[1])])
        with self.assertRaisesRegex(ValueError, "NAV"):
            panel_source.manifest_from_panel(panel)

    def test_unsupported_button_type_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "dragLayout"):
            panel_source.manifest_from_panel(_panel([_button("A", "dragLayout")]))

    def test_empty_tp_id_is_rejected(self) -> None:
        with self.assertRaisesRegex(ValueError, "tpID"):
            panel_source.manifest_from_panel(_panel([_button("A")], tp_id=""))

    def test_rendered_manifest_is_json_with_one_button_per_line(self) -> None:
        manifest = panel_source.manifest_from_panel(_panel([_button("A"), _button("B", "volume", [1])]))
        text = panel_source.render_manifest(manifest)
        self.assertEqual(json.loads(text), manifest)
        self.assertIn('    "A": { "type": "Button", "statuses": [1, 2] },\n', text)
        self.assertEqual(json.loads(panel_source.render_manifest({"tpId": "1", "buttons": {}})), {"tpId": "1", "buttons": {}})


class CredentialTests(unittest.TestCase):
    def test_blank_credentials_clears_only_ip_username_password(self) -> None:
        panel = _panel([_button("A")])
        blanked = panel_source.blank_credentials(panel)
        self.assertEqual(
            blanked["device"], {"uuid": "", "ip": "", "port": 8899, "tpID": "7", "username": "", "password": ""}
        )
        self.assertEqual(panel["device"]["password"], "secret")
        self.assertEqual(blanked["pages"], panel["pages"])

    def test_inject_env_uses_plugin_env_convention(self) -> None:
        env = {"nodeRed": {"host": "10.0.0.5"}, "devices": {"touch-panel": {"username": "u", "password": "p"}}}
        device = panel_source.inject_env(panel_source.blank_credentials(_panel([_button("A")])), env)["device"]
        self.assertEqual((device["ip"], device["username"], device["password"]), ("10.0.0.5", "u", "p"))

    def test_inject_env_requires_the_syn_ctl_host(self) -> None:
        with self.assertRaisesRegex(ValueError, "nodeRed.host"):
            panel_source.inject_env(_panel([_button("A")]), {"nodeRed": {"host": ""}})


class CheckPanelsDirTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.dir = Path(self._tmp.name)
        self.panel = panel_source.blank_credentials(_panel([_button("A"), _button("B")]))
        self.write_source(self.panel)
        self.write_manifest(panel_source.manifest_from_panel(self.panel))

    def write_source(self, panel: Dict[str, Any]) -> None:
        (self.dir / "main.panel.json").write_text(panel_source.dump_json(panel), encoding="utf-8")

    def write_manifest(self, manifest: Dict[str, Any]) -> None:
        (self.dir / "main.json").write_text(panel_source.render_manifest(manifest), encoding="utf-8")

    def test_matching_manifest_and_blank_source_pass(self) -> None:
        self.assertEqual(panel_source.check_panels_dir(self.dir), [])

    def test_hand_edited_manifest_fails(self) -> None:
        manifest = panel_source.manifest_from_panel(self.panel)
        manifest["buttons"]["A"]["statuses"].append(3)
        self.write_manifest(manifest)
        errors = panel_source.check_panels_dir(self.dir)
        self.assertEqual(len(errors), 1)
        self.assertIn("main.json", errors[0])

    def test_missing_manifest_fails(self) -> None:
        (self.dir / "main.json").unlink()
        self.assertEqual(len(panel_source.check_panels_dir(self.dir)), 1)

    def test_source_with_a_password_fails_without_printing_it(self) -> None:
        self.panel["device"]["password"] = "hunter2"
        self.write_source(self.panel)
        errors = panel_source.check_panels_dir(self.dir)
        self.assertEqual(len(errors), 1)
        self.assertIn("device.password", errors[0])
        self.assertNotIn("hunter2", errors[0])

    def test_manifests_without_a_source_are_ignored(self) -> None:
        (self.dir / "hand-written.json").write_text('{"tpId": "2", "buttons": {}}', encoding="utf-8")
        self.assertEqual(panel_source.check_panels_dir(self.dir), [])




class StrayPasswordTest(unittest.TestCase):
    def test_trigger_password_is_reported_by_path_and_device_password_is_not(self) -> None:
        panel = _panel([_button("A")])
        panel["triggers"] = [{"ip": "192.0.2.9", "username": "u", "password": "hunter2"}]
        self.assertEqual(panel_source.stray_passwords(panel), ["triggers[0].password"])

    def test_empty_trigger_password_is_fine(self) -> None:
        panel = _panel([_button("A")])
        panel["triggers"] = [{"password": ""}]
        self.assertEqual(panel_source.stray_passwords(panel), [])


class WtpTargetTest(unittest.TestCase):
    def test_placeholder_address_builds_a_preview_file(self) -> None:
        src = Path("sites/x/panels/room.panel.json")
        self.assertEqual(panel_source.wtp_target(src, "192.0.2.1").name, "room.preview.wtp")

    def test_real_address_or_hostname_builds_the_pushable_file(self) -> None:
        src = Path("sites/x/panels/room.panel.json")
        self.assertEqual(panel_source.wtp_target(src, "192.168.1.254").name, "room.wtp")
        self.assertEqual(panel_source.wtp_target(src, "synctl.local").name, "room.wtp")


FAKE_CLI = """#!/usr/bin/env python3
import json, os, sys
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps(args) + "\\n")
mode = os.environ.get("FAKE_MODE", "")
if args[:2] == ["device", "health"]:
    sys.exit(1 if "health-fail" in mode else 0)
if args[:2] == ["device", "config-info"]:
    print("未保存更改: " + ("是" if "unsaved" in mode else "否"))
    sys.exit(0)
if args[0] == "load":
    sys.exit(1 if "load-fail" in mode else 0)
if args[0] == "push":
    if "push-fail" in mode:
        print("panel said no", file=sys.stderr)
        sys.exit(1)
    sys.exit(0)
sys.exit(2)
"""

WTP_BYTES = b"\x00encrypted wtp bytes\xff"


class PushTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        root = Path(self._tmp.name)
        self.site = root / "site"
        self.panels = self.site / "panels"
        self.panels.mkdir(parents=True)
        self.log = root / "calls.log"
        cli = root / "fake-touch-ctl-cli.py"
        cli.write_text(FAKE_CLI, encoding="utf-8")
        self.set_env({"TOUCH_CTL_CLI": str(cli), "FAKE_LOG": str(self.log), "FAKE_MODE": ""})
        self.write_env({"agentDeploy": True, "devices": {"touch-panel": {"host": "10.0.0.9"}}})
        self.write_panel("room")

    def set_env(self, values: Dict[str, str]) -> None:
        saved = {k: os.environ.get(k) for k in values}
        os.environ.update(values)

        def restore() -> None:
            for key, old in saved.items():
                if old is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = old

        self.addCleanup(restore)

    def write_env(self, env: Dict[str, Any]) -> None:
        (self.site / "env.json").write_text(json.dumps(env), encoding="utf-8")

    def write_panel(self, name: str, suffix: str = ".wtp", age: int = 0) -> Path:
        """A source plus a built file; age > 0 makes the build that many seconds older than the source."""
        source = self.panels / (name + ".panel.json")
        source.write_text("{}", encoding="utf-8")
        wtp = self.panels / (name + suffix)
        wtp.write_bytes(WTP_BYTES)
        os.utime(source, (1_000_000, 1_000_000))
        os.utime(wtp, (1_000_000 - age, 1_000_000 - age))
        return wtp

    def push(self, *extra: str, mode: str = "", site_args: Optional[List[str]] = None) -> "tuple[int, str, str]":
        os.environ["FAKE_MODE"] = mode
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = panel_source.main(["push", *(site_args or [str(self.site)]), *extra])
        return code, out.getvalue(), err.getvalue()

    def calls(self) -> List[List[str]]:
        if not self.log.exists():
            return []
        return [json.loads(line) for line in self.log.read_text(encoding="utf-8").splitlines()]

    def test_happy_path_checks_then_loads_content_then_pushes_to_the_panel(self) -> None:
        code, out, _ = self.push()
        self.assertEqual(code, 0)
        content = base64.b64encode(WTP_BYTES).decode()
        self.assertEqual(
            self.calls(),
            [
                ["device", "health"],
                ["device", "config-info"],
                ["load", "--content", content],
                ["push", "--target-host", "10.0.0.9", "--timeout", "30"],
            ],
        )
        self.assertIn("10.0.0.9", out)
        self.assertNotIn(content, out)

    def test_never_uses_direct_or_a_file_path(self) -> None:
        self.push()
        flat = [a for call in self.calls() for a in call]
        self.assertNotIn("--direct", flat)
        self.assertFalse(any(str(self.panels) in a for a in flat))

    def test_refuses_without_agent_deploy_or_yes_and_calls_nothing(self) -> None:
        self.write_env({"devices": {"touch-panel": {"host": "10.0.0.9"}}})
        code, _, err = self.push()
        self.assertEqual(code, 3)
        self.assertIn("--yes", err)
        self.assertEqual(self.calls(), [])

    def test_yes_allows_a_site_that_is_not_a_bench_controller(self) -> None:
        self.write_env({"agentDeploy": False, "devices": {"touch-panel": {"host": "10.0.0.9"}}})
        self.assertEqual(self.push("--yes")[0], 0)
        self.assertEqual(self.calls()[-1][0], "push")

    def test_unsaved_designer_changes_refuse_before_load(self) -> None:
        code, _, err = self.push(mode="unsaved")
        self.assertEqual(code, 3)
        self.assertIn("unsaved", err)
        self.assertEqual([c[:2] for c in self.calls()], [["device", "health"], ["device", "config-info"]])

    def test_designer_not_running_refuses_with_a_clear_message(self) -> None:
        code, _, err = self.push(mode="health-fail")
        self.assertEqual(code, 3)
        self.assertIn("Synergy Designer", err)
        self.assertEqual(self.calls(), [["device", "health"]])

    def test_load_failure_exits_1_and_does_not_push(self) -> None:
        self.assertEqual(self.push(mode="load-fail")[0], 1)
        self.assertNotIn("push", [c[0] for c in self.calls()])

    def test_push_failure_exits_1_with_the_cli_message(self) -> None:
        code, _, err = self.push(mode="push-fail")
        self.assertEqual(code, 1)
        self.assertIn("panel said no", err)

    def test_preview_wtp_is_refused(self) -> None:
        (self.panels / "room.wtp").unlink()
        self.write_panel("room", ".preview.wtp")
        code, _, err = self.push()
        self.assertEqual(code, 3)
        self.assertIn("preview", err)
        self.assertEqual(self.calls(), [])

    def test_named_preview_wtp_is_refused_even_when_a_real_one_exists(self) -> None:
        self.write_panel("room", ".preview.wtp")
        self.assertEqual(self.push("--panel", "room.preview")[0], 3)
        self.assertEqual(self.calls(), [])

    def test_missing_wtp_tells_the_user_to_build(self) -> None:
        (self.panels / "room.wtp").unlink()
        code, _, err = self.push()
        self.assertEqual(code, 3)
        self.assertIn("panel build", err)
        self.assertEqual(self.calls(), [])

    def test_stale_wtp_older_than_its_source_is_refused(self) -> None:
        self.write_panel("room", age=60)
        code, _, err = self.push()
        self.assertEqual(code, 3)
        self.assertIn("stale", err)
        self.assertEqual(self.calls(), [])

    def test_two_wtp_files_need_panel_to_choose(self) -> None:
        self.write_panel("lobby")
        code, _, err = self.push()
        self.assertEqual(code, 3)
        self.assertIn("--panel", err)
        self.assertEqual(self.push("--panel", "lobby")[0], 0)

    def test_empty_or_placeholder_panel_host_is_refused(self) -> None:
        for host in ("", "192.0.2.7"):
            self.write_env({"agentDeploy": True, "devices": {"touch-panel": {"host": host}}})
            code, _, err = self.push()
            self.assertEqual(code, 3, host)
            self.assertIn("touch-panel.host", err)
        self.assertEqual(self.calls(), [])


if __name__ == "__main__":
    unittest.main()
