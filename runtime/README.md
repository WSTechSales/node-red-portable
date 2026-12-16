# Node-RED Portable Runtime

Local containerized runtime for Node-RED `4.0.9` with the local `node-red-panel-standin` palette pre-installed in the image.

## Requirements

Install either **Podman** or **Docker**:

- Podman: <https://podman.io/docs/installation>
- Docker: <https://docs.docker.com/get-docker/>

## Quick Start

Run from the repository root (or invoke the script from anywhere; it resolves the repo root from its own location).

### Linux

~~~bash
runtime/nr start
~~~

### macOS

~~~bash
runtime/nr start
~~~

If using Podman on macOS, make sure the Podman VM is running first (`podman machine start`).

### Windows

From PowerShell:

~~~powershell
.\runtime\nr.cmd start
~~~

From `cmd.exe`:

~~~bat
runtime\nr start
~~~

If using Podman on Windows, make sure the Podman VM is running first (`podman machine start`).

Once ready, open:

- Node-RED editor: `http://127.0.0.1:1880/`
- Panel stand-in: `http://127.0.0.1:1880/panel-standin/`

## Subcommands

- `build` — Build the `node-red-portable:4.0.9` image from `runtime/Containerfile`. The image build ignores `node_modules` via the repository's `.containerignore`/`.dockerignore`.
- `start` — Build the image if missing, remove any stopped `node-red-portable` container, start the container in the background (`--restart unless-stopped`, bound to `127.0.0.1` only), and wait up to 60 seconds for `/settings` to return HTTP 200.
- `stop` — Stop the running `node-red-portable` container.
- `restart` — Stop and start the container.
- `status` — Show the detected container engine, image state, container state, data directory path, and HTTP readiness.
- `logs [-f]` — Show container logs (pass `-f` to follow).
- `deploy FLOW.json` — Check that `FLOW.json` starts with `[` and perform a full deploy (`POST /flows` with `Node-RED-Deployment-Type: full`); Node-RED reports JSON parse errors and non-2xx responses fail.
- `export [OUT.json]` — Export active flows (`GET /flows` with `Node-RED-API-Version: v1`) to `OUT.json`, or by default to `runtime/exports/flows-YYYYmmdd-HHMMSS.json` (`runtime\exports\flows-yyyyMMdd-HHmmss.json` on Windows).
- `open` — Open the Node-RED editor URL in the default browser.
- `press TPID PATH [HOLD_MS]` — `POST /panel-standin/press` with `{"tpId":TPID,"path":PATH,"holdMs":HOLD_MS}` (default `holdMs`: `100`) and print the response. Exits non-zero on non-2xx (`404` means no deployed `ui command` matches that `tpId` and `path`).
- `event TPID PATH EVENT [VALUE]` — `POST /panel-standin/event` with `{tpId, path, event, value?}`, where `EVENT` is `Push`, `Release`, or `Slide`.
- `state` — `GET /panel-standin/state` and pretty-print the recorded panel feedback state.
- `panels SITE_DIR` — Copy `SITE_DIR/panels/*.json` into `runtime/data/panels/` and call `GET /panel-standin/reload`, printing how many manifests loaded.
- `reset` — `DELETE /panel-standin/state` to clear recorded panel feedback (use after a redeploy).
- `sim profiles` — List built-in and user device simulator profiles (`GET /device-sim/profiles`).
- `sim list` — List running device simulators (`GET /device-sim/sims`).
- `sim start PROFILE [NAME] [HOST]` — Start a simulator on the next free loopback IP from `127.0.0.11` (or `HOST`) and print its address (`POST /device-sim/sims`).
- `sim stop NAME|all` — Stop a simulator or all simulators (`DELETE /device-sim/sims/:name`).
- `sim show NAME` — Pretty-print a simulator's state and last 200 log entries (`GET /device-sim/sims/:name`).
- `sim send NAME LINE...` — Push one or more unsolicited lines to all connected clients (`POST /device-sim/sims/:name/send`).
- `sim reset NAME` — Reset a simulator's state and clear its log (`POST /device-sim/sims/:name/reset`).
- `sim set NAME KEY JSON` — Replace one top-level state key of a simulator with a JSON value (`POST /device-sim/sims/:name/state`).
- `help` — Show usage and environment variable help.

