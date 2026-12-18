# Platform testing guide

Back to [README](../README.md). See also [Setup and requirements](../docs/setup.md) and [Runtime CLI reference](../runtime/README.md).

Use this guide to verify `node-red-portable` on Linux, macOS, and Windows. The verification script launches an isolated container, runs automated simulator and stand-in checks, cleans up after itself, and packs an evidence archive under `tests/evidence/`.

## Test matrix

| Platform | Engine | Status |
| --- | --- | --- |
| Linux (x86_64) | Podman | Verified locally |
| Linux (arm64) | Docker | Verified in CI (`container-arm64` job) |
| macOS 15 (Apple Bash 3.2) | Offline checks (`check.sh`, `portability-lint.sh`) | Verified in CI (`macos` job) |
| macOS (Apple Silicon) | Podman | Pending first real-Mac `runtime/nr setup` run |
| macOS | Docker Desktop | Needs testing |
| Windows 11 | Podman Desktop | Needs testing |
| Windows 11 | Docker Desktop | Needs testing |

## Prerequisites

- **macOS:** Follow [Setup and requirements](../docs/setup.md#macos-apple-silicon) (`runtime/nr setup` installs Podman and runs `tests/verify.sh` on first setup), or install Docker Desktop and wait until its engine is running.
- **Linux:** Install Podman or Docker (accessible without `sudo`), `bash`, `curl`, and `python3`.
- **Windows 11:** Install Podman Desktop (with `podman machine init` and `podman machine start`) or Docker Desktop. PowerShell 5.1+ is built into Windows 11.

## Automated verification

From a Git clone (`gh repo clone WSTechSales/node-red-portable`) or an unpacked release archive:

### macOS and Linux

```bash
runtime/nr status
tests/verify.sh
```

To force a specific engine when both Podman and Docker are installed:

```bash
CONTAINER_ENGINE=docker runtime/nr status
CONTAINER_ENGINE=docker tests/verify.sh
```

### Windows 11 (PowerShell)

```powershell
.\runtime\nr.cmd status
.\tests\verify.cmd
```

To force Docker when both engines are installed:

```powershell
$env:CONTAINER_ENGINE = "docker"
.\runtime\nr.cmd status
.\tests\verify.cmd
```

When verification succeeds, it prints:

```text
VERIFY PASS
Send this file back: tests/evidence/<stamp>-<os>-<engine>.zip
```

## Short manual check

Confirm the editor, **Stand-in**, and `nhd-ctl` simulator in your browser:

1. Start Node-RED and open the editor (`runtime/nr start && runtime/nr open`, or `.\runtime\nr.cmd start` and `.\runtime\nr.cmd open` on Windows).
2. Load the template panel (`runtime/nr panels sites/_template`) and open `http://127.0.0.1:1880/panel-standin/` to confirm the template buttons render.
3. Start the `nhd-ctl` simulator and deploy the verification flow:

```bash
runtime/nr sim start nhd-ctl
runtime/nr deploy tests/fixtures/verify-flow.json
```

4. In the editor at `http://127.0.0.1:1880/`, click the inject button on `Route SOURCE1 -> DISPLAY1`, then run `runtime/nr sim show nhd-ctl`. Confirm `"DISPLAY1"` under `"video"` changes from `"NULL"` to `"SOURCE1"`.
5. Clean up with `runtime/nr sim stop all && runtime/nr stop`.

## What to watch for

- **Simulator port 23 on Docker Desktop:** `runtime/nr` passes `--sysctl net.ipv4.ip_unprivileged_port_start=0` so simulators can bind port `23`. If Docker Desktop rejects `--sysctl` or fails with `EACCES`, include the exact error.
- **Windows ExecutionPolicy:** Always run `.\runtime\nr.cmd` and `.\tests\verify.cmd` rather than calling `.ps1` files directly.
- **Port conflict:** `nr` defaults to `1880` and `verify` defaults to `18890`. Override with `NR_PORT=28890` if another service uses that port.
- **Paths with spaces:** Prefer a folder path without spaces (for example `~/node-red-portable` or `C:\node-red-portable`).
- **First build on Apple Silicon:** The initial `node-red-portable:4.0.9` image build takes a few minutes; later runs reuse the cached image.

## Reporting results

On macOS and Linux, `runtime/nr setup` automatically files a first-setup report to `WSTechSales/node-red-portable-reports` (or run `runtime/nr report "<summary>"`). When testing manually or on Windows, send back the zip under `tests/evidence/` along with:

```text
Platform / OS version:
CPU architecture (x86_64 / arm64):
Container engine + version:
Verify result (PASS / FAIL):
Manual editor + stand-in + sim show result (PASS / FAIL):
Notes or errors:
```
