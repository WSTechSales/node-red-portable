"""Tests for tools/synctl.py against an in-process fake SYN-CTL: web interface plus Node-RED admin API (stdlib only)."""

from __future__ import annotations

import base64
import contextlib
import hashlib
import io
import json
import shutil
import signal
import socket
import struct
import sys
import tempfile
import threading
import unittest
from unittest import mock
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import synctl

SITE_FIXTURE = TOOLS_DIR.parent / "tests" / "fixtures" / "synctl"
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
        self.ws_messages: List[Any] = []  # queued JSON payloads sent after {"subscribe": "debug"}
        self.ws_events: List[Any] = []  # recorded client JSON packets on /comms
        self.ws_pings: int = 0
        self.ws_got_pong: bool = False
        self.ws_fragment: bool = False
        self.ws_close_after_send: bool = False
        self.ws_auth_override: Optional[str] = None
        self.restore_bump_rev: bool = False
        self.restore_alter: bool = False
        self.deploy_count: int = 0
        self.on_ws_subscribe: Any = None
        self.on_get_flows: Any = None
        self.on_first_deploy: Any = None
        self.after_first_deploy: Any = None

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
            if self.on_get_flows:
                hook, self.on_get_flows = self.on_get_flows, None
                hook()
            return 200, {"rev": str(self.rev), "flows": self.flows}
        if path == "/flows" and method == "POST":
            if headers.get("node-red-api-version") != "v2" or headers.get("node-red-deployment-type") != "full":
                return 400, {"error": "bad headers"}
            if self.bump_rev_before_deploy:
                self.rev += 1
            if self.restore_bump_rev and self.deploy_count >= 1:
                self.rev += 1
            if body.get("rev") != str(self.rev):
                return 409, {"code": "version_mismatch"}
            flows = body["flows"][: len(body["flows"]) - self.drop_nodes_on_deploy]
            if self.alter_on_deploy or (self.restore_alter and self.deploy_count >= 1):
                flows = [dict(n, name="changed") for n in flows]
            if self.on_first_deploy and self.deploy_count == 0:
                self.on_first_deploy()
            self.deploy_count += 1
            self.flows = flows
            self.projects[self.active] = flows
            self.rev += 1
            if self.after_first_deploy and self.deploy_count == 1:
                self.after_first_deploy()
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


def _ws_send(sock: socket.socket, opcode: int, payload: bytes, fin: bool = True) -> None:
    hdr = bytearray([(0x80 if fin else 0x00) | opcode])
    n = len(payload)
    if n < 126:
        hdr.append(n)
    elif n < 65536:
        hdr.append(126)
        hdr.extend(struct.pack("!H", n))
    else:
        hdr.append(127)
        hdr.extend(struct.pack("!Q", n))
    sock.sendall(bytes(hdr) + payload)


