"""Tests for tools/synctl.py against an in-process fake SYN-CTL REST API (stdlib only)."""

from __future__ import annotations

import contextlib
import io
import json
import shutil
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from unittest import mock

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import synctl

REPO_ROOT = TOOLS_DIR.parent
LOCK_DEMO = REPO_ROOT / "sites" / "lock-demo"
API_KEY = "wst_test_key"


class FakeSynCtl:
    """Just enough of the SYN-CTL /api/v1 surface, recording every call."""

    def __init__(self) -> None:
        self.projects: Dict[str, List[Dict[str, Any]]] = {
            "default": [{"id": "old_tab", "type": "tab", "label": "Old room"}, {"id": "old_n", "type": "inject", "z": "old_tab"}]
        }
        self.active = "default"
        self.calls: List[Tuple[str, str, Any]] = []
        self.commits: List[Tuple[str, str]] = []
        self.error_total = 5
        self.stage_status = 200
        self.deploy_status = 200
        self.drop_nodes_on_deploy = 0
        self.errors_on_deploy = 0
        self.state = "running"

    def handle(self, method: str, path: str, body: Any, auth: Optional[str]) -> Tuple[int, Any]:
        self.calls.append((method, path, body))
        if auth != f"Bearer {API_KEY}":
            return 401, {"error": "Invalid API key"}
        route = path.split("?")[0]
        if route == "/api/v1/runtime/status":
            return 200, {"success": True, "data": {"state": self.state, "version": "4.0.9", "nodeCount": 2}}
        if route == "/api/v1/project-manager/projects":
            return 200, {"success": True, "data": {"active": self.active, "projects": list(self.projects)}}
        if route == "/api/v1/flow-manager/flows" and method == "GET":
            return 200, {"success": True, "data": self.projects[self.active]}
        if route == "/api/v1/flow-manager/flows/deploy" and method == "POST":
            if self.deploy_status != 200:
                return self.deploy_status, {"error": "Deployment failed"}
            flows = body["flows"]
            self.projects[self.active] = flows[: len(flows) - self.drop_nodes_on_deploy]
            self.error_total += self.errors_on_deploy
            return 200, {"success": True}
        if route == "/api/v1/project-manager/project" and method == "POST":
            name = body["name"]
            if name in self.projects:
                return 409, {"error": "exists"}
            self.projects[name] = [{"id": "auto_tab", "type": "tab", "label": "Flow 1"}]
            self.active = name
            return 201, {"success": True, "data": {"name": name}}
        if route == "/api/v1/project-manager/active" and method == "PUT":
            self.active = body["projectName"]
            return 200, {"success": True, "data": {"active": self.active}}
        if route.endswith("/git/stage"):
            return self.stage_status, {"success": self.stage_status == 200}
        if route.endswith("/git/commit"):
            project = route.split("/")[5]
            self.commits.append((project, body["message"]))
            return 200, {"success": True, "data": {}}
        if route == "/api/v1/runtime/logs":
            entries = [{"timestamp": "t", "level": "ERROR", "message": "boom"}]
            return 200, {"success": True, "data": {"total": self.error_total, "entries": entries}}
        return 404, {"error": f"no route {method} {route}"}


