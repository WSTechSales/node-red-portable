# Platform Testing Guide

This guide walks you through testing `node-red-portable` on Windows, macOS, and Linux. You do not need to be a developer to run these steps. The verification script launches an isolated container, runs automated checks, cleans up after itself, and packs an evidence zip file for you to send back.

## Test Matrix

| Platform | Engine | Status |
| --- | --- | --- |
| Linux | Podman | Done |
| Linux | Docker | Needs testing |
| macOS (Apple Silicon) | Podman | Needs testing |
| macOS | Docker Desktop | Needs testing |
| Windows 11 | Podman Desktop | Needs testing |
| Windows 11 | Docker Desktop | Needs testing |

## Prerequisites by Platform

### Windows 11 (Podman Desktop or Docker Desktop)
- Install **Podman Desktop** (via the official Podman Desktop installer) or **Docker Desktop** (via the official Docker Desktop installer, <https://docs.docker.com/get-docker/>).
- Open Podman Desktop or Docker Desktop and make sure the container engine is running before you start. If using Podman on Windows, make sure the Podman machine is initialized and started (`podman machine init` once, then `podman machine start`).
- PowerShell 5.1 (built into Windows 11) or PowerShell 7 (`pwsh`).

### macOS (Apple Silicon + Podman, or macOS + Docker Desktop)
- Install **Podman** (<https://podman.io/docs/installation>) or **Docker Desktop** (<https://docs.docker.com/get-docker/>).
- If using Podman on macOS, initialize and start the Podman machine before testing (`podman machine init` once, then `podman machine start`).
- If using Docker Desktop on macOS, open Docker Desktop and wait until it reports the engine is running.
- `curl` and `python3` (included with macOS or Xcode Command Line Tools).

### Linux (Docker)
- Install **Docker** (<https://docs.docker.com/get-docker/>) and ensure your user can run `docker` commands without `sudo` (or the Docker daemon is running).
- `bash`, `curl`, and `python3`.

## Automated Verification Commands

Open a terminal (PowerShell on Windows, Terminal on macOS or Linux) and run the commands for your platform.

### Windows 11 (PowerShell)

Unzip the release archive, change into the unpacked folder, check status, and run verification:

~~~powershell
Expand-Archive -Path "$HOME\Downloads\node-red-portable-<version>.zip" -DestinationPath "$HOME\node-red-portable"
cd "$HOME\node-red-portable\node-red-portable-<version>"
.\runtime\nr.cmd status
.\tests\verify.cmd
~~~

If you have both Podman and Docker installed and want to test a specific engine:

~~~powershell
$env:CONTAINER_ENGINE = "docker"
.\runtime\nr.cmd status
.\tests\verify.cmd
~~~

### macOS (Terminal)

Unzip the release archive, change into the unpacked folder, check status, and run verification:

~~~bash
unzip ~/Downloads/node-red-portable-<version>.zip -d ~/node-red-portable
cd ~/node-red-portable/node-red-portable-<version>
runtime/nr status
tests/verify.sh
~~~

If you have both Podman and Docker installed and want to test Docker Desktop:

~~~bash
CONTAINER_ENGINE=docker runtime/nr status
CONTAINER_ENGINE=docker tests/verify.sh
~~~

### Linux + Docker (Terminal)

Unzip the release archive, change into the unpacked folder, check status, and run verification:

~~~bash
unzip ~/Downloads/node-red-portable-<version>.zip -d ~/node-red-portable
cd ~/node-red-portable/node-red-portable-<version>
CONTAINER_ENGINE=docker runtime/nr status
CONTAINER_ENGINE=docker tests/verify.sh
~~~

When the verification script finishes, look for `VERIFY PASS`, then the `Send this file back:` line under it names the zip:

~~~text
VERIFY PASS
Send this file back: tests/evidence/<stamp>-<os>-<engine>.zip
~~~

## Short Manual Check

After the automated check finishes, run a quick manual check of the editor, touch panel stand-in, and device simulator.

### macOS / Linux

1. Start the runtime container and open the Node-RED editor in your browser:

~~~bash
runtime/nr start
runtime/nr open
~~~

2. Load the template panel manifest, then open `http://127.0.0.1:1880/panel-standin/` in your browser and confirm the template buttons show:

~~~bash
runtime/nr panels sites/_template
~~~

3. Start the `nhd-ctl` device simulator and deploy the verification flow:

~~~bash
runtime/nr sim start nhd-ctl
runtime/nr deploy tests/fixtures/verify-flow.json
~~~

   Then, in the editor at `http://127.0.0.1:1880/`, click the square button on the left of the inject node named `Route SOURCE1 -> DISPLAY1`, and confirm that in the output, under `"video"`, `"DISPLAY1"` shows `"SOURCE1"` (it shows `"NULL"` before the click; ignore the other sections):

~~~bash
runtime/nr sim show nhd-ctl
~~~

4. Stop the simulator and container when finished:

~~~bash
runtime/nr sim stop all
runtime/nr stop
~~~

### Windows 11 (PowerShell)

1. Start the runtime container and open the Node-RED editor in your browser:

~~~powershell
.\runtime\nr.cmd start
.\runtime\nr.cmd open
~~~

2. Load the template panel manifest, then open `http://127.0.0.1:1880/panel-standin/` in your browser and confirm the template buttons show:

~~~powershell
.\runtime\nr.cmd panels sites\_template
~~~

3. Start the `nhd-ctl` device simulator and deploy the verification flow:

~~~powershell
.\runtime\nr.cmd sim start nhd-ctl
.\runtime\nr.cmd deploy tests\fixtures\verify-flow.json
~~~

   Then, in the editor at `http://127.0.0.1:1880/`, click the square button on the left of the inject node named `Route SOURCE1 -> DISPLAY1`, and confirm that in the output, under `"video"`, `"DISPLAY1"` shows `"SOURCE1"` (it shows `"NULL"` before the click; ignore the other sections):

~~~powershell
.\runtime\nr.cmd sim show nhd-ctl
~~~

4. Stop the simulator and container when finished:

~~~powershell
.\runtime\nr.cmd sim stop all
.\runtime\nr.cmd stop
~~~

## What to Watch For

- **Sysctl and simulator ports on Docker Desktop:** `runtime/nr` and `runtime/nr.ps1` pass `--sysctl net.ipv4.ip_unprivileged_port_start=0` when starting the container so device simulators can bind port `23` inside the container. If Docker Desktop rejects `--sysctl` or simulator startup fails with `EACCES`, record the exact error message in your results.
- **PowerShell ExecutionPolicy:** Use `.\runtime\nr.cmd` and `.\tests\verify.cmd`, which run PowerShell with `-NoProfile -ExecutionPolicy Bypass`. Running `.ps1` files directly in Windows PowerShell may be blocked if your ExecutionPolicy is `Restricted`.
- **Port already in use:** By default, `nr` uses port `1880` and `verify` uses port `18890`. If another program is using that port, set `NR_PORT` before running (`NR_PORT=28890 tests/verify.sh` on macOS/Linux, or `$env:NR_PORT = "28890"; .\tests\verify.cmd` on Windows).
- **Path with spaces:** Unzip into a folder path without spaces if possible (for example `~/node-red-portable` or `C:\node-red-portable`), and report whether paths with spaces caused any bind-mount or quoting errors.
- **First build time on Apple Silicon:** The first `start` or `verify` run builds the `node-red-portable:4.0.9` image locally and installs npm dependencies inside the container. Expect this first build to take a few minutes; later runs reuse the built image.

## What to Send Back

Send back:
1. The archive printed at the end of verification (`tests/evidence/<stamp>-<os>-<engine>.zip`, or `.tar.gz` if `zip` and `python3` were unavailable).
2. A filled-in copy of the results block below (if verification failed before packing an archive, include the terminal output).

~~~text
Platform / OS version:
CPU architecture (x86_64 / arm64):
Container engine + version:
Verify result (PASS / FAIL):
Manual editor + stand-in + sim show result (PASS / FAIL):
Notes or errors:
~~~
