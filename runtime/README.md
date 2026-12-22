# Runtime CLI reference

Back to [README](../README.md). See also [Setup and requirements](../docs/setup.md), [Daily workflows](../docs/workflows.md), and [Platform testing](../tests/PLATFORM-TESTING.md).

`runtime/nr` (macOS and Linux, Bash 3.2+) and `runtime\nr.cmd` (`runtime/nr.ps1` on Windows) manage the local Node-RED 4.0.9 container (`node-red-portable:4.0.9`), local panel stand-in, in-container device simulators, private vendor assets, and SYN-CTL deployments.

## Local URLs

When the container is running on the default port (`1880`):

- Node-RED editor: `http://127.0.0.1:1880`
- **Stand-in** touch panel: `http://127.0.0.1:1880/panel-standin/`
- NetworkHD **Setup wizard**: `http://127.0.0.1:1880/setup-wizard/`

## Command reference

### Setup and maintenance (`runtime/nr` on macOS and Linux)

| Command | Action |
| --- | --- |
| `runtime/nr setup [--yes] [--demo]` | Install missing tools (macOS), start Podman, fetch `vendor/`, build image, verify, and deploy `lock-demo` once (`--demo` redeploys it). |
| `runtime/nr update [--yes]` | Fast-forward the repo (`git pull --ff-only`) and refresh tools without replacing deployed local flows. |
| `runtime/nr check-update` | Read-only check against `origin/main`; prints a one-line notice if newer commits exist (silent offline or on non-`main` branches). |
| `runtime/nr uninstall [--all] [--yes]` | Remove local Node-RED containers, images, vendor downloads, test deps, and macOS setup additions (`--all` also asks before deleting data and exports). |
| `runtime/nr report [--kind KIND] [--log FILE] [--label test] MESSAGE` | File a sanitized diagnostic issue in `WSTechSales/node-red-portable-reports`. |
| `runtime/nr site new SITE [options]` | Create `sites/SITE/` from `_template`, save credentials to `env.json`, and check SYN-CTL status (`site new --help`). |

### Container lifecycle (macOS, Linux, and Windows)

| Command | Action |
| --- | --- |
| `runtime/nr build` | Build the `node-red-portable:4.0.9` image. |
| `runtime/nr start` | Start the macOS Podman machine if stopped, build the image if missing, and start Node-RED. |
| `runtime/nr stop` / `restart` | Stop or restart the running container. |
| `runtime/nr status` | Print engine, image, container, and HTTP readiness state. |
| `runtime/nr logs [-f]` | Show container logs (`-f` follows). |
| `runtime/nr deploy FLOW.json` | Validate JSON array and POST flows to local Node-RED (full deploy). |
| `runtime/nr export [OUT.json]` | Export live local flows to `OUT.json` (default `runtime/exports/flows-YYYYmmdd-HHMMSS.json`). |
| `runtime/nr open` | Open the local Node-RED editor in the default browser. |

### Touch panel stand-in and `.wtp` tools (macOS, Linux, and Windows)

| Command | Action |
| --- | --- |
| `runtime/nr panels SITE_DIR` | Copy `SITE_DIR/panels/*.json` manifests into `NR_DATA/panels/` and reload. |
| `runtime/nr press TPID PATH [HOLD_MS]` | Send Push then Release after `HOLD_MS` (default `100`). |
| `runtime/nr event TPID PATH EVENT [VALUE]` | Send `Push`, `Release`, or `Slide` (sliders take `VALUE`). |
| `runtime/nr state` | Print recorded stand-in button states and `lastPage`. |
| `runtime/nr reset` | Clear recorded stand-in feedback (`DELETE /panel-standin/state`). |
| `runtime/nr panel build SITE` | Inject `sites/SITE/env.json`, validate, encrypt `*.panel.json` to `.wtp` (or `.preview.wtp`), and regenerate manifests. |
| `runtime/nr panel import FILE.wtp SITE` | Decrypt `.wtp`, blank credentials, write `*.panel.json`, and regenerate manifests. |
| `runtime/nr panel push SITE [--panel NAME] [--yes]` | Push `SITE`'s built `.wtp` through **Synergy Designer** (Bench controller or `--yes`). |
| `runtime/nr vendor` | Fetch and verify files in `vendor/assets.tsv` from `WSTechSales/node-red-portable-vendor` release `v1` and unpack plugin + `touch-ctl-cli`. |