def _serve(fake: FakeSynCtl) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def _go(self, method: str) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(length)) if length else None
            status, payload = fake.handle(method, self.path, body, self.headers.get("Authorization"))
            raw = json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            self._go("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._go("POST")

        def do_PUT(self) -> None:  # noqa: N802
            self._go("PUT")

        def log_message(self, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    return server


class SynctlTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeSynCtl()
        self.server = _serve(self.fake)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.site = self.tmp / "lock-demo"
        shutil.copytree(LOCK_DEMO / "flows", self.site / "flows")
        shutil.copytree(LOCK_DEMO / "panels", self.site / "panels", ignore=shutil.ignore_patterns("*.wtp"))
        self.flow = json.loads((self.site / "flows" / "lock-demo.json").read_text(encoding="utf-8"))
        self.write_env()
        # No real waiting in tests.
        patcher = mock.patch.object(synctl.time, "sleep", lambda _s: None)
        patcher.start()
        self.addCleanup(patcher.stop)

    def write_env(self, **node_red: Any) -> None:
        env = {
            "name": "lock-demo",
            "agentDeploy": node_red.pop("agentDeploy", True),
            "nodeRed": {"host": "127.0.0.1", "port": self.server.server_port, "tls": False, "apiKey": API_KEY, **node_red},
            "devices": {"touch-panel": {"tpId": "1", "host": "", "username": "", "password": ""}},
        }
        (self.site / "env.json").write_text(json.dumps(env), encoding="utf-8")

    def run_cli(self, *argv: str) -> Tuple[int, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = synctl.main(list(argv))
        return code, out.getvalue()

    def paths(self, method: Optional[str] = None) -> List[str]:
        return [p.split("?")[0] for m, p, _ in self.fake.calls if method is None or m == method]

    # ------------------------------------------------------------ reads

    def test_status_is_read_only_and_reports_drift(self) -> None:
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.paths("POST") + self.paths("PUT"), [])
        self.assertIn("project:  default", out)
        self.assertIn("differs from the live flows", out)
        self.assertIn("only on the controller: Old room", out)

    def test_export_writes_an_importable_flow(self) -> None:
        target = self.tmp / "live.json"
        code, out = self.run_cli("export", str(self.site), "-o", str(target))
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(target.read_text()), self.fake.projects["default"])

    # ------------------------------------------------------------ deploy guards

    def test_foreign_tabs_refuse_without_sending(self) -> None:
        code, out = self.run_cli("deploy", str(self.site))
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("Old room", out)
        self.assertNotIn("/api/v1/flow-manager/flows/deploy", self.paths())
        self.assertEqual(len(list((self.site / "backups").glob("*-backup-default.json"))), 1)

    def test_write_needs_yes_without_agent_deploy(self) -> None:
        self.write_env(agentDeploy=False)
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("--yes", out)
        self.assertEqual(self.fake.calls, [])
        code, out = self.run_cli("deploy", str(self.site), "--force", "--yes")
        self.assertEqual(code, 0, out)

    def test_invalid_flow_is_refused_before_any_request(self) -> None:
        bad = self.flow + [dict(self.flow[-1])]  # a duplicate node ID is a validation error
        (self.site / "flows" / "lock-demo.json").write_text(json.dumps(bad), encoding="utf-8")
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("fails validation", out)
        self.assertEqual(self.fake.calls, [])

    def test_placeholder_host_and_missing_key_are_refused(self) -> None:
        self.write_env(host="192.0.2.1")
        code, out = self.run_cli("status", str(self.site))
        self.assertNotEqual(code, 0)
        self.assertIn("placeholder", out)
        self.write_env(apiKey="")
        code, out = self.run_cli("status", str(self.site))
        self.assertIn("apiKey is empty", out)
        self.assertEqual(self.fake.calls, [])

    def test_bad_key_stops_after_one_call_and_never_tries_auth(self) -> None:
        self.write_env(apiKey="wrong")
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 1, out)
        self.assertIn("rejected the API key", out)
        self.assertEqual(len(self.fake.calls), 1)
        self.assertFalse(any("auth" in p for p in self.paths()))

    def test_client_refuses_auth_endpoints(self) -> None:
        client = synctl.Client("http://127.0.0.1:1/api/v1", API_KEY)
        with self.assertRaises(synctl.SynctlError):
            client.call("POST", "/auth/token", {})

    # ------------------------------------------------------------ deploy paths

    def test_force_deploy_backs_up_verifies_and_commits(self) -> None:
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertIn("DEPLOY OK", out)
        self.assertEqual(self.fake.projects["default"], self.flow)
        posts = self.paths("POST")
        self.assertEqual(
            posts,
            [
                "/api/v1/flow-manager/flows/deploy",
                "/api/v1/project-manager/project/default/git/stage",
                "/api/v1/project-manager/project/default/git/commit",
            ],
        )
        self.assertEqual(self.fake.commits[0][0], "default")
        last = json.loads((self.site / "backups" / "last-deploy.json").read_text())
        self.assertEqual(last["project"], "default")
        self.assertEqual(json.loads(Path(last["backup"]).read_text())["flows"][0]["label"], "Old room")

    def test_new_project_keeps_the_old_one(self) -> None:
        old = list(self.fake.projects["default"])
        code, out = self.run_cli("deploy", str(self.site), "--new-project", "lock-demo-v2")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.active, "lock-demo-v2")
        self.assertEqual(self.fake.projects["default"], old)
        self.assertEqual(self.fake.projects["lock-demo-v2"], self.flow)
        self.assertEqual(self.fake.commits[0][0], "lock-demo-v2")

    def test_new_project_default_name_and_clash(self) -> None:
        code, out = self.run_cli("deploy", str(self.site), "--new-project")
        self.assertEqual(code, 0, out)
        self.assertRegex(self.fake.active, r"^lock-demo-\d{8}-\d{4}$")
        code, out = self.run_cli("deploy", str(self.site), "--new-project", "default")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("already exists", out)

    def test_same_tabs_deploy_without_force(self) -> None:
        self.fake.projects["default"] = list(self.flow)
        code, out = self.run_cli("deploy", str(self.site))
        self.assertEqual(code, 0, out)

    def test_short_deploy_is_not_committed(self) -> None:
        self.fake.drop_nodes_on_deploy = 1
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("DEPLOY NOT VERIFIED", out)
        self.assertNotIn("/api/v1/project-manager/project/default/git/stage", self.paths())
        self.assertIn("synctl rollback", out)

    def test_stage_failure_is_reported(self) -> None:
        self.fake.stage_status = 500
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("deployed but not committed", out)
        self.assertEqual(self.fake.commits, [])

    def test_new_error_logs_fail_the_check(self) -> None:
        self.fake.errors_on_deploy = 2
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("2 new ERROR log entries", out)
        self.assertIn("log:", out)

    def test_deploy_error_leaves_backup_hint(self) -> None:
        self.fake.deploy_status = 500
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 1, out)
        self.assertIn("deploy returned 500", out)

    # ------------------------------------------------------------ rollback and activate

    def test_rollback_restores_the_backup(self) -> None:
        old = list(self.fake.projects["default"])
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.projects["default"], old)
        self.assertTrue(list((self.site / "backups").glob("*-pre-rollback-default.json")))
        self.assertTrue(self.fake.commits[-1][1].startswith("rollback:"))

    def test_rollback_after_new_project_points_to_activate(self) -> None:
        self.assertEqual(self.run_cli("deploy", str(self.site), "--new-project", "v2")[0], 0)
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("synctl activate", out)
        code, out = self.run_cli("activate", str(self.site), "default")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.active, "default")

    def test_activate_unknown_project(self) -> None:
        code, out = self.run_cli("activate", str(self.site), "nope")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)

    def test_base_url(self) -> None:
        self.assertEqual(synctl.base_url({"host": "10.0.0.5"}), "https://10.0.0.5/api/v1")
        self.assertEqual(synctl.base_url({"host": "10.0.0.5", "tls": False}), "http://10.0.0.5/api/v1")
        self.assertEqual(synctl.base_url({"host": "10.0.0.5", "port": 1880}), "https://10.0.0.5:1880/api/v1")
        self.assertEqual(synctl.base_url({"host": "10.0.0.5", "tls": "false", "port": "8080"}), "http://10.0.0.5:8080/api/v1")


if __name__ == "__main__":
    unittest.main()