### Panel Testing Example

Linux / macOS:

~~~bash
runtime/nr panels sites/<site>
runtime/nr press 1 BTN1-1
runtime/nr state
runtime/nr reset
~~~

Windows PowerShell:

~~~powershell
.\runtime\nr.cmd panels sites\<site>
.\runtime\nr.cmd press 1 BTN1-1
.\runtime\nr.cmd state
.\runtime\nr.cmd reset
~~~

### Device simulators

Start a shipped simulator profile (`nhd-ctl`, `apo-vx20`, `sw-640l`, `cam-420`, `mx-0404-scl`), point the device tab's `<PREFIX>_IP` env var at the printed `127.0.0.x` address (keeping the real port), deploy, and inspect state/traffic (`runtime/nr.ps1 sim ...` on Windows PowerShell):

~~~bash
runtime/nr sim start nhd-ctl
runtime/nr sim show nhd-ctl
runtime/nr sim send nhd-ctl "notify video TX1 RX1"
runtime/nr sim reset nhd-ctl
runtime/nr sim stop nhd-ctl
~~~

Running simulators are saved in `runtime/data/sims/running.json`, survive deploys, and come back on `runtime/nr restart`. User profiles go in `runtime/data/sims/profiles/` (picked up on container start). See `palette/node-red-device-sim/README.md` for the profile format and HTTP API.

## Where Data Lives

All persistent user flows, panel data (`/data/panels`), and Node-RED runtime data live in `runtime/data` (bind-mounted to `/data` inside the container). `runtime/data` is gitignored so your local workspace state stays separate from the image and source repository.

## Reaching Devices on the LAN

The container uses the container engine's default NAT networking for outbound TCP connections. Node-RED flows inside the container can reach devices on your LAN without extra network configuration, while incoming access to Node-RED itself remains restricted to `127.0.0.1` on the host.

## Security

The Node-RED editor has no login. To keep it local-only, the container port is published exclusively on `127.0.0.1`, and `runtime/settings.js` configures `httpAdminMiddleware` and `httpNodeMiddleware` to reject (HTTP `403`) any request whose `Host` header hostname is not `127.0.0.1`, `localhost`, or `[::1]` (any port), blocking DNS rebinding attacks.

## Configuration

### Changing the Port

Set `NR_PORT` before running commands (default is `1880`):

~~~bash
NR_PORT=2880 runtime/nr start
~~~

~~~powershell
$env:NR_PORT = "2880"
.\runtime\nr.cmd start
~~~

~~~bat
set NR_PORT=2880
runtime\nr start
~~~

The container always binds to `127.0.0.1:<NR_PORT>:1880`.

### Container Name and Data Directory

By default, `runtime/nr` (and `runtime/nr.ps1`) manages a container named `node-red-portable` and bind-mounts `runtime/data` to `/data`. To run an isolated instance alongside your main workspace, override `NR_CONTAINER` and `NR_DATA`:

~~~bash
NR_CONTAINER=node-red-dev NR_DATA=/tmp/nr-dev NR_PORT=2880 runtime/nr start
~~~

~~~powershell
$env:NR_CONTAINER = "node-red-dev"
$env:NR_DATA = "$env:TEMP\nr-dev"
$env:NR_PORT = "2880"
.\runtime\nr.cmd start
~~~

~~~bat
set NR_CONTAINER=node-red-dev
set NR_DATA=%TEMP%\nr-dev
set NR_PORT=2880
runtime\nr start
~~~

### Credentials Secret

Set `NODE_RED_CREDENTIAL_SECRET` before `start` or `restart` to pass a credential encryption secret into the container (if unset, `runtime/settings.js` sets `credentialSecret` to `false`):

~~~bash
NODE_RED_CREDENTIAL_SECRET=<your-secret> runtime/nr start
~~~

~~~powershell
$env:NODE_RED_CREDENTIAL_SECRET = "<your-secret>"
.\runtime\nr.cmd start
~~~