### SYN-CTL deployment (macOS, Linux, and Windows)

Reads the controller address and web interface account from gitignored `sites/SITE/env.json` (see [ADR 0016](../docs/adr/0016-agents-deploy-to-a-syn-ctl-through-node-red.md)).

| Command | Action |
| --- | --- |
| `runtime/nr synctl status SITE` | Read-only check: controller version, projects, and live tabs vs the Site flow. |
| `runtime/nr synctl export SITE [-o OUT]` | Save the SYN-CTL's live flows (default `sites/SITE/backups/`). |
| `runtime/nr synctl deploy SITE [opts]` | Run checks, back up live flows, deploy, verify, and commit (`--force`, `--yes`, `--skip-check`). |
| `runtime/nr synctl deploy SITE --new-project [NAME]` | Deploy into a new Node-RED Project, leaving the active Project intact. |
| `runtime/nr synctl rollback SITE [--yes]` | Restore the flow backup, or switch back to the previous Project and delete the new one. |
| `runtime/nr synctl delete-project SITE NAME [--yes]` | Delete one inactive Project created by `synctl`. |
| `runtime/nr synctl prune SITE [--dry-run] [--yes]` | Preview or delete all inactive Projects created by `synctl`. |
| `runtime/nr synctl activate SITE PROJECT [--yes]` | Switch to an existing Project and verify it is active. |
| `runtime/nr synctl watch SITE --out FILE [opts]` | Toggle `DEBUG_RAW` on in live flows, log timestamped `/comms` `debug` messages (default `NHD raw replies`), and restore previous flows on exit (`--node`, `--all`, `--duration`, `--yes`). |

### In-container device simulators (macOS, Linux, and Windows)

Available profiles: `nhd-ctl`, `apo-vx20`, `cam-420`, `mx-0404`, `sw-640l`, and `kodi`. See [Device simulator](../palette/node-red-device-sim/README.md) for ports, protocols, and state keys.

| Command | Action |
| --- | --- |
| `runtime/nr sim profiles` | List available simulator profiles. |
| `runtime/nr sim list` | List running simulators. |
| `runtime/nr sim start PROFILE [NAME] [HOST]` | Start a simulator on a loopback address (`127.0.0.x`) using the device's real port. |
| `runtime/nr sim stop NAME\|all` | Stop one simulator or all simulators. |
| `runtime/nr sim show NAME` | Show simulator state and recent traffic log. |
| `runtime/nr sim send NAME LINE...` | Push line(s) to connected simulator clients. |
| `runtime/nr sim reset NAME` | Reset simulator state and clear its log. |
| `runtime/nr sim set NAME KEY JSON` | Replace one top-level simulator state key with JSON. |

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `CONTAINER_ENGINE` | Auto (`podman`, then `docker`) | Force `podman` or `docker`. |
| `NR_PORT` | `1880` | Host port mapped to `127.0.0.1:NR_PORT`. |
| `NR_CONTAINER` | `node-red-portable` | Container name. |
| `NR_DATA` | `runtime/data` (or `runtime/data-<NR_CONTAINER>` when `NR_CONTAINER` is set) | Host folder bind-mounted to `/data`. |
| `NR_NO_REPORT` | Unset | Set to `1` to disable automatic reports during `setup`. |
| `NR_NO_UPDATE_CHECK` | Unset | Set to `1` to disable automatic update checks on `start` and Claude Code `SessionStart`. |
| `TZ` | Unset | Timezone passed into the container. |
| `NODE_RED_CREDENTIAL_SECRET` | Unset | Node-RED credential secret passed into the container. |

## Windows notes

Run `.\runtime\nr.cmd <command>` in PowerShell or `runtime\nr <command>` in `cmd.exe`. The `nr.cmd` wrapper invokes `runtime/nr.ps1` with `-NoProfile -ExecutionPolicy Bypass`. Day-one onboarding commands (`setup`, `update`, `uninstall`, `site new`, `report`) are bash-only in `runtime/nr`.

## Files in this folder

- `nr`, `nr.ps1`, `nr.cmd`: CLI entrypoints.
- `Containerfile`: builds `node-red-portable:4.0.9` with local palettes installed.
- `settings.js`: Node-RED settings mounted into the container.
- `data/`, `data-<NR_CONTAINER>/`, `exports/`, `.setup-state`, `setup.log`: local runtime state (all gitignored).
