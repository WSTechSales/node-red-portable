#!/usr/bin/env bash
# Exercise the real site command with an isolated template and a stub status command.
set -euo pipefail
cd "$(dirname -- "${BASH_SOURCE[0]}")/.."

python3 - <<'PY'
import json
import os
from pathlib import Path
import pty
import select
import shutil
import subprocess
import tempfile


with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    for folder in ("runtime", "tools", "sites"):
        (root / folder).mkdir()
    nr = shutil.copy2("runtime/nr", root / "runtime")
    template = root / "sites/_template"
    shutil.copytree("sites/_template", template)
    (root / "tools/synctl.py").write_text("""
import sys
from pathlib import Path

action, site = sys.argv[1:]
assert action == "status" and Path(site, "env.json").exists()
print("stub status", site)
sys.exit(1 if site == "offline" else 0)
""")

    result = subprocess.run([nr, "site", "new", "terminal"], input="", capture_output=True, text=True)
    assert result.returncode != 0 and not (root / "sites/terminal").exists()
    assert "runtime/nr site new terminal in their own Terminal window" in result.stderr
    assert "password and the Bench controller answer" in result.stderr
    assert "never pass --bench, --password-stdin or credentials" in result.stderr
    print("PASS no TTY prompts the user to run the command in Terminal")

    password = 'secret " $ \\ test!'

    def run(name, *opts):
        result = subprocess.run(
            [nr, "site", "new", name, "--host", "127.0.0.1", "--username", "operator",
             "--password-stdin", "--panel-host", "panel.local", *opts],
            capture_output=True, text=True, input=password + "\n",
        )
        assert "secret" not in result.stdout + result.stderr
        return result

    result = run("alpha", "--bench", "yes", "--tls", "no", "--tp-id", "007")
    assert result.returncode == 0 and "stub status alpha" in result.stdout, result
    site = root / "sites/alpha"
    config = site / "env.json"
    expected = json.loads((template / "env.example.json").read_text())
    expected.update(name="alpha", agentDeploy=True)
    expected["nodeRed"].update(host="127.0.0.1", username="operator", password=password, tls=False)
    expected["devices"]["touch-panel"].update(host="panel.local", tpId="007")
    assert json.loads(config.read_text()) == expected and config.stat().st_mode & 0o777 == 0o600
    assert not (site / "README.md").exists() and not list((site / "panels").iterdir())
    assert (site / "flows").is_dir() and (site / "notes.md").exists()
    print("PASS flags, exact env, password absent from output, 0600, template cleanup")

    assert run("alpha").returncode and json.loads(config.read_text()) == expected
    assert run("../outside").returncode and not (root / "outside").exists()
    print("PASS existing site untouched, traversal refused")

    result = run("offline")
    assert result.returncode == 0 and "stub status offline" in result.stdout and "Warning" in result.stderr
    env = json.loads((root / "sites/offline/env.json").read_text())
    assert env["agentDeploy"] is False and env["nodeRed"]["tls"] is True
    assert env["devices"]["touch-panel"]["tpId"] == "1"
    print("PASS failed status warns, exits 0, defaults preserved")

    # A controlling terminal lets getpass disable echo just as it does for the user.
    pid, fd = pty.fork()
    if not pid:
        os.execl(nr, nr, "site", "new", "interactive")
    output = b""
    for prompt, value in [
        ("address: ", "controller"), ("username: ", "user"), ("password: ", password),
        ("[Y/n] ", ""), ("panel address: ", "panel"), ("[1]: ", ""), ("[y/N] ", ""),
        ("stub status interactive", None),
    ]:
        while prompt.encode() not in output:
            assert select.select([fd], [], [], 5)[0], prompt
            chunk = os.read(fd, 4096)
            assert chunk, prompt
            output += chunk
        if value is not None:
            os.write(fd, (value + "\n").encode())
    assert os.waitpid(pid, 0)[1] == 0 and b"secret" not in output
    os.close(fd)
    env = json.loads((root / "sites/interactive/env.json").read_text())
    assert env["nodeRed"]["password"] == password and env["agentDeploy"] is False
    print("PASS interactive prompts, hidden password, default Bench no")
PY
