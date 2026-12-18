#!/usr/bin/env python3
"""Deploy a Site flow to a real SYN-CTL through its REST API (stdlib only). See ADR 0016.

Usage:
  synctl.py status   SITE                      read-only: runtime, projects, live tabs vs the Site flow
  synctl.py export   SITE [-o OUT.json]        read-only: save the live flows as an importable flow file
  synctl.py deploy   SITE [--flow FILE] [--new-project [NAME] | --force] [--yes]
  synctl.py rollback SITE [--backup FILE] [--yes]
  synctl.py activate SITE PROJECT [--yes]

SITE is a site name under sites/ or a path to a site folder. Connection settings come from the
gitignored sites/<site>/env.json (`nodeRed.host`, `port`, `tls`, `apiKey`). Writes (deploy,
rollback, activate) need `--yes` unless env.json sets `"agentDeploy": true`.

The SYN-CTL API is authenticated with the API key only. This tool never calls `/auth/token`:
one call rate-limits every SYN-CTL REST API for about ten minutes.
"""

from __future__ import annotations

import argparse
import datetime as dt
import ipaddress
import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

REPO_ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import validate_flow  # noqa: E402

PLACEHOLDER_NET = ipaddress.ip_network("192.0.2.0/24")
PROJECT_NAME_RE = re.compile(r"^[A-Za-z0-9_-]+$")
RUNNING_STATES = {"running", "started"}
EXIT_REFUSED = 3  # nothing was changed on the controller
EXIT_UNVERIFIED = 4  # the controller was changed but a post-deploy check failed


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


def base_url(node_red: Dict[str, Any]) -> str:
    host = str(node_red.get("host") or "").strip()
    if not host:
        raise SynctlError("env.json nodeRed.host (the SYN-CTL address) is empty")
    try:
        if ipaddress.ip_address(host) in PLACEHOLDER_NET:
            raise SynctlError(f"env.json nodeRed.host is the placeholder {host}; set the real SYN-CTL address")
    except ValueError:
        pass
    tls = node_red.get("tls", True) not in (False, "false")
    scheme = "https" if tls else "http"
    port = node_red.get("port")
    if port in (None, "", "null"):
        port = 443 if tls else 80
    port = int(port)
    default = (tls and port == 443) or (not tls and port == 80)
    return f"{scheme}://{host}/api/v1" if default else f"{scheme}://{host}:{port}/api/v1"


# ---------------------------------------------------------------- REST client


class Client:
    def __init__(self, base: str, api_key: str, timeout: float = 30.0) -> None:
        if not api_key:
            raise SynctlError(
                "env.json nodeRed.apiKey is empty. Create an API key in the SYN-CTL web UI "
                "(permissions: flow-manager, project-manager, runtime) and paste it there."
            )
        self.base = base
        self.api_key = api_key
        self.timeout = timeout
        handlers: List[Any] = [urllib.request.ProxyHandler({})]
        if base.startswith("https://"):
            # SYN-CTL ships a self-signed certificate.
            ctx = ssl.create_default_context()
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
            handlers.append(urllib.request.HTTPSHandler(context=ctx))
        self.opener = urllib.request.build_opener(*handlers)

    def call(self, method: str, path: str, body: Any = None, timeout: Optional[float] = None) -> Tuple[int, Any]:
        if "auth/" in path:
            raise SynctlError("refusing to call an auth endpoint; the API key is the only login (ADR 0016)")
        data = None if body is None else json.dumps(body).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("Authorization", f"Bearer {self.api_key}")
        req.add_header("Accept", "application/json")
        if data is not None:
            req.add_header("Content-Type", "application/json")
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
        if status == 401:
            raise SynctlError(
                "the SYN-CTL rejected the API key (401). Check nodeRed.apiKey in env.json. "
                "Do not try a username/password login or /auth/token."
            )
        if status == 403:
            raise SynctlError(f"the API key lacks permission for {method} {path} (403): {_error_text(payload)}")
        return status, payload

    def get_data(self, path: str) -> Any:
        status, payload = self.call("GET", path)
        if status != 200:
            raise SynctlError(f"GET {path} returned {status}: {_error_text(payload)}")
        return payload.get("data") if isinstance(payload, dict) else payload


