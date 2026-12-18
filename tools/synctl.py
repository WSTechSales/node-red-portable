#!/usr/bin/env python3
"""Deploy a Site flow to a real SYN-CTL through stock Node-RED's admin API (stdlib only). See ADR 0016.

Usage:
  synctl.py status   SITE                      read-only: Node-RED version, projects, live tabs vs the Site flow
  synctl.py export   SITE [-o OUT.json]        read-only: save the live flows as an importable flow file
  synctl.py deploy   SITE [--flow FILE] [--force] [--yes]
  synctl.py rollback SITE [--backup FILE] [--yes]
  synctl.py activate SITE PROJECT [--yes]      not available yet (needs the projects API; exits 3)

SITE is a site name under sites/ or a path to a site folder. Connection settings come from the
gitignored sites/<site>/env.json (`nodeRed.host`, `port` (1880), `tls` (true), `username`, `password`).
Writes (deploy, rollback, activate) need `--yes` unless env.json sets `"agentDeploy": true`.

Login is the Node-RED editor login: GET /auth/login, then exactly one POST /auth/token. A rejected
login stops the run; this tool never retries or tries other credentials.
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import ipaddress
import json
import ssl
import sys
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
EXIT_REFUSED = 3  # nothing was changed on the controller
EXIT_UNVERIFIED = 4  # the controller was changed but a post-deploy check failed
NO_PROJECTS_API = (
    "needs the Node-RED projects API and is not available until that API is probed on the real controller"
)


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
    base: str  # scheme://host:port, no path
    host: str
    username: str
    password: str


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
    port = 1880 if port in (None, "", "null") else int(port)
    base = f"{'https' if tls else 'http'}://{host}:{port}"
    return Connection(base, host, str(node_red.get("username") or ""), str(node_red.get("password") or ""))


# ---------------------------------------------------------------- admin API client


class AdminApi:
    """Node-RED admin API client: one login per run, a Bearer token on every later call."""

    def __init__(self, conn: Connection, timeout: float = 30.0) -> None:
        self.conn = conn
        self.base = conn.base
        self.timeout = timeout
        self.token = ""
        handlers: List[Any] = [urllib.request.ProxyHandler({})]
        if conn.base.startswith("https://"):
            # SYN-CTL ships a self-signed certificate.
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            handlers.append(urllib.request.HTTPSHandler(context=ctx))
        self.opener = urllib.request.build_opener(*handlers)

    def _send(
        self, method: str, path: str, body: Any = None, headers: Optional[Dict[str, str]] = None,
        form: Optional[Dict[str, str]] = None, timeout: Optional[float] = None,
    ) -> Tuple[int, Any]:
        data: Optional[bytes] = None
        req_headers = {"Accept": "application/json"}
        if form is not None:
            data = urllib.parse.urlencode(form).encode("utf-8")
            req_headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif body is not None:
            data = json.dumps(body).encode("utf-8")
            req_headers["Content-Type"] = "application/json"
        if self.token:
            req_headers["Authorization"] = f"Bearer {self.token}"
        req_headers.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=req_headers)
        try:
            with self.opener.open(req, timeout=timeout or self.timeout) as resp:
                status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
        except (urllib.error.URLError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise SynctlError(f"cannot reach {self.base}: {reason}") from exc
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else None
        except (UnicodeDecodeError, json.JSONDecodeError):
            payload = raw.decode("utf-8", "replace")
        return status, payload

    def login(self) -> None:
        status, info = self._send("GET", "/auth/login")
        if status != 200 or not isinstance(info, dict):
            raise SynctlError(f"GET /auth/login returned {status}: is {self.base} a Node-RED editor?")
        if not info:
            return  # adminAuth is off
        if info.get("type") != "credentials":
            raise SynctlError(f"the editor login type '{info.get('type')}' is not supported; only username/password")
        if not (self.conn.username and self.conn.password):
            raise SynctlError("the controller needs a login: set nodeRed.username and nodeRed.password in env.json")
        status, token = self._send(
            "POST", "/auth/token",
            form={
                "client_id": "node-red-admin", "grant_type": "password", "scope": "*",
                "username": self.conn.username, "password": self.conn.password,
            },
        )
        if status in (401, 403):
            raise SynctlError(
                f"the editor login was rejected ({status}). Check nodeRed.username and nodeRed.password in env.json. "
                "synctl made one attempt and will not retry or try other credentials."
            )
        if status != 200 or not isinstance(token, dict) or not token.get("access_token"):
            raise SynctlError(f"POST /auth/token returned {status}: {_error_text(token)}")
        self.token = str(token["access_token"])

    def call(
        self, method: str, path: str, body: Any = None, headers: Optional[Dict[str, str]] = None,
        timeout: Optional[float] = None,
    ) -> Tuple[int, Any]:
        if path.startswith("/auth/") or "/auth/" in path:
            raise SynctlError("refusing to send credentials anywhere except through login()")
        if "/api/v1" in path:
            raise SynctlError("this controller has no /api/v1; use the Node-RED admin API paths")
        status, payload = self._send(method, path, body, headers, timeout=timeout)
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


def validate_site_flow(site: Site, flow_path: Path, flows: List[Dict[str, Any]]) -> None:
    manifests = site.manifests()
    try:
        panels = validate_flow._load_panels(manifests) if manifests else None
        sources = validate_flow._load_panel_sources(manifests)
    except validate_flow.InputError as exc:
        raise SynctlError(str(exc)) from exc
    findings = validate_flow.validate_flow(flows, panels=panels, panel_sources=sources)
    errors = [f for f in findings if f.level == "ERROR"]
    if errors:
        report = validate_flow.format_human(errors)
        raise SynctlError(f"{flow_path} fails validation; nothing was sent.\n{report}", EXIT_REFUSED)
    print(f"validated {flow_path.name}: 0 errors, {len(findings)} warning(s)")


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
            "between). Nothing was changed; run again.",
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
    status, payload = api.call("POST", f"/projects/{project}/stage/flows.json")
    if status != 200:
        problems.append(
            f"stage flows.json returned {status} ({_error_text(payload)}): the flow is deployed but not "
            "committed, so a SYN-CTL restart can revert it"
        )
        return problems
    status, payload = api.call("POST", f"/projects/{project}/commit", {"message": message})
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
    same = _canonical(live) == _canonical(ours)
    print(f"site flow {flow_path.name}: {'matches the live flows' if same else 'differs from the live flows'}")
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


def cmd_deploy(site: Site, connect: Any, args: argparse.Namespace) -> int:
    flow_path = site.flow_path(args.flow)
    flows = load_flow_file(flow_path)
    validate_site_flow(site, flow_path, flows)
    require_write_ok(site, args.yes, "deploy")
    if args.new_project is not None:
        raise SynctlError(f"--new-project {NO_PROJECTS_API}; nothing was sent", EXIT_REFUSED)

    api = connect()
    rev, live = read_flows(api)
    project = active_project(api)
    backup = write_backup(site, project, str(site.node_red.get("host")), live)
    print(f"backed up {len(live)} live nodes to {backup}")

    ours = tabs(flows)
    extra = [label for tid, label in tabs(live).items() if tid not in ours]
    if extra and not args.force:
        raise SynctlError(
            f"the controller has tabs that are not in {flow_path.name}: {', '.join(extra)}. "
            "Deploy replaces all flows, so nothing was sent. Choose one:\n"
            "  --force               replace them (the backup above restores them)\n"
            f"  synctl export {site.name}  to pull those tabs down first",
            EXIT_REFUSED,
        )

    push_flows(api, flows, rev)
    print(f"deployed {flow_path.name} ({len(flows)} nodes)")
    message = f"deploy: {site.name}/{flow_path.name} [{dt.datetime.now().strftime('%Y-%m-%d %H:%M')}] via node-red-portable"
    problems = verify_and_commit(api, project, flows, message)
    record = {
        "project": project,
        "backup": str(backup),
        "flow": str(flow_path),
        "deployed": dt.datetime.now().isoformat(timespec="seconds"),
        "problems": problems,
    }
    (site.backups / "last-deploy.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return _finish(problems, site)


def _finish(problems: List[str], site: Site) -> int:
    if problems:
        print("DEPLOY NOT VERIFIED:")
        for p in problems:
            print(f"  - {p}")
        print(f"  restore the previous flows with: synctl rollback {site.name}")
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
        backup_path = Path(json.loads(last.read_text(encoding="utf-8"))["backup"])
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
    raise SynctlError(f"activate {NO_PROJECTS_API}; nothing was changed", EXIT_REFUSED)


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
    p.add_argument("--new-project", nargs="?", const="", default=None, metavar="NAME", help="not available yet (exits 3)")
    p.add_argument("--force", action="store_true", help="replace controller tabs that are not in the Site flow")
    p.add_argument("--yes", action="store_true", help="confirm a write when env.json does not set agentDeploy")
    p = sub.add_parser("rollback", help="redeploy the backup taken by the last deploy")
    p.add_argument("site")
    p.add_argument("--backup")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("activate", help="not available yet (exits 3)")
    p.add_argument("site")
    p.add_argument("project")
    p.add_argument("--yes", action="store_true")
    return parser


COMMANDS = {"status": cmd_status, "export": cmd_export, "deploy": cmd_deploy, "rollback": cmd_rollback, "activate": cmd_activate}


def main(argv: Optional[Sequence[str]] = None) -> int:
    reconfigure = getattr(sys.stdout, "reconfigure", None)
    if callable(reconfigure):
        reconfigure(line_buffering=True)  # keep progress lines in order with errors on stderr
    args = build_parser().parse_args(argv)
    try:
        site = Site(args.site)

        def connect() -> AdminApi:
            api = AdminApi(parse_connection(site.node_red))
            api.login()
            return api

        return COMMANDS[args.command](site, connect, args)
    except SynctlError as exc:
        print(f"synctl: {exc}", file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    sys.exit(main())
