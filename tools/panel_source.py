#!/usr/bin/env python3
"""Panel source tool (stdlib only): the committed panel source is the source of truth.

A panel source is `sites/<site>/panels/<panel>.panel.json`: the decrypted .wtp JSON with
device.ip, device.username and device.password blanked. The panel manifest
`sites/<site>/panels/<panel>.json` is generated from it.

Usage:
  panel_source.py manifest PANEL.panel.json [-o MANIFEST.json]
  panel_source.py check [SITES_DIR]          fail on a stale manifest or a non-blank credential
  panel_source.py build SITE                 inject env.json, validate, encrypt to .wtp (.preview.wtp
                                             while env.json holds the 192.0.2.x placeholder), write manifest
  panel_source.py import FILE.wtp SITE       decrypt, blank credentials, write panel source and manifest
  panel_source.py push SITE [--panel NAME] [--yes]
                                             push the built .wtp to the real touch panel through Synergy Designer

`build`, `import` and `push` need `runtime/nr vendor` to have run (plugin scripts and touch-ctl-cli).
`push` also needs Synergy Designer running, and `"agentDeploy": true` in env.json (a Bench controller)
or --yes. It hands Designer a file path and leaves Designer's open project alone, so the .wtp is first
copied to a folder Designer can read (see designer_drop_dir). Set TOUCH_CTL_CLI to use another
touch-ctl-cli (tests use a fake).
"""

from __future__ import annotations

import argparse
import copy
import ipaddress
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

REPO_ROOT = Path(__file__).resolve().parent.parent
SOURCE_SUFFIX = ".panel.json"
CREDENTIAL_FIELDS = ("ip", "username", "password")
# RFC 5737 documentation range: a placeholder SYN-CTL address that can never reach a real device.
PLACEHOLDER_NET = ipaddress.ip_network("192.0.2.0/24")
BUTTON_TYPES = {"setAndGet": "Button", "volume": "Slider"}


def manifest_from_panel(panel: Dict[str, Any]) -> Dict[str, Any]:
    """Derive {"tpId", "buttons": {path: {"type", "statuses"}}} from decrypted panel JSON."""
    device = panel.get("device")
    tp_id = str(device.get("tpID") or "") if isinstance(device, dict) else ""
    if not tp_id:
        raise ValueError("device.tpID is empty; set the panel's short numeric id")

    buttons: Dict[str, Dict[str, Any]] = {}
    for page in panel.get("pages") or []:
        layout = page.get("layout") or {}
        for element in layout.get("elements") or []:
            button = element.get("button")
            path = button.get("path") if button else None
            if not path:
                continue
            kind = BUTTON_TYPES.get(button.get("type"))
            if kind is None:
                raise ValueError(f"button {path!r} has unsupported type {button.get('type')!r}")
            # TP-DESIGNER sometimes exports "statuses": "" instead of [] (type-normalization.md).
            statuses = [s["id"] for s in button.get("statuses") or []]
            entry = {"type": kind, "statuses": statuses}
            if buttons.setdefault(path, entry) != entry:
                raise ValueError(f"button {path!r} appears twice with different type or statuses")
    return {"tpId": tp_id, "buttons": buttons}


def render_manifest(manifest: Dict[str, Any]) -> str:
    """Manifest text in the repo's style: one button per line."""
    rows = [
        f'    {json.dumps(path)}: {{ "type": {json.dumps(b["type"])}, "statuses": {json.dumps(b["statuses"])} }}'
        for path, b in manifest["buttons"].items()
    ]
    body = "{\n" + ",\n".join(rows) + "\n  }" if rows else "{}"
    return f'{{\n  "tpId": {json.dumps(manifest["tpId"])},\n  "buttons": {body}\n}}\n'


def stray_passwords(node: Any, path: str = "") -> List[str]:
    """JSON paths of non-empty passwords outside device (build can only restore device's)."""
    if isinstance(node, list):
        return [hit for i, v in enumerate(node) for hit in stray_passwords(v, f"{path}[{i}]")]
    if not isinstance(node, dict):
        return []
    hits = []
    for key, value in node.items():
        here = f"{path}.{key}" if path else key
        if here == "device":
            continue
        if key == "password" and value:
            hits.append(here)
        hits.extend(stray_passwords(value, here))
    return hits


def blank_credentials(panel: Dict[str, Any]) -> Dict[str, Any]:
    device = panel.get("device")
    if not isinstance(device, dict):
        raise ValueError("panel JSON has no device object")
    out = copy.deepcopy(panel)
    for field in CREDENTIAL_FIELDS:
        out["device"][field] = ""
    return out