~~~bat
set NODE_RED_CREDENTIAL_SECRET=<your-secret>
runtime\nr start
~~~

You can also pass `TZ` (timezone) and `CONTAINER_ENGINE` (to force `podman` or `docker` when both are installed).

## Verifying

Run the rerunnable end-to-end verification script from the repository root:

~~~bash
tests/verify.sh
~~~

On Windows PowerShell:

~~~powershell
.\tests\verify.cmd
~~~

See [tests/PLATFORM-TESTING.md](../tests/PLATFORM-TESTING.md) for non-developer testing steps across Windows, macOS, and Linux.

`verify.sh` uses a separate container name (`node-red-portable-verify`) and a fresh temporary `NR_DATA` directory (`mktemp -d`), so your `node-red-portable` container and `runtime/data/` are never touched.

Options and environment variables:

- `NR_PORT=<port>` — Host port for Node-RED during verification (`1024`–`65535`, default `18890`, so it does not collide with `1880`).
- `CONTAINER_ENGINE` — Passed through to `runtime/nr` (`podman` or `docker`).
- `--force` — Stop and remove an existing `node-red-portable-verify` container before launching (never stops or removes `node-red-portable` or any other container).
- `--keep` — Skip cleanup so the `node-red-portable-verify` container and simulators stay running on `NR_PORT` for debugging.
- `-h`, `--help` — Show usage and options.

What it proves:

1. **Launch:** Starts the isolated `node-red-portable-verify` container on `NR_PORT` with a fresh temporary `NR_DATA` directory via `runtime/nr start`.
2. **Doctor (before):** Waits for the Node-RED admin API (`/settings`) to answer HTTP 200 and confirms the `device-sim` plugin exposes all five profiles (`nhd-ctl`, `apo-vx20`, `sw-640l`, `cam-420`, `mx-0404-scl`).
3. **Drive:** Starts `nhd-ctl` and `apo-vx20`, deploys `tests/fixtures/verify-flow.json` (core `tcp request` nodes using tab env vars) via `POST /flows`, triggers both flows via `POST /inject/<id>`, verifies the simulator states change via `runtime/nr sim show`, and confirms simulators survive a full redeploy.
4. **Evidence:** Writes `nr-status.txt`, before/after simulator snapshots, `deployed-flow.json`, and `summary.txt` into a timestamped folder under `tests/evidence/` (git-ignored).
5. **Doctor (after) + Cleanup:** Stops the simulators, stops and removes the `node-red-portable-verify` container (via an `EXIT` trap even on failure), removes the temporary data directory, and confirms nothing it started remains running.

## Troubleshooting

### Port already in use

Another service or container is listening on `127.0.0.1:1880` (or your chosen `NR_PORT`). Stop the conflicting process or start with another port:

~~~bash
NR_PORT=2880 runtime/nr start
~~~

### Podman on macOS or Windows fails to connect

Podman runs Linux containers inside a virtual machine on macOS and Windows. Initialize/start the machine before running `nr`:

~~~bash
podman machine start
~~~

### SELinux volume errors or `:Z` on Linux

On Linux hosts (including SELinux-enforcing systems such as Fedora or Bluefin), `runtime/nr` passes `--userns=keep-id:uid=1000,gid=1000` and mounts `runtime/data` with `:Z` when using Podman (`uname -s` = `Linux`). On macOS Podman (VM) and Windows, neither flag is passed. If you switch between Docker and Podman on the same `runtime/data` directory on Linux, SELinux labels may need relabeling via Podman's `:Z` mount or `chcon`.

### Permission denied on `runtime/data`

- With **Podman on Linux**, `runtime/nr` uses `--userns=keep-id:uid=1000,gid=1000` so UID 1000 inside the container maps to your host user.
- With **Docker on Linux**, `runtime/nr` runs with `--user $(id -u):$(id -g)` so files created in `runtime/data` are owned by your host user.
- If `runtime/data` was previously created by a root-owned container or mismatched UID, fix ownership on the host (`sudo chown -R "$(id -u):$(id -g)" runtime/data`) and run `runtime/nr restart`.
