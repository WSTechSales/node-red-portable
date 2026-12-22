#!/usr/bin/env python3
"""Deploy a Site flow to a real SYN-CTL through stock Node-RED's admin API (stdlib only). See ADR 0016.

Usage:
  synctl.py status   SITE                      read-only: Node-RED version, projects, live tabs vs the Site flow
  synctl.py export   SITE [-o OUT.json]        read-only: save the live flows as an importable flow file
  synctl.py deploy   SITE [--flow FILE] [--force | --new-project [NAME]] [--yes]
  synctl.py rollback SITE [--backup FILE] [--yes]
  synctl.py delete-project SITE NAME [--yes]
  synctl.py prune SITE [--dry-run] [--yes]
  synctl.py activate SITE PROJECT [--yes]      switch to an existing project and verify
  synctl.py watch    SITE --out FILE [--node NAME | --all] [--duration SECS] [--yes]
                                              temporarily set DEBUG_RAW=true, record /comms debug output, restore on exit

SITE is a site name under sites/ or a path to a site folder. Connection settings come from the
gitignored sites/<site>/env.json. `nodeRed` describes the controller's web interface:
`host`, `tls` (true), `username`, `password`, and an optional `port` that only overrides the web
interface port (443/80 by scheme). Optional `editorUrl` (for example http://127.0.0.1:1880) talks
to that Node-RED editor directly with no login; it is for local proofs and tests only. Optional
top-level `tabEnv` maps tab environment variable names (e.g. `NHD_IP`, `KODI_URL`) to values
injected in memory at deploy time without editing the committed flow (ADR 0020).
Writes need `--yes` unless env.json sets `"agentDeploy": true`.

Login is the web interface login: POST /api/v1/login (exactly one attempt per run; the web login
locks out, so a rejected login stops the run and is never retried), then GET /api/v1/nodered/url
for the Node-RED editor address and its admin token. Every command ends with a best-effort
POST /api/v1/logout.
"""

from __future__ import annotations

import argparse
import base64
import copy
import dataclasses
import datetime as dt
import hashlib
import http.client
import ipaddress
import json
import os
import re
import secrets
import shlex
import signal
import socket
import ssl
import struct
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import validate_flow  # noqa: E402

PLACEHOLDER_NET = ipaddress.ip_network("192.0.2.0/24")
DEVICE_ADDR_ENV_RE = re.compile(r"^[A-Z][A-Z0-9_]*_(?:IP|URL)$")
IPV4_RE = re.compile(r"(?<![\d.])(\d{1,3}(?:\.\d{1,3}){3})(?![\d.])")
NOT_SET_RE = re.compile(r"(?:^|[^A-Za-z0-9])NOT-SET(?:$|[^A-Za-z0-9])", re.IGNORECASE)
WEB_PATHS = ("/api/v1/login", "/api/v1/nodered/url", "/api/v1/logout")  # the only web interface calls
EXIT_REFUSED = 3  # nothing was changed on the controller
EXIT_UNVERIFIED = 4  # a write was sent but the result could not be verified
_WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
DEFAULT_WATCH_NODE = "NHD raw replies"


class SynctlError(Exception):
    """A failure to report to the user; the message says what state the controller is in."""

    def __init__(self, message: str, code: int = 1) -> None:
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------- site and env


class Site:
    def __init__(self, arg: str) -> None:
        path = Path(arg)
        if not path.is_dir():
            path = REPO_ROOT / "sites" / arg
        if not path.is_dir():
            raise SynctlError(f"site '{arg}' not found (looked for {path})")
        self.dir = path.resolve()
        self.name = self.dir.name
        env_path = self.dir / "env.json"
        if not env_path.is_file():
            raise SynctlError(f"{env_path} not found; copy sites/_template/env.example.json and fill nodeRed")
        try:
            self.env = json.loads(env_path.read_text(encoding="utf-8-sig"))
        except (OSError, json.JSONDecodeError) as exc:
            raise SynctlError(f"cannot read {env_path}: {exc}") from exc
        self.backups = self.dir / "backups"

    @property
    def node_red(self) -> Dict[str, Any]:
        nr = self.env.get("nodeRed")
        return nr if isinstance(nr, dict) else {}

    @property
    def agent_deploy(self) -> bool:
        return self.env.get("agentDeploy") is True

    @property
    def tab_env(self) -> Dict[str, Any]:
        if "tabEnv" not in self.env:
            return {}
        raw = self.env["tabEnv"]
        if not isinstance(raw, dict):
            raise SynctlError("env.json tabEnv must be an object mapping tab env var names to values", EXIT_REFUSED)
        return raw

    def flow_path(self, override: Optional[str]) -> Path:
        if override:
            return Path(override)
        flows = sorted(p for p in (self.dir / "flows").glob("*.json"))
        if len(flows) != 1:
            names = ", ".join(p.name for p in flows) or "none"
            raise SynctlError(f"expected one flow in {self.dir / 'flows'} (found {names}); pass --flow")
        return flows[0]

    def manifests(self) -> List[str]:
        return [
            str(p) for p in sorted((self.dir / "panels").glob("*.json")) if not p.name.endswith(".panel.json")
        ]


@dataclasses.dataclass(frozen=True)
class Connection:
    web_base: str  # web interface, scheme://host[:port], no path
    host: str
    username: str
    password: str
    editor_url: str = ""  # set: talk to this Node-RED editor directly, no login (local proofs and tests)


def parse_connection(node_red: Dict[str, Any]) -> Connection:
    host = str(node_red.get("host") or "").strip()
    if not host:
        raise SynctlError("env.json nodeRed.host (the SYN-CTL address) is empty")
    try:
        if ipaddress.ip_address(host) in PLACEHOLDER_NET:
            raise SynctlError(f"env.json nodeRed.host is the placeholder {host}; set the real SYN-CTL address")
    except ValueError:
        pass
    tls = node_red.get("tls", True) not in (False, "false")
    port = node_red.get("port")
    suffix = "" if port in (None, "", "null") else f":{int(port)}"
    editor_url = str(node_red.get("editorUrl") or "").strip().rstrip("/")
    return Connection(
        f"{'https' if tls else 'http'}://{host}{suffix}", host,
        str(node_red.get("username") or ""), str(node_red.get("password") or ""), editor_url,
    )


# ---------------------------------------------------------------- admin API client


def _opener() -> urllib.request.OpenerDirector:
    # SYN-CTL ships a self-signed certificate; no proxy, so a LAN controller is reached directly.
    ctx = ssl.create_default_context()
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=ctx))


