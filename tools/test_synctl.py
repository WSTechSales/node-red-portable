"""Tests for tools/synctl.py against an in-process fake SYN-CTL: web interface plus Node-RED admin API (stdlib only)."""

from __future__ import annotations

import base64
import contextlib
import io
import json
import shutil
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import synctl

REPO_ROOT = TOOLS_DIR.parent
LOCK_DEMO = REPO_ROOT / "sites" / "lock-demo"
USER, PASSWORD = "admin", "s3cret"
WEB_TOKEN = "web-tok"
TOKEN = "nr+token/abc=="  # base64-style, as the real controller issues: "+" must survive parsing


def _b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


class FakeNodeRed:
    """Just enough of the SYN-CTL web interface and Node-RED admin API, recording every call."""

    def __init__(self) -> None:
        self.flows: List[Dict[str, Any]] = [
            {"id": "old_tab", "type": "tab", "label": "Old room"},
            {"id": "old_n", "type": "inject", "z": "old_tab"},
        ]
        self.rev = 1
        self.auth = True  # the editor requires the issued Bearer token
        self.login_result: Dict[str, Any] = {"result": 0, "firstlogin": 0, "token": WEB_TOKEN}
        self.port = 0
        self.projects_on = False
        self.active = "proj"
        self.projects = {"proj": self.flows}
        self.ignore_switch = False
        self.ignore_delete = False
        self.calls: List[Tuple[str, str, Any, Dict[str, str]]] = []
        self.commits: List[str] = []
        self.logins: List[Any] = []
        self.drop_nodes_on_deploy = 0
        self.alter_on_deploy = False
        self.bump_rev_before_deploy = False
        self.stage_status = 200
        self.flow_file = "flow.json"  # Node-RED's default project flow file; the tool must ask, not assume

    def handle(self, method: str, path: str, body: Any, headers: Dict[str, str]) -> Tuple[int, Any]:
        self.calls.append((method, path, body, headers))
        if path == "/api/v1/login":
            self.logins.append(body)
            ok = body == {"username": _b64(USER), "password": _b64(PASSWORD)}
            return 200, (self.login_result if ok else {"result": 1})
        if path == "/api/v1/nodered/url":
            if headers.get("authorization") != f"Bearer {WEB_TOKEN}":
                return 401, {}
            url = {"port": str(self.port), "protocol": "http", "url": f"?access_token={TOKEN}"}
            return 200, {"status": "success", "result": url}
        if path == "/api/v1/logout":
            return 200, {}
        if path.startswith(("/api/", "/auth/")):
            return 404, {}
        if self.auth and headers.get("authorization") != f"Bearer {TOKEN}":
            return 401, {}
        if path == "/settings":
            return 200, {"version": "4.0.9"}
        if path == "/flows" and method == "GET":
            return 200, {"rev": str(self.rev), "flows": self.flows}
        if path == "/flows" and method == "POST":
            if headers.get("node-red-api-version") != "v2" or headers.get("node-red-deployment-type") != "full":
                return 400, {"error": "bad headers"}
            if self.bump_rev_before_deploy:
                self.rev += 1
            if body.get("rev") != str(self.rev):
                return 409, {"code": "version_mismatch"}
            flows = body["flows"][: len(body["flows"]) - self.drop_nodes_on_deploy]
            if self.alter_on_deploy:
                flows = [dict(n, name="changed") for n in flows]
            self.flows = flows
            self.projects[self.active] = flows
            self.rev += 1
            return 200, {"rev": str(self.rev)}
        path = urllib.parse.unquote(path)
        if self.projects_on and path == "/projects" and method == "POST":
            name = body["name"]
            if name in self.projects:
                return 400, {"code": "project_exists"}
            if body.get("migrateFiles") or not body.get("files", {}).get("flow"):
                return 400, {}
            self.projects[name] = []
            if not self.ignore_switch:
                self.active = name
                self.flow_file = body["files"]["flow"]
                self.flows = self.projects[name]
                self.rev += 1
            return 200, {"name": name, "files": body["files"]}
        if self.projects_on and method == "DELETE" and path.startswith("/projects/"):
            name = path[len("/projects/"):]
            if name == self.active:
                return 400, {"code": "cannot_delete_active_project"}
            if not self.ignore_delete:
                self.projects.pop(name, None)
            return 204, None
        if self.projects_on and method == "PUT" and path.startswith("/projects/"):
            name = path[len("/projects/"):]
            if name not in self.projects or not body.get("active"):
                return 400, {}
            if not self.ignore_switch:
                self.active = name
                self.flows = self.projects[name]
                self.rev += 1
            return 200, {"active": self.active, "projects": list(self.projects)}
        if path == "/projects" and method == "GET":
            return (200, {"active": self.active, "projects": list(self.projects)}) if self.projects_on else (404, None)
        if self.projects_on and path == f"/projects/{self.active}" and method == "GET":
            return 200, {"name": self.active, "files": {"flow": self.flow_file, "credentials": "flow_cred.json"}}
        if self.projects_on and path == f"/projects/{self.active}/stage/{self.flow_file}" and method == "POST":
            self.commits.append("stage")
            return (200, {}) if self.stage_status == 200 else (self.stage_status, {"error": "no"})
        if self.projects_on and path == f"/projects/{self.active}/commit" and method == "POST":
            self.commits.append("commit:" + body["message"])
            return 200, {}
        return 404, {"error": f"no route {method} {path}"}