def _error_text(payload: Any) -> str:
    if isinstance(payload, dict):
        return str(payload.get("error") or payload.get("message") or payload)
    return str(payload)[:300]


# ---------------------------------------------------------------- reads


def runtime_state(client: Client) -> Dict[str, Any]:
    data = client.get_data("/runtime/status")
    return data if isinstance(data, dict) else {}


def projects(client: Client) -> Tuple[str, List[str]]:
    data = client.get_data("/project-manager/projects") or {}
    return str(data.get("active") or ""), [str(p) for p in data.get("projects") or []]


def live_flows(client: Client) -> List[Dict[str, Any]]:
    data = client.get_data("/flow-manager/flows")
    if not isinstance(data, list):
        raise SynctlError("GET /flow-manager/flows did not return a flows array")
    return data


def error_log_total(client: Client) -> Optional[int]:
    status, payload = client.call("GET", "/runtime/logs?level=ERROR&limit=1")
    if status != 200 or not isinstance(payload, dict) or not isinstance(payload.get("data"), dict):
        return None
    total = payload["data"].get("total")
    return total if isinstance(total, int) else None


def recent_errors(client: Client, count: int) -> List[str]:
    status, payload = client.call("GET", f"/runtime/logs?level=ERROR&limit={max(count, 1)}")
    if status != 200 or not isinstance(payload, dict):
        return []
    entries = (payload.get("data") or {}).get("entries") or []
    return [f"{e.get('timestamp', '')} {e.get('message', '')}" for e in entries if isinstance(e, dict)]


def tabs(flows: Sequence[Dict[str, Any]]) -> Dict[str, str]:
    return {str(n.get("id")): str(n.get("label") or n.get("id")) for n in flows if n.get("type") == "tab"}


# ---------------------------------------------------------------- helpers


def now_stamp() -> str:
    return dt.datetime.now().strftime("%Y%m%d-%H%M%S")


def write_backup(site: Site, project: str, host: str, flows: List[Dict[str, Any]], kind: str = "backup") -> Path:
    site.backups.mkdir(parents=True, exist_ok=True)
    path = site.backups / f"{now_stamp()}-{kind}-{project or 'unknown'}.json"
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


def wait_running(client: Client, seconds: float = 30.0) -> str:
    deadline = time.monotonic() + seconds
    state = ""
    while True:
        state = str(runtime_state(client).get("state") or "")
        if state in RUNNING_STATES or time.monotonic() >= deadline:
            return state
        time.sleep(1.0)


def push_flows(client: Client, flows: List[Dict[str, Any]]) -> None:
    status, payload = client.call("POST", "/flow-manager/flows/deploy", {"flows": flows}, timeout=120)
    if status not in (200, 201):
        raise SynctlError(f"deploy returned {status}: {_error_text(payload)}")


def verify_and_commit(
    client: Client, project: str, expected: int, errors_before: Optional[int], message: str
) -> List[str]:
    """Post-deploy checks; returns the list of problems (empty when every check passed)."""
    problems: List[str] = []
    state = wait_running(client)
    print(f"runtime: {state or 'unknown'}")
    if state not in RUNNING_STATES:
        problems.append(f"runtime state is '{state}', not running")
    count = len(live_flows(client))
    print(f"live nodes: {count} (expected {expected})")
    if count != expected:
        problems.append(f"live flow has {count} nodes, expected {expected}")
        return problems  # never commit a deploy that did not land as sent

    status, payload = client.call("POST", f"/project-manager/project/{project}/git/stage", {"path": "flows.json"})
    if status != 200:
        problems.append(
            f"git/stage returned {status} ({_error_text(payload)}): the flow is deployed but not committed, "
            "so a SYN-CTL restart can revert it"
        )
    else:
        status, payload = client.call("POST", f"/project-manager/project/{project}/git/commit", {"message": message})
        if status == 200:
            print(f"committed in project '{project}': {message}")
        elif status == 400:
            print(f"project '{project}' had nothing new to commit")
        else:
            problems.append(f"git/commit returned {status}: {_error_text(payload)}")

    if errors_before is not None:
        time.sleep(2.0)
        after = error_log_total(client)
        if after is not None and after > errors_before:
            new = after - errors_before
            problems.append(f"{new} new ERROR log entr{'y' if new == 1 else 'ies'} since the deploy")
            for line in recent_errors(client, min(new, 10)):
                print(f"  log: {line}")
    else:
        print("error log: not available on this SYN-CTL; check the debug sidebar")
    return problems