def _request(
    opener: urllib.request.OpenerDirector, base: str, method: str, path: str, body: Any = None,
    headers: Optional[Dict[str, str]] = None, token: str = "", timeout: float = 30.0,
) -> Tuple[int, Any]:
    data: Optional[bytes] = None
    req_headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        req_headers["Content-Type"] = "application/json"
    if token:
        req_headers["Authorization"] = f"Bearer {token}"
    req_headers.update(headers or {})
    req = urllib.request.Request(base + path, data=data, method=method, headers=req_headers)
    try:
        try:
            with opener.open(req, timeout=timeout) as resp:
                status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
    except (urllib.error.URLError, OSError, http.client.HTTPException) as exc:
        reason = getattr(exc, "reason", exc)
        raise SynctlError(f"cannot reach {base}: {reason}") from exc
    try:
        payload = json.loads(raw.decode("utf-8")) if raw else None
    except (UnicodeDecodeError, json.JSONDecodeError):
        payload = raw.decode("utf-8", "replace")
    return status, payload


def _b64(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


class AdminApi:
    """Node-RED admin API client. Web login (once) yields the editor address and token; editor calls carry it."""

    def __init__(self, conn: Connection, timeout: float = 30.0) -> None:
        self.conn = conn
        self.timeout = timeout
        self.base = conn.editor_url  # the Node-RED editor; filled in by login() unless editorUrl is set
        self.token = ""  # Node-RED admin Bearer token
        self.web_token = ""  # web interface Bearer token, used only for /api/v1 calls
        self.opener = _opener()

    def _web(self, method: str, path: str, body: Any = None, token: str = "") -> Tuple[int, Any]:
        if path not in WEB_PATHS:
            raise SynctlError(f"refusing web interface call {path}")
        return _request(self.opener, self.conn.web_base, method, path, body, token=token, timeout=self.timeout)

    def login(self) -> None:
        if self.conn.editor_url:
            return  # direct editor mode: no login, no /api/v1 calls
        if not (self.conn.username and self.conn.password):
            raise SynctlError("set nodeRed.username and nodeRed.password in env.json (the SYN-CTL web interface login)")
        status, info = self._web(
            "POST", "/api/v1/login", {"username": _b64(self.conn.username), "password": _b64(self.conn.password)}
        )
        if status != 200 or not isinstance(info, dict):
            raise SynctlError(f"POST /api/v1/login returned {status}: is {self.conn.web_base} a SYN-CTL web interface?")
        result = info.get("result")
        if result == 2:
            raise SynctlError(
                f"the web interface login is locked out for {info.get('lockTime', '?')} seconds. "
                "synctl made one attempt and will not retry; wait, then run again."
            )
        if result == 3 or info.get("firstlogin") == 1:
            raise SynctlError(
                "the web interface requires a password change: log in once in a browser, set a new password, "
                "update nodeRed.password in env.json, then run again."
            )
        if result != 0 or not info.get("token"):
            raise SynctlError(
                "the web interface login was rejected (bad credentials). Check nodeRed.username and "
                "nodeRed.password in env.json. synctl made one attempt and will not retry or try other credentials."
            )
        self.web_token = str(info["token"])
        status, info = self._web("GET", "/api/v1/nodered/url", token=self.web_token)
        result = info.get("result") if isinstance(info, dict) else None
        if status != 200 or not isinstance(result, dict):
            raise SynctlError(f"GET /api/v1/nodered/url returned {status}: {_error_text(info)}")
        # Read the raw value: the token is base64 and contains "+", which parse_qs would turn into a space.
        found = re.search(r"[?&]access_token=([^&#]+)", str(result.get("url") or ""))
        token = urllib.parse.unquote(found.group(1)) if found else ""
        port = result.get("port")
        if not token or not port:
            raise SynctlError("the controller did not return a Node-RED address and access token")
        self.token = token
        self.base = f"{result.get('protocol') or 'https'}://{self.conn.host}:{port}"

    def logout(self) -> None:
        """Best effort: never fails the command."""
        if not self.web_token:
            return
        try:
            self._web("POST", "/api/v1/logout", token=self.web_token)
        except Exception:  # noqa: BLE001
            pass
        self.web_token = ""

    def call(
        self, method: str, path: str, body: Any = None, headers: Optional[Dict[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> Tuple[int, Any]:
        if "/auth/" in path or "/api/v1" in path:
            raise SynctlError(f"refusing editor call {path}: credentials and the web interface API are not for the editor")
        status, payload = _request(
            self.opener, self.base, method, path, body, headers, self.token, timeout or self.timeout
        )
        if status == 401:
            raise SynctlError(f"the controller rejected the login token (401) on {method} {path}")
        if status == 403:
            raise SynctlError(f"this login lacks permission for {method} {path} (403): {_error_text(payload)}")
        return status, payload

    def get_json(self, path: str, headers: Optional[Dict[str, str]] = None) -> Any:
        status, payload = self.call("GET", path, headers=headers)
        if status != 200:
            raise SynctlError(f"GET {path} returned {status}: {_error_text(payload)}")
        return payload


def _error_text(payload: Any) -> str:
    if isinstance(payload, dict):
        return str(payload.get("error") or payload.get("message") or payload.get("code") or payload)
    return str(payload)[:300]


V2 = {"Node-RED-API-Version": "v2"}


# ---------------------------------------------------------------- reads


def read_flows(api: AdminApi) -> Tuple[str, List[Dict[str, Any]]]:
    data = api.get_json("/flows", headers=V2)
    if not isinstance(data, dict) or not isinstance(data.get("flows"), list):
        raise SynctlError("GET /flows (v2) did not return {rev, flows}")
    return str(data.get("rev") or ""), data["flows"]


def node_red_version(api: AdminApi) -> str:
    status, payload = api.call("GET", "/settings")
    return str(payload.get("version") or "?") if status == 200 and isinstance(payload, dict) else "?"


def active_project(api: AdminApi) -> str:
    """The active Node-RED project, or "" when the projects feature is off."""
    status, payload = api.call("GET", "/projects")
    if status == 200 and isinstance(payload, dict) and payload.get("active"):
        return str(payload["active"])
    return ""


def project_list(api: AdminApi) -> Tuple[str, List[str]]:
    status, data = api.call("GET", "/projects")
    if status != 200 or not isinstance(data, dict) or not isinstance(data.get("projects"), list):
        raise SynctlError("Node-RED projects API unavailable", EXIT_REFUSED)
    if not all(isinstance(name, str) for name in data["projects"]):
        raise SynctlError("unexpected project list", EXIT_REFUSED)
    return data.get("active") or "", data["projects"]


def confirm_active(api: AdminApi, name: str) -> None:
    active = active_project(api)
    if active != name:
        raise SynctlError(f"expected active project '{name}', found '{active or '(none)'}'")


def tabs(flows: Sequence[Dict[str, Any]]) -> Dict[str, str]:
    return {str(n.get("id")): str(n.get("label") or n.get("id")) for n in flows if n.get("type") == "tab"}


# ---------------------------------------------------------------- helpers


def now_stamp() -> str:
    return dt.datetime.now().strftime("%Y%m%d-%H%M%S")


def write_backup(site: Site, project: str, host: str, flows: List[Dict[str, Any]], kind: str = "backup") -> Path:
    site.backups.mkdir(parents=True, exist_ok=True)
    stem = f"{now_stamp()}-{kind}-{project or 'unknown'}"
    path = site.backups / f"{stem}.json"
    n = 2
    while path.exists():  # two backups in one second must not overwrite each other
        path = site.backups / f"{stem}-{n}.json"
        n += 1
    record = {"site": site.name, "host": host, "project": project, "taken": dt.datetime.now().isoformat(timespec="seconds"), "flows": flows}
    path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return path


def load_flow_file(path: Path) -> List[Dict[str, Any]]:
    try:
        return validate_flow._load_flow(str(path))
    except validate_flow.InputError as exc:
        raise SynctlError(str(exc)) from exc


def _env_value_text(name: str, value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (int, float)):
        return str(value)
    if isinstance(value, str):
        return value
    raise SynctlError(
        f"env.json tabEnv.{name} must be a string, number, or boolean; nothing was sent.", EXIT_REFUSED
    )


def _device_addr_problem(value: str) -> Optional[str]:
    stripped = value.strip()
    if not stripped:
        return "is empty"
    for match in IPV4_RE.finditer(stripped):
        try:
            if ipaddress.ip_address(match.group(1)) in PLACEHOLDER_NET:
                return f"still holds a 192.0.2.x placeholder ({stripped})"
        except ValueError:
            continue
    if NOT_SET_RE.search(stripped):
        return f"still holds a NOT-SET placeholder ({stripped})"
    return None


def apply_tab_env(
    flows: Sequence[Dict[str, Any]], overrides: Dict[str, Any], *, check_device_addrs: bool = True
) -> List[Dict[str, Any]]:
    """Return a copy of flows with tabEnv overrides applied to tab nodes only; refuse unknown vars or placeholders."""
    patched = copy.deepcopy(list(flows))
    by_name: Dict[str, List[Tuple[str, Dict[str, Any]]]] = {}
    for node in patched:
        if node.get("type") != "tab" or not isinstance(node.get("env"), list):
            continue
        tab_label = str(node.get("label") or node.get("id") or "tab")
        for entry in node["env"]:
            if isinstance(entry, dict) and isinstance(entry.get("name"), str) and entry["name"]:
                by_name.setdefault(entry["name"], []).append((tab_label, entry))

    missing = [name for name in overrides if name not in by_name]
    if missing:
        raise SynctlError(
            f"env.json tabEnv names tab env var(s) not present in the flow: {', '.join(missing)}; nothing was sent.",
            EXIT_REFUSED,
        )

    for name, raw_value in overrides.items():
        text = _env_value_text(name, raw_value)
        for _, entry in by_name[name]:
            entry["value"] = text

    if not check_device_addrs:
        return patched

    problems: List[str] = []
    for name, targets in by_name.items():
        if not DEVICE_ADDR_ENV_RE.match(name):
            continue
        for tab_label, entry in targets:
            raw = entry.get("value")
            value = "" if raw is None else str(raw)
            issue = _device_addr_problem(value)
            if issue:
                problems.append(f"{name} (tab '{tab_label}') {issue}")
    if problems:
        detail = "; ".join(problems)
        raise SynctlError(
            f"device tab env var(s) not configured: {detail}. Set them in env.json tabEnv; nothing was sent.",
            EXIT_REFUSED,
        )
    return patched


def validate_site_flow(
    site: Site, flow_path: Path, flows: List[Dict[str, Any]], label: Optional[str] = None
) -> None:
    manifests = site.manifests()
    try:
        panels = validate_flow._load_panels(manifests) if manifests else None
        sources = validate_flow._load_panel_sources(manifests)
    except validate_flow.InputError as exc:
        raise SynctlError(str(exc)) from exc
    findings = validate_flow.validate_flow(flows, panels=panels, panel_sources=sources)
    errors = [f for f in findings if f.level == "ERROR"]
    display = label or flow_path.name
    if errors:
        report = validate_flow.format_human(errors)
        raise SynctlError(f"{label or flow_path} fails validation; nothing was sent.\n{report}", EXIT_REFUSED)
    print(f"validated {display}: 0 errors, {len(findings)} warning(s)")


def require_write_ok(site: Site, yes: bool, action: str) -> None:
    if site.agent_deploy or yes:
        return
    raise SynctlError(
        f"{action} changes the SYN-CTL at {site.node_red.get('host')}. This site's env.json does not set "
        '"agentDeploy": true, so pass --yes to confirm (agents: only after the user asked for it).',
        EXIT_REFUSED,
    )


def push_flows(api: AdminApi, flows: List[Dict[str, Any]], rev: str) -> None:
    """Full deploy against the rev just read; a stale rev means someone else deployed in between."""
    status, payload = api.call(
        "POST", "/flows", {"flows": flows, "rev": rev},
        headers={**V2, "Node-RED-Deployment-Type": "full"}, timeout=120,
    )
    if status == 409:
        raise SynctlError(
            "the controller's flows changed since they were read (version_mismatch: someone deployed in "
            "between). No flows were written.",
            EXIT_REFUSED,
        )
    if status not in (200, 204):
        raise SynctlError(f"deploy returned {status}: {_error_text(payload)}")


def _canonical(flows: Sequence[Dict[str, Any]]) -> str:
    return json.dumps(sorted(flows, key=lambda n: str(n.get("id"))), sort_keys=True)


def verify_and_commit(api: AdminApi, project: str, sent: List[Dict[str, Any]], message: str) -> List[str]:
    """Post-deploy checks; returns the list of problems (empty when every check passed)."""
    problems: List[str] = []
    _, live = read_flows(api)
    print(f"live nodes: {len(live)} (expected {len(sent)})")
    if len(live) != len(sent):
        problems.append(f"live flow has {len(live)} nodes, expected {len(sent)}")
    elif _canonical(live) != _canonical(sent):
        problems.append("the live flows differ from the flows that were sent")
    if problems:
        return problems  # never commit a deploy that did not land as sent

    if not project:
        print("projects are off on this controller; nothing to commit")
        return problems
    # Each project names its own flow file (package.json node-red.settings.flowFile).
    if active_project(api) != project:
        return [f"project '{project}' is no longer active, skipping commit"]
    path = "/projects/" + urllib.parse.quote(project, safe="")
    info = api.get_json(path)
    flow_file = str(((info or {}).get("files") or {}).get("flow") or "") if isinstance(info, dict) else ""
    if not flow_file:
        problems.append(f"project '{project}' reports no flow file: the flow is deployed but not committed")
        return problems
    status, payload = api.call("POST", f"{path}/stage/{flow_file}")
    if status != 200:
        problems.append(
            f"stage {flow_file} returned {status} ({_error_text(payload)}): the flow is deployed but not "
            "committed, so a SYN-CTL restart can revert it"
        )
        return problems
    status, payload = api.call("POST", f"{path}/commit", {"message": message})
    if status == 200:
        print(f"committed in project '{project}': {message}")
    elif status == 400:
        print(f"project '{project}' had nothing new to commit")
    else:
        problems.append(f"commit returned {status}: {_error_text(payload)}")
    return problems


# ---------------------------------------------------------------- commands


def cmd_status(site: Site, connect: Any, args: argparse.Namespace) -> int:
    api = connect()
    version = node_red_version(api)
    project = active_project(api)
    _, live = read_flows(api)
    print(f"SYN-CTL:  {api.base}")
    print(f"runtime:  Node-RED {version}, {len(live)} nodes")
    print(f"project:  {project or '(projects are off)'}")
    print(f"agentDeploy: {'true' if site.agent_deploy else 'false'}")
    live_tabs = tabs(live)
    print(f"live tabs ({len(live_tabs)}): {', '.join(live_tabs.values()) or '(none)'}")
    try:
        flow_path = site.flow_path(args.flow)
        ours = load_flow_file(flow_path)
    except SynctlError as exc:
        print(f"site flow: {exc}")
        return 0
    ours_tabs = tabs(ours)
    missing = [l for i, l in ours_tabs.items() if i not in live_tabs]
    extra = [l for i, l in live_tabs.items() if i not in ours_tabs]
    expected = ours
    tab_env_note = ""
    try:
        overrides = site.tab_env
        expected = apply_tab_env(ours, overrides)
    except SynctlError as exc:
        tab_env_note = str(exc)
    same = _canonical(live) == _canonical(expected)
    print(f"site flow {flow_path.name}: {'matches the live flows' if same else 'differs from the live flows'}")
    if tab_env_note:
        print(f"  tabEnv: {tab_env_note}")
    if missing:
        print(f"  not on the controller: {', '.join(missing)}")
    if extra:
        print(f"  only on the controller: {', '.join(extra)}")
    return 0


def cmd_export(site: Site, connect: Any, args: argparse.Namespace) -> int:
    api = connect()
    project = active_project(api)
    _, live = read_flows(api)
    out = Path(args.output) if args.output else site.backups / f"{now_stamp()}-export-{project or 'unknown'}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(live, indent=2) + "\n", encoding="utf-8")
    print(f"exported {len(live)} nodes to {out}")
    return 0


def created_projects(site: Site) -> List[str]:
    path = site.backups / "created-projects.json"
    try:
        names = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        raise SynctlError(f"cannot read {path}: {exc}", EXIT_REFUSED) from exc
    if not isinstance(names, list) or not all(isinstance(n, str) and n for n in names):
        raise SynctlError(f"expected a list of project names in {path}", EXIT_REFUSED)
    return list(dict.fromkeys(names))


def save_created(site: Site, names: List[str]) -> None:
    path = site.backups / "created-projects.json"
    temp = path.with_suffix(".tmp")
    try:
        temp.write_text(json.dumps(names, indent=2) + "\n", encoding="utf-8")
        temp.replace(path)
    except OSError as exc:
        raise SynctlError(f"cannot update {path}: {exc}", EXIT_UNVERIFIED) from exc


def require_created(names: List[str], name: str) -> None:
    if name not in names:
        raise SynctlError(f"project '{name}' is unlisted. To remove it, delete it in the Node-RED editor.", EXIT_REFUSED)


def delete_project(api: AdminApi, site: Site, created: List[str], name: str, active: str) -> Tuple[str, List[str]]:
    require_created(created, name)
    if name == active:
        raise SynctlError(f"cannot delete active project '{name}'", EXIT_REFUSED)
    path = "/projects/" + urllib.parse.quote(name, safe="")
    try:
        status, payload = api.call("DELETE", path, timeout=120)
        if status != 204:
            raise SynctlError(f"DELETE returned {status}: {_error_text(payload)}")
        current, projects = project_list(api)
        if name in projects or name == current:
            raise SynctlError("still present on controller")
    except SynctlError as exc:
        raise SynctlError(f"delete of '{name}' not verified: {exc}", EXIT_UNVERIFIED) from exc
    print(f"deleted project: {name}")
    created.remove(name)
    save_created(site, created)
    return current, projects


def cmd_delete_project(site: Site, connect: Any, args: argparse.Namespace) -> int:
    require_write_ok(site, args.yes, "delete-project")
    created = created_projects(site)
    require_created(created, args.project)
    api = connect()
    active, projects = project_list(api)
    if args.project not in projects:
        raise SynctlError(f"unknown project '{args.project}'", EXIT_REFUSED)
    delete_project(api, site, created, args.project, active)
    return 0


def cmd_prune(site: Site, connect: Any, args: argparse.Namespace) -> int:
    if not args.dry_run:
        require_write_ok(site, args.yes, "prune")
    created = created_projects(site)
    api = connect()
    active, projects = project_list(api)
    for name in created.copy():
        if name == active:
            continue
        if name not in projects:
            if not args.dry_run:
                created.remove(name)
                save_created(site, created)
        elif args.dry_run:
            print(f"would delete project: {name}")
        else:
            active, projects = delete_project(api, site, created, name, active)
    return 0


def cmd_deploy(site: Site, connect: Any, args: argparse.Namespace) -> int:
    flow_path = site.flow_path(args.flow)
    flows = load_flow_file(flow_path)
    validate_site_flow(site, flow_path, flows)
    overrides = site.tab_env
    sent = apply_tab_env(flows, overrides)
    if overrides:
        print(f"applied tabEnv override(s): {', '.join(overrides)}")
        validate_site_flow(site, flow_path, sent, label=f"{flow_path.name} (with tabEnv)")
    require_write_ok(site, args.yes, "deploy")
    api = connect()
    new = args.new_project
    if new is not None:
        created = created_projects(site)
        new = new or f"{site.name}-{now_stamp()}"
        if new.startswith((".", "-")) or "/" in new or "\\" in new or not new.strip():
            raise SynctlError(f"invalid project name '{new}'", EXIT_REFUSED)
        project, names = project_list(api)
        if new in names:
            raise SynctlError(f"project '{new}' already exists", EXIT_REFUSED)
        if not project or project not in names:
            raise SynctlError("no active project to switch back to", EXIT_REFUSED)
    else:
        project = active_project(api)
    rev, live = read_flows(api)
    backup = write_backup(site, project, str(site.node_red.get("host")), live)
    print(f"backed up {len(live)} live nodes to {backup}")

    ours = tabs(sent)
    extra = [label for tid, label in tabs(live).items() if tid not in ours]
    if new is None and extra and not args.force:
        raise SynctlError(
            f"the controller has tabs that are not in {flow_path.name}: {', '.join(extra)}. "
            "Deploy replaces all flows, so nothing was sent. Choose one:\n"
            "  --new-project [NAME]  deploy in a new project without replacing anything\n"
            "  --force               replace them (the backup above restores them)\n"
            f"  synctl export {site.name}  to pull those tabs down first",
            EXIT_REFUSED,
        )

    undo = ""
    previous = project
    if new is not None:
        confirm_active(api, project)
        undo = f"synctl activate {shlex.quote(args.site)} {shlex.quote(project)}"
        if not site.agent_deploy:
            undo += " --yes"
        print(f"previous project: {project}\nswitch back without deleting: {undo}")
    try:
        if new is not None:
            status, _ = api.call("POST", "/projects", {
                "name": new, "files": {"flow": "flow.json"}, "credentialSecret": secrets.token_hex(32),
            }, timeout=120)
            if status != 200:
                raise SynctlError(f"create project '{new}' returned {status}")
            if new not in created:
                created.append(new)
                save_created(site, created)
            project = new
            rev, initial = read_flows(api)
            confirm_active(api, project)
            if initial or not rev:
                raise SynctlError("expected an empty new project with a flow revision")
        push_flows(api, sent, rev)
        print(f"deployed {flow_path.name} ({len(sent)} nodes)")
        message = f"deploy: {site.name}/{flow_path.name} [{dt.datetime.now().strftime('%Y-%m-%d %H:%M')}] via node-red-portable"
        problems = verify_and_commit(api, project, sent, message)
    except SynctlError as exc:
        if new is None:
            raise
        if project != new:
            return _finish([str(exc)], site, undo)
        problems = [str(exc)]
    record = {
        "project": project,
        "backup": str(backup),
        "flow": str(flow_path),
        "deployed": dt.datetime.now().isoformat(timespec="seconds"),
        "problems": problems,
    }
    if new is not None:
        record["previous"] = previous
        if not problems:
            undo = f"synctl rollback {shlex.quote(args.site)}" + ("" if site.agent_deploy else " --yes")
            print(f"undo and remove project: {undo}")
    (site.backups / "last-deploy.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return _finish(problems, site, undo)


def _finish(problems: List[str], site: Site, undo: str = "") -> int:
    if problems:
        print("DEPLOY NOT VERIFIED:")
        for p in problems:
            print(f"  - {p}")
        undo = undo or f"synctl rollback {site.name}"
        print(f"  undo: {undo}")
        return EXIT_UNVERIFIED
    print("DEPLOY OK")
    return 0


def cmd_rollback(site: Site, connect: Any, args: argparse.Namespace) -> int:
    require_write_ok(site, args.yes, "rollback")
    if args.backup:
        backup_path = Path(args.backup)
    else:
        last = site.backups / "last-deploy.json"
        if not last.is_file():
            raise SynctlError(f"no {last}; pass --backup FILE", EXIT_REFUSED)
        deployment = json.loads(last.read_text(encoding="utf-8"))
        if "previous" in deployment:
            name, previous = deployment["project"], deployment["previous"]
            created = created_projects(site)
            require_created(created, name)
            api = connect()
            active, projects = project_list(api)
            if active != name or previous not in projects or previous == name:
                raise SynctlError(f"cannot roll back '{name}' to '{previous}' with '{active}' active", EXIT_REFUSED)
            switch_project(api, previous)
            delete_project(api, site, created, name, previous)
            return 0
        backup_path = Path(deployment["backup"])
    record = json.loads(backup_path.read_text(encoding="utf-8"))
    flows, project = record.get("flows"), str(record.get("project") or "")
    if not isinstance(flows, list):
        raise SynctlError(f"{backup_path} holds no flows array", EXIT_REFUSED)
    api = connect()
    rev, live = read_flows(api)
    active = active_project(api)
    if project != active:
        raise SynctlError(
            f"the backup is of project '{project or '(none)'}' but '{active or '(none)'}' is active; "
            "switch projects in the editor first. Nothing was changed.",
            EXIT_REFUSED,
        )
    safety = write_backup(site, active, str(site.node_red.get("host")), live, kind="pre-rollback")
    print(f"saved the current flows to {safety}")
    push_flows(api, flows, rev)
    print(f"restored {backup_path.name} ({len(flows)} nodes)")
    message = f"rollback: {site.name} to {backup_path.name} via node-red-portable"
    return _finish(verify_and_commit(api, project, flows, message), site)


def cmd_activate(site: Site, connect: Any, args: argparse.Namespace) -> int:
    require_write_ok(site, args.yes, "activate")
    api = connect()
    _, names = project_list(api)
    if args.project not in names:
        raise SynctlError(f"unknown project '{args.project}'", EXIT_REFUSED)
    switch_project(api, args.project)
    return 0


def switch_project(api: AdminApi, name: str) -> None:
    path = "/projects/" + urllib.parse.quote(name, safe="")
    try:
        status, _ = api.call("PUT", path, {"active": True}, timeout=120)
        if status != 200:
            raise SynctlError(f"switch returned {status}")
        confirm_active(api, name)
    except SynctlError as exc:
        raise SynctlError(f"switch not verified: {exc}", EXIT_UNVERIFIED) from exc
    print(f"active project: {name}")


# ---------------------------------------------------------------- /comms watch


class _CommsClient:
    """Minimal stdlib RFC 6455 client for Node-RED's /comms WebSocket (ws:// and wss://)."""

    def __init__(self, base: str, token: str = "", timeout: float = 10.0) -> None:
        self.base = base
        self.token = token
        self.timeout = timeout
        self.sock: Optional[socket.socket] = None
        self.buf = bytearray()
        self.frag = bytearray()
        self.frag_active = False

    def _ws_target(self) -> Tuple[str, str, int, str]:
        parsed = urllib.parse.urlparse(self.base)
        scheme = parsed.scheme.lower()
        if scheme not in ("http", "https"):
            raise SynctlError(f"unsupported editor URL scheme '{parsed.scheme}' for /comms")
        host = parsed.hostname
        if not host:
            raise SynctlError(f"editor URL '{self.base}' has no host")
        port = parsed.port or (443 if scheme == "https" else 80)
        path = parsed.path.rstrip("/") + "/comms"
        return ("wss" if scheme == "https" else "ws"), host, port, path

    def connect(self) -> None:
        ws_scheme, host, port, path = self._ws_target()
        host_hdr = f"[{host}]:{port}" if ":" in host else f"{host}:{port}"
        try:
            raw_sock = socket.create_connection((host, port), timeout=self.timeout)
            if ws_scheme == "wss":
                # SYN-CTL ships a self-signed certificate, matching _opener().
                ctx = ssl.create_default_context()
                ctx.check_hostname = False
                ctx.verify_mode = ssl.CERT_NONE
                self.sock = ctx.wrap_socket(raw_sock, server_hostname=host)
            else:
                self.sock = raw_sock
            self.sock.settimeout(self.timeout)
            key = base64.b64encode(os.urandom(16)).decode("ascii")
            req = (
                f"GET {path} HTTP/1.1\r\n"
                f"Host: {host_hdr}\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {key}\r\n"
                "Sec-WebSocket-Version: 13\r\n\r\n"
            )
            self.sock.sendall(req.encode("ascii"))
            deadline = time.monotonic() + self.timeout
            while b"\r\n\r\n" not in self.buf:
                rem = deadline - time.monotonic()
                if rem <= 0:
                    raise SynctlError(f"WebSocket handshake timed out for {ws_scheme}://{host_hdr}{path}")
                self.sock.settimeout(rem)
                chunk = self.sock.recv(4096)
                if not chunk:
                    raise SynctlError(f"WebSocket handshake closed by {host_hdr}")
                self.buf.extend(chunk)
            hdr_end = self.buf.index(b"\r\n\r\n")
            hdr_text = bytes(self.buf[:hdr_end]).decode("iso-8859-1")
            del self.buf[: hdr_end + 4]
            lines = hdr_text.split("\r\n")
            if not lines or " 101 " not in lines[0]:
                raise SynctlError(f"WebSocket upgrade rejected: {lines[0] if lines else 'empty response'}")
            headers: Dict[str, str] = {}
            for line in lines[1:]:
                if ":" in line:
                    k, v = line.split(":", 1)
                    headers[k.strip().lower()] = v.strip()
            expected = base64.b64encode(hashlib.sha1((key + _WS_MAGIC).encode("ascii")).digest()).decode("ascii")
            if headers.get("sec-websocket-accept") != expected:
                raise SynctlError("WebSocket upgrade failed Sec-WebSocket-Accept verification")
            if self.token:
                self._send_json({"auth": self.token})
                self._wait_auth(deadline)
        except OSError as exc:
            self.close()
            raise SynctlError(f"cannot open /comms stream at {ws_scheme}://{host_hdr}{path}: {exc}") from exc
        except SynctlError:
            self.close()
            raise

    def _wait_auth(self, deadline: float) -> None:
        # Node-RED handles {"auth": token} asynchronously; wait for {"auth": "ok"} before subscribing.
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                raise SynctlError("timed out waiting for /comms authentication reply")
            msgs = self.recv_messages(timeout=rem)
            if msgs is None:
                raise SynctlError("the controller closed /comms during authentication")
            for item in msgs:
                if "auth" in item:
                    if item["auth"] == "ok":
                        return
                    raise SynctlError(f"the controller rejected /comms authentication: {item['auth']}")

    def subscribe(self, topic: str) -> None:
        self._send_json({"subscribe": topic})

    def _send_json(self, obj: Dict[str, Any]) -> None:
        self._send_frame(0x1, json.dumps(obj).encode("utf-8"))

    def _send_frame(self, opcode: int, payload: bytes = b"") -> None:
        if self.sock is None:
            raise SynctlError("WebSocket is closed")
        mask = os.urandom(4)
        length = len(payload)
        hdr = bytearray([0x80 | opcode])
        if length < 126:
            hdr.append(0x80 | length)
        elif length < 65536:
            hdr.append(0x80 | 126)
            hdr.extend(struct.pack("!H", length))
        else:
            hdr.append(0x80 | 127)
            hdr.extend(struct.pack("!Q", length))
        hdr.extend(mask)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(hdr) + masked)

    def _ensure(self, count: int, deadline: float) -> None:
        assert self.sock is not None
        while len(self.buf) < count:
            rem = deadline - time.monotonic()
            if rem <= 0:
                raise socket.timeout("timed out waiting for WebSocket frame")
            self.sock.settimeout(rem)
            chunk = self.sock.recv(max(4096, count - len(self.buf)))
            if not chunk:
                raise EOFError("WebSocket closed")
            self.buf.extend(chunk)

    def _read_frame(self, timeout: float) -> Tuple[bool, int, bytes]:
        deadline = time.monotonic() + timeout
        self._ensure(2, deadline)
        b0, b1 = self.buf[0], self.buf[1]
        pos = 2
        fin = (b0 & 0x80) != 0
        opcode = b0 & 0x0F
        masked = (b1 & 0x80) != 0
        length = b1 & 0x7F
        if length == 126:
            self._ensure(pos + 2, deadline)
            length = struct.unpack("!H", self.buf[pos : pos + 2])[0]
            pos += 2
        elif length == 127:
            self._ensure(pos + 8, deadline)
            length = struct.unpack("!Q", self.buf[pos : pos + 8])[0]
            pos += 8
        mask_key: Optional[bytes] = None
        if masked:
            self._ensure(pos + 4, deadline)
            mask_key = bytes(self.buf[pos : pos + 4])
            pos += 4
        self._ensure(pos + length, deadline)
        payload = bytes(self.buf[pos : pos + length])
        del self.buf[: pos + length]
        if mask_key is not None:
            payload = bytes(b ^ mask_key[i % 4] for i, b in enumerate(payload))
        return fin, opcode, payload

    def recv_messages(self, timeout: float = 0.5) -> Optional[List[Dict[str, Any]]]:
        """Return decoded message dicts, [] on timeout, or None on close."""
        if self.sock is None:
            return None
        deadline = time.monotonic() + timeout
        while True:
            rem = deadline - time.monotonic()
            if rem <= 0:
                return []
            try:
                fin, opcode, payload = self._read_frame(rem)
            except (socket.timeout, TimeoutError):
                return []
            except (EOFError, OSError):
                return None
            if opcode == 0x9:  # ping -> pong
                try:
                    self._send_frame(0xA, payload)
                except OSError:
                    return None
                continue
            if opcode == 0xA:  # pong
                continue
            if opcode == 0x8:  # close
                return None
            if opcode == 0x1:  # text
                self.frag = bytearray(payload)
                self.frag_active = not fin
            elif opcode == 0x0 and self.frag_active:  # continuation
                self.frag.extend(payload)
                if fin:
                    self.frag_active = False
            else:
                continue
            if self.frag_active:
                continue
            try:
                decoded = json.loads(self.frag.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
            items = decoded if isinstance(decoded, list) else [decoded]
            return [item for item in items if isinstance(item, dict)]

    def close(self) -> None:
        if self.sock is None:
            return
        try:
            self._send_frame(0x8)
        except Exception:  # noqa: BLE001
            pass
        try:
            self.sock.close()
        except Exception:  # noqa: BLE001
            pass
        self.sock = None


def _utc_stamp() -> str:
    now = dt.datetime.now(dt.timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def _format_debug_line(data: Dict[str, Any]) -> str:
    name = str(data.get("name") or data.get("id") or "debug")
    payload = data.get("msg")
    if isinstance(payload, str):
        text = payload.replace("\r\n", "\\r\\n").replace("\n", "\\n").replace("\r", "\\r")
    else:
        text = json.dumps(payload, ensure_ascii=False)
    return f"{_utc_stamp()} {name}: {text}\n"


def _debug_matches(data: Dict[str, Any], target_node: str, show_all: bool) -> bool:
    if show_all:
        return True
    return data.get("name") == target_node or data.get("id") == target_node


def _restore_live_flows(
    api: AdminApi, site: Site, expected_project: str, expected_rev: str,
    original: List[Dict[str, Any]], backup: Path,
) -> Optional[str]:
    """Restore previous live flows against expected_rev and project without committing; return error or None."""
    try:
        active_now = active_project(api)
        if active_now != expected_project:
            raise SynctlError(
                f"active project changed from '{expected_project or '(none)'}' to '{active_now or '(none)'}' "
                "during watch; refusing to overwrite it"
            )
        push_flows(api, original, expected_rev)
        _, after = read_flows(api)
        if len(after) != len(original) or _canonical(after) != _canonical(original):
            raise SynctlError("live flows after restore differ from the backup")
        print("restored previous flows and verified")
        return None
    except SynctlError as exc:
        cmd = f"synctl rollback {site.name} --backup {shlex.quote(str(backup))}"
        if not site.agent_deploy:
            cmd += " --yes"
        return f"could not restore previous flows ({exc}). Backup saved at {backup}; restore with: {cmd}"


def cmd_watch(site: Site, connect: Any, args: argparse.Namespace) -> int:
    if args.duration is not None and args.duration <= 0:
        raise SynctlError("--duration must be a positive number of seconds", EXIT_REFUSED)
    require_write_ok(site, args.yes, "watch")
    out_path = Path(args.out)
    if out_path.exists():
        raise SynctlError(f"{out_path} already exists; choose a new --out file", EXIT_REFUSED)

    api = connect()
    project = active_project(api)
    rev, live = read_flows(api)
    if active_project(api) != project:
        raise SynctlError("the active Node-RED project changed while reading flows; run watch again", EXIT_REFUSED)
    patched = apply_tab_env(live, {"DEBUG_RAW": True}, check_device_addrs=False)
    need_toggle = _canonical(patched) != _canonical(live)

    backup: Optional[Path] = None
    pushed = False
    expected_rev = ""
    toggle_uncertain = False
    ws: Optional[_CommsClient] = None
    stop_event = threading.Event()
    on_main = threading.current_thread() is threading.main_thread()
    prev_sigterm: Any = None
    prev_sigint: Any = None
    if on_main:
        prev_sigterm = signal.getsignal(signal.SIGTERM)
        prev_sigint = signal.getsignal(signal.SIGINT)
        signal.signal(signal.SIGTERM, lambda _sig, _frame: stop_event.set())

    target_node = str(args.node)
    filter_desc = "all debug nodes" if args.all else f"'{target_node}'"
    count = 0
    recording = False
    drift_error: Optional[str] = None
    stream_error: Optional[SynctlError] = None
    restore_error: Optional[str] = None

    try:
        if need_toggle:
            backup = write_backup(site, project, str(site.node_red.get("host")), live, kind="pre-watch")
            print(f"backed up {len(live)} live nodes to {backup}")
            if on_main:
                # Defer Ctrl-C until the initial toggle finishes so pushed/expected_rev stay accurate.
                signal.signal(signal.SIGINT, lambda _sig, _frame: stop_event.set())
            toggle_uncertain = True
            try:
                push_flows(api, patched, rev)
            except SynctlError as exc:
                if exc.code == EXIT_REFUSED:
                    toggle_uncertain = False
                raise
            after_rev, after = read_flows(api)
            if (
                active_project(api) != project
                or len(after) != len(patched)
                or _canonical(after) != _canonical(patched)
            ):
                toggle_uncertain = False
                cmd = f"synctl rollback {site.name} --backup {shlex.quote(str(backup))}"
                if not site.agent_deploy:
                    cmd += " --yes"
                raise SynctlError(
                    "live flows after DEBUG_RAW toggle do not match what was sent; refusing to overwrite them. "
                    f"Backup saved at {backup}; restore if needed with: {cmd}",
                    EXIT_UNVERIFIED,
                )
            toggle_uncertain = False
            pushed = True
            expected_rev = after_rev
            print("enabled DEBUG_RAW on live flows")
            if on_main and not stop_event.is_set():
                signal.signal(signal.SIGINT, prev_sigint)
        else:
            print("DEBUG_RAW is already true on all tabs; not toggling or restoring")

        if not stop_event.is_set():
            out_path.parent.mkdir(parents=True, exist_ok=True)
            ws = _CommsClient(api.base, api.token)
            ws.connect()
            ws.subscribe("debug")
            print(f"watching {filter_desc} -> {out_path} (Ctrl-C to stop)")

            deadline = (time.monotonic() + args.duration) if args.duration is not None else None
            if not stop_event.is_set():  # a signal during connect means nothing was recorded
                with out_path.open("x", encoding="utf-8") as fh:
                    recording = True
                    while not stop_event.is_set():
                        timeout = 0.5
                        if deadline is not None:
                            rem = deadline - time.monotonic()
                            if rem <= 0:
                                break
                            timeout = min(timeout, rem)
                        try:
                            msgs = ws.recv_messages(timeout=timeout)
                        except KeyboardInterrupt:
                            stop_event.set()
                            break
                        if msgs is None:
                            raise SynctlError("the controller closed the /comms debug stream unexpectedly")
                        for item in msgs:
                            if item.get("topic") != "debug":
                                continue
                            data = item.get("data")
                            if not isinstance(data, dict) or not _debug_matches(data, target_node, args.all):
                                continue
                            line = _format_debug_line(data)
                            fh.write(line)
                            fh.flush()
                            sys.stdout.write(line)
                            sys.stdout.flush()
                            count += 1
    except KeyboardInterrupt:
        stop_event.set()
    except OSError as exc:
        stream_error = SynctlError(f"cannot write {out_path}: {exc}")
    except SynctlError as exc:
        stream_error = exc
    finally:
        if on_main:
            # Keep a second Ctrl-C or SIGTERM from cutting off the flow restore.
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            signal.signal(signal.SIGTERM, signal.SIG_IGN)
        try:
            if ws is not None:
                ws.close()
            if toggle_uncertain and backup is not None:
                restored_uncertain = False
                try:
                    cur_rev, cur_live = read_flows(api)
                    if active_project(api) == project and _canonical(cur_live) == _canonical(patched):
                        restore_error = _restore_live_flows(api, site, project, cur_rev, live, backup)
                        restored_uncertain = restore_error is None
                except SynctlError:
                    pass
                if not restored_uncertain and restore_error is None and stream_error is not None:
                    cmd = f"synctl rollback {site.name} --backup {shlex.quote(str(backup))}"
                    if not site.agent_deploy:
                        cmd += " --yes"
                    restore_error = (
                        f"initial DEBUG_RAW toggle result could not be confirmed ({stream_error}). "
                        f"Backup saved at {backup}; if DEBUG_RAW remained on, restore with: {cmd}"
                    )
            elif pushed and backup is not None:
                restore_error = _restore_live_flows(api, site, project, expected_rev, live, backup)
            elif not need_toggle and recording:
                try:
                    now_rev, _ = read_flows(api)
                    if active_project(api) != project or now_rev != rev:
                        drift_error = ("the active project or the live flows changed during recording, "
                                       "so the log may mix other flows; record the bench pass again")
                except SynctlError as exc:
                    drift_error = f"could not confirm the live flows were unchanged after recording ({exc})"
        finally:
            if on_main:
                signal.signal(signal.SIGINT, prev_sigint)
                signal.signal(signal.SIGTERM, prev_sigterm)

    if restore_error:
        print(f"synctl: {restore_error}", file=sys.stderr)
        if stream_error and not toggle_uncertain:
            print(f"synctl: {stream_error}", file=sys.stderr)
        return EXIT_UNVERIFIED
    if stream_error:
        raise stream_error
    if drift_error:
        print(f"synctl: {drift_error}", file=sys.stderr)
        return EXIT_UNVERIFIED
    if not recording:
        print("cancelled before recording started; no log written")
        return 130
    print(f"recorded {count} message(s) to {out_path}")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Deploy and inspect Site flows on a real SYN-CTL (ADR 0016).")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("status", help="read-only: Node-RED version, projects, live tabs vs the Site flow")
    p.add_argument("site")
    p.add_argument("--flow")
    p = sub.add_parser("export", help="read-only: save the live flows as a flow file")
    p.add_argument("site")
    p.add_argument("-o", "--output")
    p = sub.add_parser("deploy", help="validate, back up, deploy, verify and commit the Site flow")
    p.add_argument("site")
    p.add_argument("--flow")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--new-project", nargs="?", const="", default=None, metavar="NAME", help="create and activate a project (default: SITE-date-time)")
    mode.add_argument("--force", action="store_true", help="replace controller tabs that are not in the Site flow")
    p.add_argument("--yes", action="store_true", help="confirm a write when env.json does not set agentDeploy")
    p = sub.add_parser("rollback", help="restore the backup or switch back and delete the new project")
    p.add_argument("site")
    p.add_argument("--backup")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("activate", help="switch to an existing project and verify")
    p.add_argument("site")
    p.add_argument("project")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("delete-project", help="delete one inactive project created by synctl")
    p.add_argument("site")
    p.add_argument("project", metavar="NAME")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("prune", help="remove inactive projects created by synctl")
    p.add_argument("site")
    p.add_argument("--dry-run", action="store_true", help="list projects without deleting them")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("watch", help="toggle DEBUG_RAW on, record /comms debug messages, and restore on exit")
    p.add_argument("site")
    p.add_argument("--out", required=True, metavar="FILE", help="output log file for timestamped debug messages")
    filt = p.add_mutually_exclusive_group()
    filt.add_argument("--node", default=DEFAULT_WATCH_NODE, metavar="NAME", help=f"debug node name or ID to record (default: {DEFAULT_WATCH_NODE})")
    filt.add_argument("--all", action="store_true", help="record messages from every debug node")
    p.add_argument("--duration", type=float, metavar="SECS", help="stop watching after SECS seconds")
    p.add_argument("--yes", action="store_true", help="confirm toggling DEBUG_RAW when env.json does not set agentDeploy")
    return parser


COMMANDS = {
    "status": cmd_status, "export": cmd_export, "deploy": cmd_deploy, "rollback": cmd_rollback,
    "activate": cmd_activate, "delete-project": cmd_delete_project, "prune": cmd_prune, "watch": cmd_watch,
}


def main(argv: Optional[Sequence[str]] = None) -> int:
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if callable(reconfigure):
        reconfigure(line_buffering=True)  # keep progress lines in order with errors on stderr
    args = build_parser().parse_args(argv)
    try:
        site = Site(args.site)

        opened: List[AdminApi] = []

        def connect() -> AdminApi:
            api = AdminApi(parse_connection(site.node_red))
            opened.append(api)
            api.login()
            return api

        try:
            return COMMANDS[args.command](site, connect, args)
        finally:
            for api in opened:
                api.logout()
    except SynctlError as exc:
        print(f"synctl: {exc}", file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    sys.exit(main())