def _serve(fake: FakeNodeRed) -> ThreadingHTTPServer:
    class Handler(BaseHTTPRequestHandler):
        def _go(self, method: str) -> None:
            length = int(self.headers.get("Content-Length") or 0)
            raw_in = self.rfile.read(length) if length else b""
            body: Any = json.loads(raw_in) if raw_in else None
            status, payload = fake.handle(method, self.path, body, {k.lower(): v for k, v in self.headers.items()})
            raw = b"" if status == 204 else json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:  # noqa: N802
            self._go("GET")

        def do_DELETE(self) -> None:  # noqa: N802
            self._go("DELETE")

        def do_PUT(self) -> None:  # noqa: N802
            self._go("PUT")

        def do_POST(self) -> None:  # noqa: N802
            self._go("POST")

        def log_message(self, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    return server


class SynctlTests(unittest.TestCase):
    def setUp(self) -> None:
        self.fake = FakeNodeRed()
        self.server = _serve(self.fake)
        self.fake.port = self.server.server_port
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.site = self.tmp / "lock-demo"
        shutil.copytree(LOCK_DEMO / "flows", self.site / "flows")
        shutil.copytree(LOCK_DEMO / "panels", self.site / "panels", ignore=shutil.ignore_patterns("*.wtp"))
        self.flow = json.loads((self.site / "flows" / "lock-demo.json").read_text(encoding="utf-8"))
        self.write_env()

    def write_env(self, **node_red: Any) -> None:
        env = {
            "name": "lock-demo",
            "agentDeploy": node_red.pop("agentDeploy", True),
            "nodeRed": {
                "host": "127.0.0.1", "port": self.server.server_port, "tls": False,
                "username": USER, "password": PASSWORD, **node_red,
            },
        }
        (self.site / "env.json").write_text(json.dumps(env), encoding="utf-8")

    def run_cli(self, *argv: str) -> Tuple[int, str]:
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = synctl.main(list(argv))
        return code, out.getvalue()

    def paths(self, method: Optional[str] = None) -> List[str]:
        return [p for m, p, _, _ in self.fake.calls if method is None or m == method]

    def writes(self) -> List[str]:
        return [p for m, p, _, _ in self.fake.calls if m in ("POST", "PUT", "DELETE") and not p.startswith("/api/v1/")]

    # ------------------------------------------------------------ reads

    def test_status_is_read_only_and_reports_drift(self) -> None:
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.writes(), [])
        self.assertIn("Node-RED 4.0.9", out)
        self.assertIn("projects are off", out)
        self.assertIn("differs from the live flows", out)
        self.assertIn("only on the controller: Old room", out)

    def test_status_reports_the_active_project(self) -> None:
        self.fake.projects_on = True
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertIn("project:  proj", out)

    def test_export_writes_an_importable_flow(self) -> None:
        target = self.tmp / "live.json"
        code, out = self.run_cli("export", str(self.site), "-o", str(target))
        self.assertEqual(code, 0, out)
        self.assertEqual(json.loads(target.read_text()), self.fake.flows)

    # ------------------------------------------------------------ login

    def test_login_then_token_then_deploy_then_logout(self) -> None:
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertIn("DEPLOY OK", out)
        paths = self.paths()
        self.assertEqual(paths[:2], ["/api/v1/login", "/api/v1/nodered/url"])
        self.assertEqual(paths[-1], "/api/v1/logout")
        self.assertEqual(paths.count("/api/v1/login"), 1)
        editor = [c for c in self.fake.calls if not c[1].startswith("/api/v1/")]
        self.assertTrue(editor)
        self.assertTrue(all(c[3].get("authorization") == f"Bearer {TOKEN}" for c in editor))
        logout = self.fake.calls[-1]
        self.assertEqual(logout[3].get("authorization"), f"Bearer {WEB_TOKEN}")

    def test_logout_still_happens_when_the_command_fails(self) -> None:
        code, out = self.run_cli("deploy", str(self.site))  # foreign tab, refused
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertEqual(self.paths()[-1], "/api/v1/logout")

    def test_bad_credentials_stop_after_one_login_and_no_editor_calls(self) -> None:
        self.write_env(password="wrong")
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 1, out)
        self.assertIn("bad credentials", out)
        self.assertIn("will not retry", out)
        self.assertEqual(self.paths(), ["/api/v1/login"])
        self.assertEqual(self.fake.flows[0]["id"], "old_tab")

    def test_locked_out_reports_the_seconds(self) -> None:
        self.fake.login_result = {"result": 2, "lockTime": 287}
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 1, out)
        self.assertIn("locked out for 287 seconds", out)
        self.assertEqual(self.paths(), ["/api/v1/login"])

    def test_password_change_required_says_to_use_a_browser(self) -> None:
        for result in ({"result": 3}, {"result": 0, "firstlogin": 1, "token": WEB_TOKEN}):
            self.fake.calls.clear()
            self.fake.login_result = result
            code, out = self.run_cli("status", str(self.site))
            self.assertEqual(code, 1, out)
            self.assertIn("log in once in a browser", out)
            self.assertEqual(self.paths(), ["/api/v1/login"])

    def test_editor_url_mode_makes_no_api_v1_calls(self) -> None:
        self.write_env(editorUrl=f"http://127.0.0.1:{self.server.server_port}", username="", password="")
        self.fake.auth = False
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.paths("POST"), ["/flows"])
        self.assertFalse(any(p.startswith("/api/v1") for p in self.paths()))

    def test_web_password_only_appears_in_the_login_body(self) -> None:
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        for method, path, body, headers in self.fake.calls:
            seen = json.dumps(body) + json.dumps(headers)
            for secret in (PASSWORD, _b64(PASSWORD)):
                if path == "/api/v1/login":
                    self.assertIn(_b64(PASSWORD), seen)
                else:
                    self.assertNotIn(secret, seen)

    def test_editor_calls_refuse_web_and_auth_paths(self) -> None:
        api = synctl.AdminApi(synctl.Connection("http://127.0.0.1:1", "127.0.0.1", USER, PASSWORD, "http://127.0.0.1:1"))
        for path in ("/api/v1/login", "/auth/token", "/auth/login"):
            with self.assertRaises(synctl.SynctlError):
                api.call("POST", path, {})

    def test_login_needs_credentials_in_env(self) -> None:
        self.write_env(username="", password="")
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 1, out)
        self.assertIn("nodeRed.username", out)
        self.assertEqual(self.fake.calls, [])

    # ------------------------------------------------------------ deploy guards

    def test_foreign_tabs_refuse_without_sending(self) -> None:
        code, out = self.run_cli("deploy", str(self.site))
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("Old room", out)
        self.assertIn("--new-project", out)
        self.assertEqual(self.writes(), [])
        self.assertEqual(len(list((self.site / "backups").glob("*-backup-*.json"))), 1)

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

    def test_placeholder_host_is_refused(self) -> None:
        self.write_env(host="192.0.2.1")
        code, out = self.run_cli("status", str(self.site))
        self.assertNotEqual(code, 0)
        self.assertIn("placeholder", out)
        self.assertEqual(self.fake.calls, [])

    def test_new_project_keeps_previous_flows_and_prints_working_undo(self) -> None:
        self.fake.projects_on = True
        old = list(self.fake.flows)
        self.write_env(agentDeploy=False)
        code, out = self.run_cli("deploy", str(self.site), "--new-project", "room 2", "--yes")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.active, "room 2")
        self.assertEqual(self.fake.flows, self.flow)
        self.assertTrue(self.fake.commits[-1].startswith("commit:deploy:"))
        last = json.loads((self.site / "backups" / "last-deploy.json").read_text())
        self.assertEqual(last["project"], "room 2")
        backup = json.loads(Path(last["backup"]).read_text())
        self.assertEqual(backup["project"], "proj")
        self.assertEqual(backup["flows"], old)
        self.assertIn(f"synctl activate {self.site} proj --yes", out)
        code, out = self.run_cli("activate", str(self.site), "proj", "--yes")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.active, "proj")
        self.assertEqual(self.fake.flows, old)
        self.assertEqual(self.fake.projects["room 2"], self.flow)

    def test_default_project_name(self) -> None:
        self.fake.projects_on = True
        code, out = self.run_cli("deploy", str(self.site), "--new-project")
        self.assertEqual(code, 0, out)
        self.assertRegex(self.fake.active, r"^lock-demo-\d{8}-\d{6}$")

    def test_refused_project_writes(self) -> None:
        for enabled, allowed, new, target in [
            (False, True, "v2", "proj"), (True, False, "v2", "proj"),
            (True, True, "proj", "missing"), (True, True, "../proj", "missing"),
        ]:
            self.fake.projects_on = enabled
            self.write_env(agentDeploy=allowed)
            for args in [("deploy", str(self.site), "--new-project", new), ("activate", str(self.site), target)]:
                code, out = self.run_cli(*args)
                self.assertEqual(code, 3, out)
                self.assertEqual(self.writes(), [])

    def test_unconfirmed_project_change_never_overwrites_original(self) -> None:
        self.fake.projects_on = True
        self.fake.ignore_switch = True
        self.fake.flows = self.fake.projects["proj"] = []
        code, out = self.run_cli("deploy", str(self.site), "--new-project", "v2")
        self.assertEqual(code, 4, out)
        self.assertEqual(self.fake.flows, [])
        self.assertEqual(self.fake.commits, [])
        code, out = self.run_cli("activate", str(self.site), "v2")
        self.assertEqual(code, 4, out)
        self.assertEqual(self.fake.active, "proj")

    def test_stale_rev_after_creation_reports_switch_back(self) -> None:
        self.fake.projects_on = True
        self.fake.bump_rev_before_deploy = True
        code, out = self.run_cli("deploy", str(self.site), "--new-project", "v2")
        self.assertEqual(code, 4, out)
        self.assertIn(f"synctl activate {self.site} proj", out)
        self.assertNotIn("synctl rollback", out)
        self.assertEqual(self.fake.active, "v2")
        self.assertEqual(self.fake.flows, [])
        self.assertEqual(self.created(), ["v2"])
        self.assertEqual(self.run_cli("rollback", str(self.site))[0], 0)
        self.assertEqual(list(self.fake.projects), ["proj"])

    def created(self) -> List[str]:
        return json.loads((self.site / "backups" / "created-projects.json").read_text())

    def deploy_new(self, name: str) -> None:
        self.fake.projects_on = True
        code, out = self.run_cli("deploy", str(self.site), "--new-project", name)
        self.assertEqual(code, 0, out)
        self.assertIn("synctl rollback", out)

    def test_rollback_switches_back_then_removes_new_project(self) -> None:
        old = self.fake.flows.copy()
        self.deploy_new("room 2")
        self.assertEqual(self.created(), ["room 2"])
        self.fake.calls.clear()
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertIn("active project: proj", out)
        self.assertIn("deleted project: room 2", out)
        self.assertEqual(self.writes(), ["/projects/proj", "/projects/room%202"])
        self.assertEqual(self.fake.active, "proj")
        self.assertEqual(self.fake.projects, {"proj": old})
        self.assertEqual(self.created(), [])

    def test_rollback_requires_verified_switch_and_delete(self) -> None:
        self.deploy_new("v2")
        self.fake.ignore_switch = True
        self.assertEqual(self.run_cli("rollback", str(self.site))[0], 4)
        self.assertEqual(self.paths("DELETE"), [])
        self.fake.ignore_switch = False
        self.fake.ignore_delete = True
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, 4, out)
        self.assertIn("still present", out)
        self.assertEqual(self.fake.active, "proj")
        self.assertEqual(self.created(), ["v2"])
        self.fake.ignore_delete = False
        code, out = self.run_cli("delete-project", str(self.site), "v2")
        self.assertEqual(code, 0, out)
        self.assertEqual(list(self.fake.projects), ["proj"])
        self.assertEqual(self.created(), [])

    def test_unlisted_project_is_never_deleted(self) -> None:
        self.deploy_new("v2")
        (self.site / "backups" / "created-projects.json").unlink()
        self.fake.calls.clear()
        for command in [("rollback", str(self.site)), ("delete-project", str(self.site), "proj")]:
            code, out = self.run_cli(*command)
            self.assertEqual(code, 3, out)
            self.assertIn("delete it in the Node-RED editor", out)
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(self.run_cli("prune", str(self.site))[0], 0)
        self.assertEqual(self.writes(), [])
        self.assertEqual(set(self.fake.projects), {"proj", "v2"})

    def test_prune_and_delete_guards(self) -> None:
        for name in ("gone", "older", "current"):
            self.deploy_new(name)
        del self.fake.projects["gone"]
        self.fake.calls.clear()
        self.write_env(agentDeploy=False)
        site = str(self.site)
        for command in [("delete-project", site, "older"), ("prune", site), ("rollback", site)]:
            code, out = self.run_cli(*command)
            self.assertEqual(code, 3, out)
            self.assertIn("--yes", out)
        self.assertEqual(self.fake.calls, [])
        code, out = self.run_cli("delete-project", site, "current", "--yes")
        self.assertEqual(code, 3, out)
        self.assertIn("active project", out)
        code, out = self.run_cli("prune", site, "--dry-run")
        self.assertEqual(code, 0, out)
        self.assertEqual(out.strip(), "would delete project: older")
        self.assertEqual(self.writes(), [])
        self.assertEqual(self.created(), ["gone", "older", "current"])
        code, out = self.run_cli("prune", site, "--yes")
        self.assertEqual(code, 0, out)
        self.assertEqual(out.strip(), "deleted project: older")
        self.assertEqual(self.writes(), ["/projects/older"])
        self.assertEqual(self.created(), ["current"])
        self.assertEqual(set(self.fake.projects), {"proj", "current"})
        self.assertEqual(self.fake.active, "current")

    # ------------------------------------------------------------ deploy paths

    def test_force_deploy_backs_up_verifies_and_reports_projects_off(self) -> None:
        old = list(self.fake.flows)
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertIn("DEPLOY OK", out)
        self.assertIn("projects are off on this controller; nothing to commit", out)
        self.assertEqual(self.fake.flows, self.flow)
        self.assertEqual(self.writes(), ["/flows"])
        last = json.loads((self.site / "backups" / "last-deploy.json").read_text())
        self.assertEqual(last["project"], "")
        self.assertEqual(json.loads(Path(last["backup"]).read_text())["flows"], old)

    def test_projects_on_stages_then_commits_after_verifying(self) -> None:
        self.fake.projects_on = True
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.writes(), ["/flows", "/projects/proj/stage/flow.json", "/projects/proj/commit"])
        self.assertEqual(self.fake.commits[0], "stage")
        self.assertTrue(self.fake.commits[1].startswith("commit:deploy: lock-demo/"))
        last = json.loads((self.site / "backups" / "last-deploy.json").read_text())
        self.assertEqual(last["project"], "proj")

    def test_same_tabs_deploy_without_force(self) -> None:
        self.fake.flows = list(self.flow)
        code, out = self.run_cli("deploy", str(self.site))
        self.assertEqual(code, 0, out)

    def test_stale_rev_is_refused_and_nothing_changes(self) -> None:
        self.fake.bump_rev_before_deploy = True
        old = list(self.fake.flows)
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("version_mismatch", out)
        self.assertEqual(self.fake.flows, old)

    def test_deploy_sends_the_rev_it_just_read(self) -> None:
        self.fake.rev = 41
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        post = [c for c in self.fake.calls if c[0] == "POST" and c[1] == "/flows"][0]
        self.assertEqual(post[2]["rev"], "41")

    def test_short_deploy_is_not_committed(self) -> None:
        self.fake.projects_on = True
        self.fake.drop_nodes_on_deploy = 1
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("DEPLOY NOT VERIFIED", out)
        self.assertEqual(self.fake.commits, [])
        self.assertIn("synctl rollback", out)

    def test_altered_deploy_is_not_committed(self) -> None:
        self.fake.projects_on = True
        self.fake.alter_on_deploy = True
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("differ", out)
        self.assertEqual(self.fake.commits, [])

    def test_stage_failure_is_reported(self) -> None:
        self.fake.projects_on = True
        self.fake.stage_status = 500
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("deployed but not committed", out)
        self.assertNotIn("/projects/proj/commit", self.paths())

    # ------------------------------------------------------------ rollback

    def test_rollback_restores_the_backup(self) -> None:
        old = list(self.fake.flows)
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.flows, old)
        self.assertTrue(list((self.site / "backups").glob("*-pre-rollback-*.json")))

    def test_rollback_after_a_second_deploy_in_the_same_second_restores_the_older_backup(self) -> None:
        old = list(self.fake.flows)
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        self.assertEqual(self.run_cli("deploy", str(self.site))[0], 0)
        self.assertEqual(self.run_cli("rollback", str(self.site))[0], 0)
        self.assertEqual(self.fake.flows, self.flow)  # last deploy's backup was the first deploy's result
        self.assertEqual(len(list((self.site / "backups").glob("*-backup-*.json"))), 2)
        self.assertNotEqual(old, self.flow)

    def test_rollback_commits_when_projects_are_on(self) -> None:
        self.fake.projects_on = True
        self.assertEqual(self.run_cli("deploy", str(self.site), "--force")[0], 0)
        self.assertEqual(self.run_cli("rollback", str(self.site))[0], 0)
        self.assertTrue(self.fake.commits[-1].startswith("commit:rollback:"))

    def test_rollback_without_a_deploy_is_refused(self) -> None:
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, synctl.EXIT_REFUSED, out)

    def test_parse_connection(self) -> None:
        self.assertEqual(synctl.parse_connection({"host": "10.0.0.5"}).web_base, "https://10.0.0.5")
        self.assertEqual(synctl.parse_connection({"host": "10.0.0.5", "port": None}).web_base, "https://10.0.0.5")
        self.assertEqual(synctl.parse_connection({"host": "10.0.0.5", "tls": False}).web_base, "http://10.0.0.5")
        conn = synctl.parse_connection({"host": "10.0.0.5", "tls": "false", "port": "8080", "editorUrl": "http://h:1/"})
        self.assertEqual((conn.web_base, conn.editor_url), ("http://10.0.0.5:8080", "http://h:1"))

if __name__ == "__main__":
    unittest.main()