# ---------------------------------------------------------------- commands


def cmd_status(site: Site, connect: Any, args: argparse.Namespace) -> int:
    client = connect()
    state = runtime_state(client)
    active, names = projects(client)
    live = live_flows(client)
    print(f"SYN-CTL:  {client.base}")
    print(f"runtime:  {state.get('state', 'unknown')} (Node-RED {state.get('version', '?')}, {state.get('nodeCount', '?')} nodes)")
    print(f"project:  {active or '(none)'}   all: {', '.join(names) or '(none)'}")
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


def _canonical(flows: Sequence[Dict[str, Any]]) -> str:
    return json.dumps(sorted(flows, key=lambda n: str(n.get("id"))), sort_keys=True)


def cmd_export(site: Site, connect: Any, args: argparse.Namespace) -> int:
    client = connect()
    active, _ = projects(client)
    live = live_flows(client)
    out = Path(args.output) if args.output else site.backups / f"{now_stamp()}-export-{active or 'unknown'}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(live, indent=2) + "\n", encoding="utf-8")
    print(f"exported {len(live)} nodes from project '{active}' to {out}")
    return 0


def cmd_deploy(site: Site, connect: Any, args: argparse.Namespace) -> int:
    flow_path = site.flow_path(args.flow)
    flows = load_flow_file(flow_path)
    validate_site_flow(site, flow_path, flows)
    require_write_ok(site, args.yes, "deploy")
    if args.new_project is not None and args.force:
        raise SynctlError("use either --new-project or --force, not both", EXIT_REFUSED)

    client = connect()
    state = runtime_state(client).get("state")
    if state not in RUNNING_STATES:
        raise SynctlError(f"SYN-CTL runtime is '{state}'; not deploying", EXIT_REFUSED)
    active, names = projects(client)
    live = live_flows(client)
    host = str(site.node_red.get("host"))
    backup = write_backup(site, active, host, live)
    print(f"backed up project '{active}' ({len(live)} nodes) to {backup}")

    project = active
    if args.new_project is not None:
        project = args.new_project or f"{site.name}-{dt.datetime.now().strftime('%Y%m%d-%H%M')}"
        if not PROJECT_NAME_RE.match(project):
            raise SynctlError(f"project name '{project}' may use only letters, digits, '-' and '_'", EXIT_REFUSED)
        if project in names:
            raise SynctlError(f"project '{project}' already exists on the SYN-CTL; pick another name", EXIT_REFUSED)
        status, payload = client.call(
            "POST", "/project-manager/project", {"name": project, "description": f"node-red-portable site {site.name}"}
        )
        if status not in (200, 201):
            raise SynctlError(f"creating project '{project}' returned {status}: {_error_text(payload)}", EXIT_REFUSED)
        print(f"created project '{project}' (now active); '{active}' is kept unchanged")
    else:
        ours = tabs(flows)
        extra = [label for tid, label in tabs(live).items() if tid not in ours]
        if extra and not args.force:
            raise SynctlError(
                f"project '{active}' has tabs that are not in {flow_path.name}: {', '.join(extra)}. "
                "Deploy replaces the whole project, so nothing was sent. Choose one:\n"
                f"  --new-project [NAME]  deploy into a new project and keep '{active}' as it is\n"
                f"  --force               replace '{active}' (the backup above restores it)\n"
                f"  synctl export {site.name}  to pull those tabs down first",
                EXIT_REFUSED,
            )

    errors_before = error_log_total(client)
    push_flows(client, flows)
    print(f"deployed {flow_path.name} ({len(flows)} nodes) to project '{project}'")
    message = f"deploy: {site.name}/{flow_path.name} [{dt.datetime.now().strftime('%Y-%m-%d %H:%M')}] via node-red-portable"
    problems = verify_and_commit(client, project, len(flows), errors_before, message)
    record = {
        "project": project,
        "previous_project": active,
        "backup": str(backup),
        "flow": str(flow_path),
        "deployed": dt.datetime.now().isoformat(timespec="seconds"),
        "problems": problems,
    }
    (site.backups / "last-deploy.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return _finish(problems, site, project != active, active)


def _finish(problems: List[str], site: Site, new_project: bool, previous: str) -> int:
    if problems:
        print("DEPLOY NOT VERIFIED:")
        for p in problems:
            print(f"  - {p}")
        if new_project:
            print(f"  previous project '{previous}' is untouched: synctl activate {site.name} {previous}")
        else:
            print(f"  restore the previous flows with: synctl rollback {site.name}")
        return EXIT_UNVERIFIED
    print("DEPLOY OK")
    return 0


def cmd_rollback(site: Site, connect: Any, args: argparse.Namespace) -> int:
    require_write_ok(site, args.yes, "rollback")
    client = connect()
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
    active, _ = projects(client)
    if project != active:
        raise SynctlError(
            f"the backup is of project '{project}' but '{active}' is active. That project was never "
            f"overwritten; switch back with: synctl activate {site.name} {project}",
            EXIT_REFUSED,
        )
    live = live_flows(client)
    safety = write_backup(site, active, str(site.node_red.get("host")), live, kind="pre-rollback")
    print(f"saved the current flows to {safety}")
    errors_before = error_log_total(client)
    push_flows(client, flows)
    print(f"restored {backup_path.name} ({len(flows)} nodes) to project '{project}'")
    message = f"rollback: {site.name} to {backup_path.name} via node-red-portable"
    return _finish(verify_and_commit(client, project, len(flows), errors_before, message), site, False, project)


def cmd_activate(site: Site, connect: Any, args: argparse.Namespace) -> int:
    require_write_ok(site, args.yes, "activate")
    client = connect()
    _, names = projects(client)
    if args.project not in names:
        raise SynctlError(f"no project '{args.project}' on the SYN-CTL (have: {', '.join(names)})", EXIT_REFUSED)
    status, payload = client.call("PUT", "/project-manager/active", {"projectName": args.project})
    if status != 200:
        raise SynctlError(f"switching to '{args.project}' returned {status}: {_error_text(payload)}")
    state = wait_running(client)
    print(f"active project: {args.project} (runtime {state or 'unknown'})")
    return 0 if state in RUNNING_STATES else EXIT_UNVERIFIED


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Deploy and inspect Site flows on a real SYN-CTL (ADR 0016).")
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("status", help="read-only: runtime, projects, live tabs vs the Site flow")
    p.add_argument("site")
    p.add_argument("--flow")
    p = sub.add_parser("export", help="read-only: save the live flows as a flow file")
    p.add_argument("site")
    p.add_argument("-o", "--output")
    p = sub.add_parser("deploy", help="validate, back up, deploy, verify and commit the Site flow")
    p.add_argument("site")
    p.add_argument("--flow")
    p.add_argument("--new-project", nargs="?", const="", default=None, metavar="NAME")
    p.add_argument("--force", action="store_true", help="replace a project that has tabs not in the Site flow")
    p.add_argument("--yes", action="store_true", help="confirm a write when env.json does not set agentDeploy")
    p = sub.add_parser("rollback", help="redeploy the backup taken by the last deploy")
    p.add_argument("site")
    p.add_argument("--backup")
    p.add_argument("--yes", action="store_true")
    p = sub.add_parser("activate", help="switch the SYN-CTL's active project")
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

        def connect() -> Client:
            return Client(base_url(site.node_red), str(site.node_red.get("apiKey") or ""))

        return COMMANDS[args.command](site, connect, args)
    except SynctlError as exc:
        print(f"synctl: {exc}", file=sys.stderr)
        return exc.code


if __name__ == "__main__":
    sys.exit(main())