def inject_env(panel: Dict[str, Any], env: Dict[str, Any]) -> Dict[str, Any]:
    """Fill device.ip/username/password from the plugin's env.json convention."""
    host = (env.get("nodeRed") or {}).get("host") or ""
    if not host:
        raise ValueError("env.json nodeRed.host (the SYN-CTL address) is empty")
    login = (env.get("devices") or {}).get("touch-panel") or {}
    out = blank_credentials(panel)
    out["device"]["ip"] = host
    out["device"]["username"] = login.get("username") or ""
    out["device"]["password"] = login.get("password") or ""
    return out


def is_placeholder_host(host: str) -> bool:
    try:
        return ipaddress.ip_address(host) in PLACEHOLDER_NET
    except ValueError:
        return False


def wtp_target(source: Path, host: str) -> Path:
    """<panel>.wtp for a real SYN-CTL address, <panel>.preview.wtp for the placeholder."""
    stem = source.name[: -len(SOURCE_SUFFIX)]
    return source.with_name(stem + (".preview.wtp" if is_placeholder_host(host) else ".wtp"))


def dump_json(data: Any) -> str:
    return json.dumps(data, indent=2, ensure_ascii=False) + "\n"


def check_panels_dir(panels_dir: Path) -> List[str]:
    errors: List[str] = []
    for src in sorted(panels_dir.glob("*" + SOURCE_SUFFIX)):
        try:
            panel = json.loads(src.read_text(encoding="utf-8"))
            device = panel.get("device") or {}
            for field in CREDENTIAL_FIELDS:
                if device.get(field):
                    errors.append(f"{src}: device.{field} must be blank in a panel source")
            for where in stray_passwords(panel):
                errors.append(f"{src}: {where} holds a password; panel sources cannot carry one")
            expected = manifest_from_panel(panel)
        except (OSError, ValueError, AttributeError, KeyError, TypeError) as exc:
            errors.append(f"{src}: {exc}")
            continue
        target = src.with_name(src.name[: -len(SOURCE_SUFFIX)] + ".json")
        try:
            actual = json.loads(target.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            actual = None
        if actual != expected:
            errors.append(f"{target}: manifest differs from {src.name}; run: runtime/nr panel build <site>")
    return errors


def _site_dir(arg: str) -> Path:
    named = REPO_ROOT / "sites" / arg
    site = named if named.is_dir() else Path(arg)
    if not site.is_dir():
        raise SystemExit(f"Error: site not found: sites/{arg}")
    return site


def _vendor_tools() -> "tuple[Path, Path]":
    plugin = Path(os.environ.get("WYRESTORM_PLUGIN_ROOT") or REPO_ROOT / "vendor/unpacked/wyrestorm-syn-ctl")
    names = ("touch-ctl-cli.exe", "touch-ctl-cli") if os.name == "nt" else ("touch-ctl-cli",)
    found = [REPO_ROOT / "vendor/unpacked/touch-ctl-cli" / n for n in names]
    found = [p for p in found if p.is_file()]
    if not found or not (plugin / "scripts/validate-wtp.py").is_file():
        raise SystemExit("Error: vendor tools are not unpacked. Run: runtime/nr vendor")
    return plugin, found[0]


def _run(cmd: List[Any]) -> None:
    result = subprocess.run([str(c) for c in cmd])
    if result.returncode != 0:
        raise SystemExit(f"Error: {Path(str(cmd[0])).name} failed (exit {result.returncode})")


def _write_manifest(source: Path, panel: Dict[str, Any]) -> Path:
    target = source.with_name(source.name[: -len(SOURCE_SUFFIX)] + ".json")
    target.write_text(render_manifest(manifest_from_panel(panel)), encoding="utf-8")
    return target


def build(site: Path) -> None:
    plugin, cli = _vendor_tools()
    env_path = site / "env.json"
    if not env_path.is_file():
        raise SystemExit(f"Error: {env_path} not found. Copy sites/_template/env.example.json there and fill it in.")
    env = json.loads(env_path.read_text(encoding="utf-8"))
    sources = sorted((site / "panels").glob("*" + SOURCE_SUFFIX))
    if not sources:
        raise SystemExit(f"Error: no *{SOURCE_SUFFIX} files in {site / 'panels'}")
    for source in sources:
        panel = json.loads(source.read_text(encoding="utf-8"))
        host = (env.get("nodeRed") or {}).get("host") or ""
        wtp = wtp_target(source, host)
        with tempfile.TemporaryDirectory(prefix="panel-build.") as tmp:
            filled = Path(tmp) / (source.name[: -len(SOURCE_SUFFIX)] + ".json")
            filled.write_text(dump_json(inject_env(panel, env)), encoding="utf-8")
            _run([sys.executable, "-I", plugin / "scripts/validate-wtp.py", filled, "--env", env_path])
            _run([cli, "encrypt", filled, "-o", wtp])
        _run([cli, "verify", wtp])
        print(f"Built {wtp}")
        stale_preview = source.with_name(source.name[: -len(SOURCE_SUFFIX)] + ".preview.wtp")
        if stale_preview != wtp and stale_preview.exists():
            stale_preview.unlink()
            print(f"Removed {stale_preview} (superseded by {wtp.name})")
        if is_placeholder_host(host):
            print(
                f"WARNING: {env_path} nodeRed.host is the placeholder {host}. {wtp.name} is for Synergy Designer "
                "preview only and must not be pushed to a panel. Set the real SYN-CTL address and run panel build again.",
                file=sys.stderr,
            )
        print(f"Wrote {_write_manifest(source, panel)}")


def import_wtp(wtp: Path, site: Path) -> None:
    _, cli = _vendor_tools()
    if not wtp.is_file():
        raise SystemExit(f"Error: file not found: {wtp}")
    with tempfile.TemporaryDirectory(prefix="panel-import.") as tmp:
        decrypted = Path(tmp) / "panel.json"
        _run([cli, "decrypt", wtp, "-o", decrypted])
        panel = blank_credentials(json.loads(decrypted.read_text(encoding="utf-8")))
    stray = stray_passwords(panel)
    if stray:
        raise SystemExit(f"Error: {wtp} has passwords outside device ({', '.join(stray)}); remove them in Synergy Designer and export again.")
    panels_dir = site / "panels"
    panels_dir.mkdir(exist_ok=True)
    source = panels_dir / (wtp.stem + SOURCE_SUFFIX)
    source.write_text(dump_json(panel), encoding="utf-8")
    print(f"Wrote {source}")
    print(f"Wrote {_write_manifest(source, panel)}")


EXIT_REFUSED = 3  # nothing was sent to Designer or the panel


class PushError(Exception):
    """A push failure to report; code 3 means nothing was sent, 1 means a CLI step failed."""

    def __init__(self, message: str, code: int = EXIT_REFUSED) -> None:
        super().__init__(message)
        self.code = code


def touch_ctl_cli_command() -> List[str]:
    """The touch-ctl-cli argv prefix: $TOUCH_CTL_CLI when set (a .py file runs under this Python), else the vendored binary."""
    override = os.environ.get("TOUCH_CTL_CLI")
    if override:
        return [sys.executable, override] if override.endswith(".py") else [override]
    name = "touch-ctl-cli.exe" if os.name == "nt" else "touch-ctl-cli"
    cli = REPO_ROOT / "vendor/unpacked/touch-ctl-cli" / name
    if not cli.is_file():
        raise PushError("vendor tools are not unpacked. Run: runtime/nr vendor", 1)
    return [str(cli)]


def _cli(args: List[str], timeout: int) -> "subprocess.CompletedProcess[str]":
    try:
        return subprocess.run(
            touch_ctl_cli_command() + args, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout
        )
    except subprocess.TimeoutExpired:
        raise PushError(f"touch-ctl-cli {args[0]} timed out after {timeout}s", 1)


def _cli_output(result: "subprocess.CompletedProcess[str]") -> str:
    return " ".join(((result.stdout or "") + " " + (result.stderr or "")).split())[:500]


DROP_ENV = "TOUCH_DESIGNER_DIR"
# Flatpak binds the app's own ~/.var/app/<id> at the same path inside the sandbox, and Wine maps Z:\ to /,
# so Synergy Designer in a Bottles bottle can open files there but not elsewhere in the home folder.
BOTTLES_FLATPAK = Path.home() / ".var/app/com.usebottles.bottles"


def designer_drop_dir() -> Optional[Path]:
    """Folder to copy the .wtp into so Synergy Designer can open it by path; None means use it where it is.

    touch-ctl-cli checks the path on this machine and Designer then opens the same path, so the file must
    exist at one path both can see: $TOUCH_DESIGNER_DIR, else the Bottles flatpak's app folder when present.
    """
    override = os.environ.get(DROP_ENV)
    if override:
        return Path(override).expanduser()
    if sys.platform.startswith("linux") and BOTTLES_FLATPAK.is_dir():
        return BOTTLES_FLATPAK / "data/node-red-portable"
    return None


def _pick_wtp(panels_dir: Path, name: Optional[str]) -> "tuple[Path, Path]":
    """(built .wtp, its .panel.json source) for the one panel to push."""
    if name:
        stem = name[: -len(".wtp")] if name.endswith(".wtp") else name
        if stem.endswith(".preview"):
            raise PushError(f"{stem}.wtp is a Designer preview (placeholder SYN-CTL address) and must not be pushed to a panel")
        wtps = [panels_dir / (stem + ".wtp")]
        wtps = [w for w in wtps if w.is_file()]
    else:
        every = sorted(panels_dir.glob("*.wtp"))
        previews = [w for w in every if w.name.endswith(".preview.wtp")]
        wtps = [w for w in every if w not in previews]
        if not wtps and previews:
            raise PushError(
                f"only a preview .wtp exists ({previews[0].name}); it carries the placeholder SYN-CTL address and must not "
                "be pushed. Set the real address in env.json and run: runtime/nr panel build <site>"
            )
    if not wtps:
        raise PushError(f"no built .wtp in {panels_dir}. Run: runtime/nr panel build <site>")
    if len(wtps) > 1:
        raise PushError(f"more than one .wtp in {panels_dir} ({', '.join(w.name for w in wtps)}); pass --panel NAME")
    wtp = wtps[0]
    source = wtp.with_name(wtp.name[: -len(".wtp")] + SOURCE_SUFFIX)
    if source.is_file() and wtp.stat().st_mtime < source.stat().st_mtime:
        raise PushError(f"{wtp.name} is older than {source.name} (stale build). Run: runtime/nr panel build <site>")
    return wtp, source


def push(site: Path, panel: Optional[str], yes: bool) -> None:
    env_path = site / "env.json"
    if not env_path.is_file():
        raise PushError(f"{env_path} not found. Copy sites/_template/env.example.json there and fill it in.", 1)
    env = json.loads(env_path.read_text(encoding="utf-8"))
    wtp, _ = _pick_wtp(site / "panels", panel)
    host = str(((env.get("devices") or {}).get("touch-panel") or {}).get("host") or "").strip()
    if not host:
        raise PushError("env.json devices.touch-panel.host (the touch panel's address) is empty")
    if is_placeholder_host(host):
        raise PushError(f"env.json devices.touch-panel.host is the placeholder {host}; set the panel's real address")
    if not (env.get("agentDeploy") is True or yes):
        raise PushError(
            f"push changes the touch panel at {host}. This site's env.json does not set "
            '"agentDeploy": true, so pass --yes to confirm (agents: only after the user asked for it).'
        )

    health = _cli(["device", "health"], 30)
    if health.returncode != 0:
        raise PushError("Synergy Designer is not reachable; start Synergy Designer and run again. Nothing was sent.")

    drop = designer_drop_dir()
    if drop is None:
        staged = wtp.resolve()
    else:
        drop.mkdir(parents=True, exist_ok=True)
        staged = drop / wtp.name
        shutil.copyfile(wtp, staged)
    pushed = _cli(["push", str(staged), "--target-host", host, "--timeout", "30"], 90)
    if pushed.returncode != 0:
        raise PushError(
            f"pushing {wtp.name} to {host} failed (exit {pushed.returncode}): {_cli_output(pushed)}. If Synergy Designer "
            f"could not open {staged}, set {DROP_ENV} to a folder it can read at the same path.",
            1,
        )
    print(f"Pushed {wtp.name} to the touch panel at {host}")


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("manifest")
    p.add_argument("source", type=Path)
    p.add_argument("-o", "--output", type=Path)
    p = sub.add_parser("check")
    p.add_argument("sites_dir", nargs="?", type=Path, default=REPO_ROOT / "sites")
    sub.add_parser("build").add_argument("site")
    p = sub.add_parser("import")
    p.add_argument("wtp", type=Path)
    p.add_argument("site")
    p = sub.add_parser("push")
    p.add_argument("site")
    p.add_argument("--panel", help="panel name (the .wtp file stem) when the site has more than one")
    p.add_argument("--yes", action="store_true", help="confirm when env.json does not set agentDeploy")
    args = parser.parse_args(argv)
    try:
        return run(args)
    except PushError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return exc.code
    except (OSError, ValueError) as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return 1


def run(args: argparse.Namespace) -> int:
    if args.command == "manifest":
        text = render_manifest(manifest_from_panel(json.loads(args.source.read_text(encoding="utf-8"))))
        if args.output:
            args.output.write_text(text, encoding="utf-8")
        else:
            sys.stdout.write(text)
    elif args.command == "check":
        errors: List[str] = []
        for panels_dir in sorted(args.sites_dir.glob("*/panels")):
            errors.extend(check_panels_dir(panels_dir))
        for line in errors:
            print(line)
        return 1 if errors else 0
    elif args.command == "build":
        build(_site_dir(args.site))
    elif args.command == "push":
        push(_site_dir(args.site), args.panel, args.yes)
    else:
        import_wtp(args.wtp, _site_dir(args.site))
    return 0


if __name__ == "__main__":
    sys.exit(main())