def _ws_recv(sock: socket.socket) -> Optional[Tuple[int, bytes]]:
    def exact(n: int) -> bytes:
        data = bytearray()
        while len(data) < n:
            chunk = sock.recv(n - len(data))
            if not chunk:
                raise EOFError
            data.extend(chunk)
        return bytes(data)

    try:
        b0, b1 = exact(2)
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        length = b1 & 0x7F
        if length == 126:
            length = struct.unpack("!H", exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", exact(8))[0]
        mask_key = exact(4) if masked else None
        payload = exact(length)
        if mask_key is not None:
            payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        return opcode, payload
    except (EOFError, OSError):
        return None


def _handle_ws_comms(handler: BaseHTTPRequestHandler, fake: FakeNodeRed) -> None:
    key = handler.headers.get("Sec-WebSocket-Key", "")
    accept = base64.b64encode(
        hashlib.sha1((key + synctl._WS_MAGIC).encode("ascii")).digest()
    ).decode("ascii")
    handler.send_response(101, "Switching Protocols")
    handler.send_header("Upgrade", "websocket")
    handler.send_header("Connection", "Upgrade")
    handler.send_header("Sec-WebSocket-Accept", accept)
    handler.end_headers()
    sock = handler.connection
    sock.settimeout(2.0)
    authed = not fake.auth
    while True:
        frame = _ws_recv(sock)
        if frame is None:
            break
        opcode, payload = frame
        if opcode == 0x8:
            break
        if opcode == 0xA:
            fake.ws_got_pong = True
            continue
        if opcode != 0x1:
            continue
        msg = json.loads(payload.decode("utf-8"))
        fake.ws_events.append(msg)
        if "auth" in msg:
            ok = (fake.ws_auth_override == "ok") if fake.ws_auth_override else (msg["auth"] == TOKEN)
            if ok:
                authed = True
                _ws_send(sock, 0x1, json.dumps({"auth": "ok"}).encode("utf-8"))
            else:
                _ws_send(sock, 0x1, json.dumps({"auth": "fail"}).encode("utf-8"))
                _ws_send(sock, 0x8, b"")
                break
        elif "subscribe" in msg and authed:
            if fake.on_ws_subscribe:
                fake.on_ws_subscribe()
            for _ in range(fake.ws_pings):
                _ws_send(sock, 0x9, b"ping")
            for item in fake.ws_messages:
                raw = json.dumps(item).encode("utf-8")
                if fake.ws_fragment and len(raw) > 8:
                    mid = len(raw) // 2
                    _ws_send(sock, 0x1, raw[:mid], fin=False)
                    _ws_send(sock, 0x0, raw[mid:], fin=True)
                else:
                    _ws_send(sock, 0x1, raw)
            if fake.ws_close_after_send:
                _ws_send(sock, 0x8, b"")
                break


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
            if self.path == "/comms" and self.headers.get("Upgrade", "").lower() == "websocket":
                _handle_ws_comms(self, fake)
                return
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
        self.site = shutil.copytree(SITE_FIXTURE, self.tmp / "test-site")
        self.flow_path = self.site / "flows" / "room.json"
        self.flow = json.loads(self.flow_path.read_text(encoding="utf-8"))
        self.write_env()

    def write_env(self, tab_env: Any = None, **node_red: Any) -> None:
        env: Dict[str, Any] = {
            "name": "test-site",
            "agentDeploy": node_red.pop("agentDeploy", True),
            "nodeRed": {
                "host": "127.0.0.1", "port": self.server.server_port, "tls": False,
                "username": USER, "password": PASSWORD, **node_red,
            },
        }
        if tab_env is not None:
            env["tabEnv"] = tab_env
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
        self.flow_path.write_text(json.dumps(bad), encoding="utf-8")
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
        self.assertRegex(self.fake.active, r"^test-site-\d{8}-\d{6}$")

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
        self.assertTrue(self.fake.commits[1].startswith("commit:deploy: test-site/"))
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

    # ------------------------------------------------------------ tabEnv (ADR 0020)

    def write_device_flow(self) -> str:
        flow = [
            {
                "id": "nhd_tab", "type": "tab", "label": "NHD Control",
                "env": [
                    {"name": "NHD_IP", "value": "192.0.2.10", "type": "str"},
                    {"name": "NHD_VW_WALL", "value": "", "type": "str"},
                    {"name": "DEBUG_RAW", "value": "false", "type": "bool"},
                ],
            },
            {
                "id": "apo_tab", "type": "tab", "label": "APO Control",
                "env": [
                    {"name": "APO_IP", "value": "APO-IP-NOT-SET", "type": "str"},
                    {"name": "DEBUG_RAW", "value": "false", "type": "bool"},
                ],
            },
            {
                "id": "kodi_tab", "type": "tab", "label": "Kodi Control",
                "env": [
                    {"name": "KODI_URL", "value": "ws://DEVICE-IP-NOT-SET:9090/jsonrpc", "type": "str"},
                ],
            },
            {
                "id": "sf_def", "type": "subflow", "name": "Helper",
                "env": [{"name": "NHD_IP", "value": "subflow-keep", "type": "str"}],
            },
            {
                "id": "sf_inst", "type": "subflow:sf_def", "z": "nhd_tab",
                "env": [{"name": "NHD_IP", "value": "instance-keep", "type": "str"}],
            },
        ]
        raw = json.dumps(flow, indent=2) + "\n"
        self.flow_path.write_text(raw, encoding="utf-8")
        return raw

    @staticmethod
    def _tab_env_map(flows: List[Dict[str, Any]], tab_id: str) -> Dict[str, str]:
        tab = next(n for n in flows if n["id"] == tab_id)
        return {e["name"]: e["value"] for e in tab["env"]}

    def test_tab_env_patches_in_memory_verifies_status_and_rollback(self) -> None:
        original_text = self.write_device_flow()
        self.write_env(tab_env={
            "NHD_IP": "10.0.0.20",
            "APO_IP": "10.0.0.21",
            "KODI_URL": "ws://10.0.0.22:9090/jsonrpc",
            "DEBUG_RAW": True,
        })
        self.fake.projects_on = True
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertIn("applied tabEnv override(s): NHD_IP, APO_IP, KODI_URL, DEBUG_RAW", out)
        self.assertIn("validated room.json (with tabEnv): 0 errors", out)
        self.assertIn("DEPLOY OK", out)
        # Committed file stays untouched on placeholders.
        self.assertEqual(self.flow_path.read_text(encoding="utf-8"), original_text)
        # Controller received the patched values only on tab nodes.
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["NHD_IP"], "10.0.0.20")
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["NHD_VW_WALL"], "")
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["DEBUG_RAW"], "true")
        self.assertEqual(self._tab_env_map(self.fake.flows, "apo_tab")["APO_IP"], "10.0.0.21")
        self.assertEqual(self._tab_env_map(self.fake.flows, "apo_tab")["DEBUG_RAW"], "true")
        self.assertEqual(self._tab_env_map(self.fake.flows, "kodi_tab")["KODI_URL"], "ws://10.0.0.22:9090/jsonrpc")
        sf_def = next(n for n in self.fake.flows if n["id"] == "sf_def")
        sf_inst = next(n for n in self.fake.flows if n["id"] == "sf_inst")
        self.assertEqual(sf_def["env"][0]["value"], "subflow-keep")
        self.assertEqual(sf_inst["env"][0]["value"], "instance-keep")
        # Status compares against the tabEnv-patched flow and reports a match.
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertIn("matches the live flows", out)
        # Second deploy backs up what was previously sent; rollback restores that sent flow.
        first_sent = json.loads(json.dumps(self.fake.flows))
        self.write_env(tab_env={
            "NHD_IP": "10.0.0.30",
            "APO_IP": "10.0.0.31",
            "KODI_URL": "ws://10.0.0.32:9090/jsonrpc",
        })
        code, out = self.run_cli("deploy", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["NHD_IP"], "10.0.0.30")
        last = json.loads((self.site / "backups" / "last-deploy.json").read_text())
        backup_flows = json.loads(Path(last["backup"]).read_text())["flows"]
        self.assertEqual(backup_flows, first_sent)
        code, out = self.run_cli("rollback", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.flows, first_sent)
        self.assertEqual(self.flow_path.read_text(encoding="utf-8"), original_text)

    def test_tab_env_refuses_unknown_var_and_sends_nothing(self) -> None:
        self.write_device_flow()
        self.write_env(tab_env={
            "NHD_IP": "10.0.0.20",
            "APO_IP": "10.0.0.21",
            "KODI_URL": "ws://10.0.0.22:9090/jsonrpc",
            "MISSING_IP": "10.0.0.99",
        })
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("MISSING_IP", out)
        self.assertEqual(self.fake.calls, [])

    def test_tab_env_refuses_remaining_placeholders_and_empty_addr(self) -> None:
        self.write_device_flow()
        # No tabEnv at all: reports every unconfigured device address var.
        self.write_env()
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        for name in ("NHD_IP", "APO_IP", "KODI_URL"):
            self.assertIn(name, out)
        self.assertEqual(self.fake.calls, [])
        # Status stays read-only and exits 0 with a tabEnv note.
        code, out = self.run_cli("status", str(self.site))
        self.assertEqual(code, 0, out)
        self.assertIn("tabEnv:", out)
        self.assertIn("NHD_IP", out)
        self.assertEqual(self.writes(), [])
        # Override to 192.0.2.x inside URL, *-NOT-SET, or empty string.
        self.fake.calls.clear()
        self.write_env(tab_env={
            "NHD_IP": "",
            "APO_IP": "FOO-NOT-SET",
            "KODI_URL": "ws://192.0.2.55:9090/jsonrpc",
        })
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("NHD_IP", out)
        self.assertIn("is empty", out)
        self.assertIn("APO_IP", out)
        self.assertIn("NOT-SET", out)
        self.assertIn("KODI_URL", out)
        self.assertIn("192.0.2.x", out)
        self.assertEqual(self.fake.calls, [])

    def test_tab_env_refuses_non_object_and_bad_value_type(self) -> None:
        self.write_device_flow()
        for bad in (["NHD_IP=10.0.0.20"], None):
            env = {
                "name": "test-site",
                "agentDeploy": True,
                "nodeRed": {
                    "host": "127.0.0.1", "port": self.server.server_port, "tls": False,
                    "username": USER, "password": PASSWORD,
                },
                "tabEnv": bad,
            }
            (self.site / "env.json").write_text(json.dumps(env), encoding="utf-8")
            code, out = self.run_cli("deploy", str(self.site), "--force")
            self.assertEqual(code, synctl.EXIT_REFUSED, out)
            self.assertIn("tabEnv must be an object", out)
            self.assertEqual(self.fake.calls, [])

        self.write_env(tab_env={"NHD_IP": {"host": "10.0.0.20"}})
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("tabEnv.NHD_IP", out)
        self.assertEqual(self.fake.calls, [])

    def test_tab_env_does_not_match_subflow_only_env(self) -> None:
        flow = [
            {"id": "t1", "type": "tab", "label": "Room", "env": []},
            {"id": "sf", "type": "subflow", "name": "Dev", "env": [{"name": "NHD_IP", "value": "NHD-IP-NOT-SET", "type": "str"}]},
        ]
        self.flow_path.write_text(json.dumps(flow), encoding="utf-8")
        self.write_env(tab_env={"NHD_IP": "10.0.0.20"})
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("NHD_IP", out)
        self.assertEqual(self.fake.calls, [])

    def test_patched_flow_is_validated_before_sending(self) -> None:
        self.write_device_flow()
        self.write_env(tab_env={
            "NHD_IP": "10.0.0.20",
            "APO_IP": "10.0.0.21",
            "KODI_URL": "ws://10.0.0.22:9090/jsonrpc",
        })
        seen_ips: List[str] = []
        real_validate = synctl.validate_flow.validate_flow

        def spy(flows: List[Dict[str, Any]], **kwargs: Any) -> List[Any]:
            nhd_ip = self._tab_env_map(flows, "nhd_tab")["NHD_IP"]
            seen_ips.append(nhd_ip)
            if nhd_ip == "10.0.0.20":
                return [synctl.validate_flow.Finding("ERROR", "spy", "NHD Control", "nhd_tab", "NHD Control", "bad override")]
            return real_validate(flows, **kwargs)

        synctl.validate_flow.validate_flow = spy
        try:
            code, out = self.run_cli("deploy", str(self.site), "--force")
        finally:
            synctl.validate_flow.validate_flow = real_validate
        self.assertEqual(seen_ips, ["192.0.2.10", "10.0.0.20"])
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("bad override", out)
        self.assertEqual(self.fake.calls, [])

    def test_tab_env_does_not_leak_override_values_in_output(self) -> None:
        flow = [
            {"id": "t1", "type": "tab", "label": "Room", "env": [{"name": "LOCK1_PIN", "value": "1234", "type": "str"}]},
        ]
        self.flow_path.write_text(json.dumps(flow), encoding="utf-8")
        self.write_env(tab_env={"LOCK1_PIN": "9876"})
        code, out = self.run_cli("deploy", str(self.site), "--force")
        self.assertEqual(code, 0, out)
        self.assertIn("LOCK1_PIN", out)
        self.assertNotIn("9876", out)
        self.assertEqual(self._tab_env_map(self.fake.flows, "t1")["LOCK1_PIN"], "9876")

    # ------------------------------------------------------------ watch (ADR 0024)

    def _set_live_debug_flow(self, debug_raw: str = "false") -> List[Dict[str, Any]]:
        live = [
            {
                "id": "nhd_tab", "type": "tab", "label": "NHD-CTL-PROv2 Control",
                "env": [
                    {"name": "NHD_IP", "value": "192.0.2.10", "type": "str"},
                    {"name": "DEBUG_RAW", "value": debug_raw, "type": "bool"},
                ],
            },
            {"id": "nhd_dbg", "type": "debug", "z": "nhd_tab", "name": "NHD raw replies"},
            {"id": "apo_dbg", "type": "debug", "z": "nhd_tab", "name": "APO raw replies"},
        ]
        self.fake.flows = json.loads(json.dumps(live))
        self.fake.projects[self.fake.active] = self.fake.flows
        return live

    def test_watch_toggles_debug_raw_records_nhd_replies_and_restores(self) -> None:
        original = self._set_live_debug_flow("false")
        self.fake.projects_on = True
        self.fake.ws_pings = 1
        self.fake.ws_fragment = True
        self.fake.ws_messages = [
            [{"topic": "status/nhd_dbg", "data": {"fill": "green", "text": "ok"}}],
            [
                {"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "matrix set in1 out1"}},
                {"topic": "debug", "data": {"id": "apo_dbg", "name": "APO raw replies", "msg": "STANDBY OFF"}},
                {"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "line1\nline2"}},
            ],
        ]
        out_file = self.tmp / "logs" / "bench.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.3")
        self.assertEqual(code, 0, out)
        self.assertIn("enabled DEBUG_RAW on live flows", out)
        self.assertIn("restored previous flows and verified", out)
        self.assertIn("recorded 2 message(s)", out)
        self.assertTrue(self.fake.ws_got_pong)
        self.assertEqual(self.fake.ws_events, [{"auth": TOKEN}, {"subscribe": "debug"}])
        # Exact original flows restored; no throwaway project commits or last-deploy.json.
        self.assertEqual(self.fake.flows, original)
        self.assertEqual(self.fake.commits, [])
        self.assertFalse((self.site / "backups" / "last-deploy.json").exists())
        self.assertEqual(len(list((self.site / "backups").glob("*-pre-watch-*.json"))), 1)
        lines = out_file.read_text(encoding="utf-8").splitlines()
        self.assertEqual(len(lines), 2)
        self.assertRegex(lines[0], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z NHD raw replies: matrix set in1 out1$")
        self.assertRegex(lines[1], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z NHD raw replies: line1\\nline2$")

    def test_watch_requires_yes_without_agent_deploy(self) -> None:
        self._set_live_debug_flow("false")
        self.write_env(agentDeploy=False)
        out_file = self.tmp / "bench.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("--yes", out)
        self.assertEqual(self.fake.calls, [])
        self.assertFalse(out_file.exists())

    def test_watch_refuses_when_debug_raw_missing_and_bad_duration(self) -> None:
        out_file = self.tmp / "bench.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("--duration", out)
        self.assertEqual(self.fake.calls, [])

        # Default fake.flows has no DEBUG_RAW tab env var.
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("DEBUG_RAW", out)
        self.assertEqual(self.writes(), [])
        self.assertFalse(out_file.exists())

    def test_watch_skips_toggle_and_restore_when_already_true(self) -> None:
        self._set_live_debug_flow("true")
        self.fake.ws_messages = [
            [{"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "config get name"}}],
        ]
        out_file = self.tmp / "bench.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.25")
        self.assertEqual(code, 0, out)
        self.assertIn("DEBUG_RAW is already true on all tabs; not toggling or restoring", out)
        self.assertEqual(self.writes(), [])
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["DEBUG_RAW"], "true")
        self.assertIn("config get name", out_file.read_text(encoding="utf-8"))

    def test_watch_node_and_all_filters(self) -> None:
        self._set_live_debug_flow("true")
        self.fake.ws_messages = [
            [
                {"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "nhd-msg"}},
                {"topic": "debug", "data": {"id": "apo_dbg", "name": "APO raw replies", "msg": {"vol": 42}}},
            ],
        ]
        out_node = self.tmp / "apo.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_node), "--node", "APO raw replies", "--duration", "0.25")
        self.assertEqual(code, 0, out)
        content = out_node.read_text(encoding="utf-8")
        self.assertNotIn("nhd-msg", content)
        self.assertIn('APO raw replies: {"vol": 42}', content)

        out_all = self.tmp / "all.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_all), "--all", "--duration", "0.25")
        self.assertEqual(code, 0, out)
        content = out_all.read_text(encoding="utf-8")
        self.assertIn("nhd-msg", content)
        self.assertIn("APO raw replies", content)

    def test_watch_editor_url_mode_skips_auth(self) -> None:
        self._set_live_debug_flow("false")
        self.fake.auth = False
        self.write_env(editorUrl=f"http://127.0.0.1:{self.server.server_port}", username="", password="")
        self.fake.ws_messages = [
            [{"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "local-echo"}}],
        ]
        out_file = self.tmp / "local.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.25")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.fake.ws_events, [{"subscribe": "debug"}])
        self.assertIn("local-echo", out_file.read_text(encoding="utf-8"))
        self.assertEqual(self._tab_env_map(self.fake.flows, "nhd_tab")["DEBUG_RAW"], "false")

    def test_watch_restores_on_stream_drop_and_auth_fail(self) -> None:
        original = self._set_live_debug_flow("false")
        self.fake.ws_close_after_send = True
        self.fake.ws_messages = [
            [{"topic": "debug", "data": {"id": "nhd_dbg", "name": "NHD raw replies", "msg": "before-drop"}}],
        ]
        out_file = self.tmp / "drop.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "1.0")
        self.assertEqual(code, 1, out)
        self.assertIn("closed the /comms debug stream unexpectedly", out)
        self.assertIn("restored previous flows and verified", out)
        self.assertEqual(self.fake.flows, original)
        self.assertIn("before-drop", out_file.read_text(encoding="utf-8"))

        self.fake.ws_close_after_send = False
        self.fake.ws_auth_override = "fail"
        code, out = self.run_cli("watch", str(self.site), "--out", str(self.tmp / "auth.log"), "--duration", "1.0")
        self.assertEqual(code, 1, out)
        self.assertIn("rejected /comms authentication", out)
        self.assertIn("restored previous flows and verified", out)
        self.assertEqual(self.fake.flows, original)

    def test_watch_reports_unverified_with_backup_when_restore_fails(self) -> None:
        self._set_live_debug_flow("false")
        self.fake.restore_bump_rev = True
        out_file = self.tmp / "fail-restore.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("could not restore previous flows", out)
        self.assertIn("pre-watch", out)
        self.assertIn("synctl rollback", out)

    def test_watch_restores_on_sigterm(self) -> None:
        original = self._set_live_debug_flow("false")
        out_file = self.tmp / "sigterm.log"
        timer = threading.Timer(0.25, lambda: signal.raise_signal(signal.SIGTERM))
        timer.start()
        try:
            code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "5.0")
        finally:
            timer.cancel()
        self.assertEqual(code, 0, out)
        self.assertIn("restored previous flows and verified", out)
        self.assertEqual(self.fake.flows, original)

    def test_watch_refuses_restore_when_flow_changed_during_session(self) -> None:
        self._set_live_debug_flow("false")
        concurrent = [{"id": "new_tab", "type": "tab", "label": "Concurrent deploy"}]

        def simulate_concurrent_deploy() -> None:
            self.fake.flows = list(concurrent)
            self.fake.rev += 1

        self.fake.on_ws_subscribe = simulate_concurrent_deploy
        out_file = self.tmp / "concurrent.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("version_mismatch", out)
        self.assertIn("synctl rollback", out)
        self.assertEqual(self.fake.flows, concurrent)

    def test_watch_refuses_restore_when_project_switched_during_session(self) -> None:
        self._set_live_debug_flow("false")
        self.fake.projects_on = True
        other = [{"id": "other_tab", "type": "tab", "label": "Other project"}]
        self.fake.projects["other"] = other

        def simulate_project_switch() -> None:
            self.fake.active = "other"
            self.fake.flows = other
            self.fake.rev += 1

        self.fake.on_ws_subscribe = simulate_project_switch
        out_file = self.tmp / "switched.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("active project changed", out)
        self.assertIn("synctl rollback", out)
        self.assertEqual(self.fake.active, "other")
        self.assertEqual(self.fake.flows, other)

    def test_watch_refuses_when_project_switches_while_reading_flows(self) -> None:
        self._set_live_debug_flow("false")
        self.fake.projects_on = True
        self.fake.projects["other"] = [{"id": "other_tab", "type": "tab", "label": "Other project"}]

        def switch() -> None:
            self.fake.active = "other"

        self.fake.on_get_flows = switch
        code, out = self.run_cli("watch", str(self.site), "--out", str(self.tmp / "race.log"), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("project changed while reading flows", out)
        self.assertEqual(self.writes(), [])
        self.assertFalse((self.tmp / "race.log").exists())

    def test_truncated_http_reply_is_a_synctl_error(self) -> None:
        import http.client

        class CutOff:
            def open(self, *_args: Any, **_kwargs: Any) -> Any:
                raise http.client.IncompleteRead(b"", 10)

        with self.assertRaises(synctl.SynctlError) as caught:
            synctl._request(CutOff(), "http://ctl", "GET", "/flows")  # type: ignore[arg-type]
        self.assertIn("cannot reach http://ctl", str(caught.exception))

    def test_watch_refuses_existing_out_file_before_any_write(self) -> None:
        self._set_live_debug_flow("false")
        out_file = self.tmp / "kept.log"
        out_file.write_text("earlier bench pass\n")
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_REFUSED, out)
        self.assertIn("already exists", out)
        self.assertEqual(out_file.read_text(), "earlier bench pass\n")
        self.assertEqual(self.writes(), [])

    def test_watch_sigterm_during_connect_writes_no_log(self) -> None:
        original = self._set_live_debug_flow("false")
        real_subscribe = synctl._CommsClient.subscribe

        def subscribe_then_sigterm(client: Any, topic: str) -> None:
            real_subscribe(client, topic)
            signal.raise_signal(signal.SIGTERM)

        out_file = self.tmp / "sigterm-connect.log"
        with mock.patch.object(synctl._CommsClient, "subscribe", subscribe_then_sigterm):
            code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "5.0")
        self.assertEqual(code, 130, out)
        self.assertIn("cancelled before recording started; no log written", out)
        self.assertIn("restored previous flows and verified", out)
        self.assertFalse(out_file.exists())
        self.assertEqual(self.fake.flows, original)

    def test_watch_without_toggle_flags_a_deploy_during_recording(self) -> None:
        self._set_live_debug_flow("true")

        def deploy_elsewhere() -> None:
            self.fake.rev += 1

        self.fake.on_ws_subscribe = deploy_elsewhere
        out_file = self.tmp / "drift.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.3")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("changed during recording", out)
        self.assertEqual(self.writes(), [])

    def test_debug_line_escapes_every_line_break(self) -> None:
        line = synctl._format_debug_line({"name": "NHD raw replies", "msg": "a\r\nb\nc\rd"})
        self.assertTrue(line.endswith("NHD raw replies: a\\r\\nb\\nc\\rd\n"), line)
        self.assertEqual(line.count("\n"), 1)
        self.assertNotIn("\r", line)

    def test_watch_defers_sigint_during_initial_toggle_and_restores(self) -> None:
        original = self._set_live_debug_flow("false")
        self.fake.on_first_deploy = lambda: signal.raise_signal(signal.SIGINT)
        out_file = self.tmp / "sigint-toggle.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "5.0")
        self.assertEqual(code, 130, out)
        self.assertIn("enabled DEBUG_RAW on live flows", out)
        self.assertIn("restored previous flows and verified", out)
        self.assertIn("cancelled before recording started; no log written", out)
        self.assertNotIn("watching ", out)
        self.assertFalse(out_file.exists())
        self.assertEqual(self.fake.flows, original)

    def test_watch_does_not_overwrite_concurrent_deploy_before_verify(self) -> None:
        self._set_live_debug_flow("false")
        concurrent = [{"id": "new_tab", "type": "tab", "label": "Concurrent before verify"}]

        def race_after_toggle() -> None:
            self.fake.flows = list(concurrent)
            self.fake.rev += 1

        self.fake.after_first_deploy = race_after_toggle
        out_file = self.tmp / "race-verify.log"
        code, out = self.run_cli("watch", str(self.site), "--out", str(out_file), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("refusing to overwrite them", out)
        self.assertIn("synctl rollback", out)
        self.assertEqual(self.fake.deploy_count, 1)
        self.assertEqual(self.fake.flows, concurrent)

    def test_watch_handles_output_oserror_with_restore_failure(self) -> None:
        self._set_live_debug_flow("false")
        self.fake.restore_bump_rev = True
        # Put --out under a regular file so creating its folder raises an OSError after the toggle.
        blocker = self.tmp / "a-file"
        blocker.write_text("")
        code, out = self.run_cli("watch", str(self.site), "--out", str(blocker / "x.log"), "--duration", "0.2")
        self.assertEqual(code, synctl.EXIT_UNVERIFIED, out)
        self.assertIn("could not restore previous flows", out)
        self.assertIn("synctl rollback", out)
        self.assertIn("cannot write", out)

    def test_comms_ws_target_scheme_and_path(self) -> None:
        self.assertEqual(synctl._CommsClient("https://10.0.0.5:1880")._ws_target(), ("wss", "10.0.0.5", 1880, "/comms"))
        self.assertEqual(synctl._CommsClient("http://10.0.0.5/nr/")._ws_target(), ("ws", "10.0.0.5", 80, "/nr/comms"))
        self.assertEqual(synctl._CommsClient("https://[::1]:1880")._ws_target(), ("wss", "::1", 1880, "/comms"))
        with self.assertRaises(synctl.SynctlError):
            synctl._CommsClient("ftp://10.0.0.5")._ws_target()


if __name__ == "__main__":
    unittest.main()
