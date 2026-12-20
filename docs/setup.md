# Setup and requirements

Back to [README](../README.md). See also [Daily workflows](workflows.md) and [Runtime CLI reference](../runtime/README.md).

## Install

### macOS (Apple Silicon)

1. Install [Homebrew](https://brew.sh/) and add `brew` to your shell.
2. Install GitHub CLI and sign in with an account that can read `WSTechSales/node-red-portable-vendor`:

```bash
brew install gh
gh auth login
```

3. Clone the repository and run setup:

```bash
gh repo clone WSTechSales/node-red-portable
cd node-red-portable
runtime/nr setup
```

`runtime/nr setup` (or `just setup`) checks the packages in [Brewfile](../Brewfile) (Podman, Python, Node.js with npm, uv, GitHub CLI, just, and Claude Code), the Podman machine, and **Synergy Designer**. It lists missing items and asks once before installing them. Pass `--yes` to approve unattended installation. Setup records what it added in `runtime/.setup-state`, installs **Synergy Designer** into `/Applications` with `hdiutil` and `ditto`, fetches verified `vendor/` files, builds the container image, runs `tests/verify.sh`, and deploys the offline `lock-demo` once.

### Linux

1. Install Podman or Docker, Python 3.9+, `curl`, Node.js 18+ with npm, and either `uvx` or `pytest`.
2. Sign in with `gh auth login` if you need private WyreStorm files from `WSTechSales/node-red-portable-vendor`.
3. Clone the repository and run `runtime/nr setup`.

Linux users without `just` skip the offline demo on first setup; install `just` later and run `runtime/nr setup --demo` to launch it. Packaged copies omit `lock-demo`.

### Windows

Windows has no `setup` command. Install Podman or Docker Desktop, Python 3.9+, and Git, then use `.\runtime\nr.cmd` (PowerShell) or `runtime\nr` (cmd.exe) for the core loop, `vendor`, `panel`, and `synctl`. See [Daily workflows](workflows.md).

## Updating and uninstalling

- **Update:** `runtime/nr start` (in an interactive terminal) and Claude Code's `SessionStart` hook check `origin/main` for newer commits, notify you when an update is available, and offer to run `runtime/nr update`. Run `runtime/nr update` anytime to fast-forward the checkout (`git pull --ff-only`) and refresh tools. Updates and repeat `runtime/nr setup` runs preserve your deployed local flows. Set `NR_NO_UPDATE_CHECK=1` to silence automatic update checks. Run `runtime/nr setup --demo` to redeploy `lock-demo`.
- **Uninstall:** Run `runtime/nr uninstall` to remove local Node-RED containers and images, vendor downloads, test dependencies, and macOS tools installed by setup. The checkout and `sites/` stay untouched. Pass `--all` to also remove runtime data and exports after confirmation.

## Automatic diagnostic reports

The first successful setup and any setup or verification failure send diagnostics, logs, and recent verification evidence to the private `WSTechSales/node-red-portable-reports` repository.

- Set `export NR_NO_REPORT=1` before running setup to disable automatic reports in that shell.
- File a manual report with `runtime/nr report "<what failed>"`.
- The latest setup log is at `runtime/setup.log`.

## Private WyreStorm files (`vendor/`)

Run `gh auth login` with an account that can read `WSTechSales/node-red-portable-vendor`, then run `runtime/nr vendor` (Windows: `.\runtime\nr.cmd vendor`, or `just vendor`).

The command verifies each file against [vendor/assets.tsv](../vendor/assets.tsv), downloads only missing or mismatched files from release `v1`, checks SHA-256 hashes before replacing any file, and unpacks the plugin and this host's `touch-ctl-cli` into `vendor/unpacked/`. All six files are gitignored and stay out of the public repository:

- `api/SYN-CTL-FL10_API_260904.pdf` and `docs/reference/SYN-CTL-FL10_User_Manual_260904.pdf` (controller API and manual).
- `vendor/wyrestorm-syn-ctl-1.9.3.zip` (WyreStorm Synergy plugin, read by path and never installed).
- `vendor/touch-ctl-cli-0.5.1-all-platforms.zip` (`touch-ctl-cli` for `.wtp` encrypt, decrypt, and push).
- `vendor/SynergyDesigner-V0.2.3-macOS.dmg` (**Synergy Designer** macOS installer).
- `vendor/plugin_install_guide.pdf` (upstream plugin guide in Chinese; this workspace never installs the plugin).

Complete packaged zips include these files and work offline.

## System requirements

### Required (build, validate, and test flows or Control drivers)

| Requirement | Purpose |
| --- | --- |
| **OS:** Linux, macOS, or Windows | Linux and macOS use `runtime/nr` (Bash 3.2+). Windows uses `runtime\nr.cmd` (`runtime/nr.ps1`). |
| **Podman or Docker** | Runs the local Node-RED 4.0.9 container (`127.0.0.1:1880`), `/panel-standin/`, `/setup-wizard/`, and in-container simulators. |
| **curl** (macOS and Linux) | Sends local deploy and panel requests from `runtime/nr`. |
| **Python 3.9+** (stdlib only) | Runs `tools/validate_flow.py`, `tools/panel_source.py`, `tools/synctl.py`, and `drivers/networkhd/nhd-ctl/generate.py`. |
| **Device API PDF** | Official command and reply reference in `api/` (or user-supplied docs) for every device in the flow. |
| **AI coding agent** | Claude Code, Codex, or Antigravity opened at the workspace root. |

### Required for the container-free check suite (`tests/check.sh`)

| Requirement | Purpose |
| --- | --- |
| **Node.js 18+ and npm** | Runs unit tests in `components/`, `palette/node-red-device-sim/`, `palette/node-red-panel-standin/`, and `palette/node-red-setup-wizard/`, plus the formal verifiers. |
| **`pytest`** (or `uvx`) | Runs `tools/test_validate_flow.py`, `tools/test_panel_source.py`, and `tools/test_synctl.py`. |
| **Git** | Pre-commit staged checks (`tests/check.sh --staged`) and release packaging. |

The check suite installs missing npm test dependencies from the lockfiles. It reuses existing `node_modules` directories and may contact the npm registry if the cache lacks packages.

### Optional (workflow-dependent)

| Requirement | Purpose |
| --- | --- |
| **[`just`](https://github.com/casey/just)** | Runs the offline demo and shortcut recipes (`just check`, `just dev-lock`, `just dev-e4`). |
| **GitHub CLI (`gh`)** | Downloads verified files from `WSTechSales/node-red-portable-vendor` and files reports to `WSTechSales/node-red-portable-reports`. |
| **SHA-256 tools** | `runtime/nr vendor` checks files with `sha256sum` or `shasum` on Linux and macOS and `Get-FileHash` on Windows. |
| **SYN-CTL web interface account** | Needed only for `runtime/nr synctl`. Created under Access Control and stored in gitignored `sites/<site>/env.json`. |
| **Synergy Designer** | Edits or previews `.wtp` and `.preview.wtp` files, and receives `runtime/nr panel push`. On Linux under Bottles flatpak, pushes stage into `~/.var/app/com.usebottles.bottles/data/node-red-portable/`. |
| **`zip`** | Needed only for `scripts/package.sh`. |

### Production and hardware handoff

- A WyreStorm **SYN-CTL** controller running Node-RED with WyreStorm `ui command` and `ui feedback` nodes.
- Real AV hardware on the LAN to confirm command pacing, timeouts, and device quirks.
- A Synergy **Touch panel** (for example, SYN-TP10-B) when pushing a `.wtp` design.
