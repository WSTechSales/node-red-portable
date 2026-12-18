# node-red-portable

Internal WyreStorm tooling. All rights reserved.

## What it is
This folder is a self-contained workspace for building and testing Node-RED control flows for WyreStorm AV systems with an AI coding agent.
It runs Node-RED 4.0.9 locally with a stand-in touch panel (`ui command` and `ui feedback` nodes) so you can build and test flows before moving them unchanged to a WyreStorm SYN-CTL controller and SYN-TP10-B touch panel.

## System requirements

### Required (build, validate, and test flows or Control drivers)
| Requirement | Purpose |
| --- | --- |
| **OS:** Linux, macOS, or Windows | Linux/macOS use `runtime/nr` (Bash 3.2+); Windows uses `runtime\nr.cmd` / `nr.ps1`. |
| **Podman or Docker** | Runs the local Node-RED 4.0.9 container (`127.0.0.1:1880`), `/panel-standin/`, and in-container device simulators. |
| **Python 3.9+** (stdlib only) | Runs `tools/validate_flow.py`, `tools/panel_source.py`, `tools/synctl.py`, and `drivers/networkhd/nhd-ctl/generate.py`. |
| **Device API PDF** | Official command/reply reference in `api/` (or user-supplied docs) for every device in the flow. |
| **AI coding agent** | Claude Code, Codex, or Antigravity/Gemini opened at the workspace root. |

### Required for the full offline check suite (`tests/check.sh`)
| Requirement | Purpose |
| --- | --- |
| **Node.js + npm** | Runs unit tests in `components/`, `palette/node-red-device-sim/`, and `palette/node-red-panel-standin/` (run `npm ci` once in each) plus the `expect-confirm` and `lock-screen` formal verifiers. |
| **`pytest`** (or `uvx`) | Runs `tools/test_validate_flow.py`, `tools/test_panel_source.py`, and `tools/test_synctl.py`. |
| **Git** | Pre-commit staged checks (`tests/check.sh --staged`) and release packaging. |

### Optional (workflow-dependent)
| Requirement | Purpose |
| --- | --- |
| **[`just`](https://github.com/casey/just)** | Shortcut recipes (`just check`, `just driver-test`, `just nhd-generate`, `just nhd-deploy`, `just dev-e4`). |
| **WyreStorm zips in `vendor/`** | Included in packaged copies (`runtime/nr vendor`); needed only for `.wtp` panel design, `runtime/nr panel build`, and `runtime/nr panel import`. |
| **SYN-CTL web interface account + network access** | Needed only for `runtime/nr synctl` (deploy to a real SYN-CTL through its Node-RED editor); the account is created under Access Control and kept in the gitignored `sites/<site>/env.json`. |
| **Synergy Designer** | Native Windows (or Bottles/Wine on Linux); needed to visually edit or preview `.wtp` / `.preview.wtp` panel files, and running for `runtime/nr panel push`. Under the Bottles flatpak it can read only its own `~/.var/app/com.usebottles.bottles/` folder, where the push stages the file. |
| **`zip`** | Needed only for `scripts/package.sh` and `scripts/package-skill.sh`. |

### Production & hardware handoff
- **WyreStorm SYN-CTL controller** running Node-RED with WyreStorm's `ui command` / `ui feedback` nodes (receives the final flow via `Import -> Replace`).
- **Real AV hardware on the LAN** to verify command pacing, timeouts, and device quirks.
- **Synergy touch panel** (e.g., SYN-TP10-B) when deploying a `.wtp` panel design.

## Quick start (5 steps)
1. **Set up a site folder**: Unzip this workspace, copy `sites/_template/` to `sites/<site-name>/`, and open the workspace root in your AI coding agent.
2. **Start local Node-RED**:
   - macOS / Linux: `runtime/nr start`
   - Windows: `.\runtime\nr.cmd start` (PowerShell) or `runtime\nr start` (cmd.exe)
   Open the Node-RED editor at `http://127.0.0.1:1880`, the stand-in touch panel at `http://127.0.0.1:1880/panel-standin/`, and the NetworkHD setup wizard at `http://127.0.0.1:1880/setup-wizard/` (probes a controller and deploys the stored NHD driver with `NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS` and `DEBUG_RAW` set; sized test groups come from `just nhd-generate`).
3. **Ask your agent to build or edit a flow**: Have the agent write the flow in `sites/<site-name>/flows/<name>.json` and, if needed, update the panel manifest in `sites/<site-name>/panels/<panel>.json`.
4. **Validate, deploy, and test locally**:
   - Validate: `python3 tools/validate_flow.py sites/<site-name>/flows/<name>.json --panel sites/<site-name>/panels/<panel>.json` (Windows: `py -3 tools\validate_flow.py ...`)
   - If panel manifests changed: `runtime/nr panels sites/<site-name>`
   - Deploy locally: `runtime/nr deploy sites/<site-name>/flows/<name>.json` (Windows: `.\runtime\nr.cmd deploy sites\<site-name>\flows\<name>.json`).
   - Test buttons on `/panel-standin/`, or `runtime/nr press 1 BTN1-1` then `runtime/nr state`. If you edit in the Node-RED editor, run `runtime/nr export` (Windows: `.\runtime\nr.cmd export`) so your agent works from the latest copy.
5. **Load onto the controller**: Import the final flow file onto your SYN-CTL controller using **Import -> Replace**, set the device IP environment variables on each device tab, and test on hardware.

## Developer shortcuts (`just`)
With [`just`](https://github.com/casey/just) installed, run `just` in the repo root to print the grouped recipe catalog (runtime, sim, panel, site, test, release). Common examples:
- `just dev-e4`: start Node-RED, load E4 Boston panels, start its simulators and deploy a sim-patched copy of the flow.
- `just sim-toggle cam-420 cam1 127.0.0.20`: start a simulator, or stop it if it is already running.
- `just sim-start`: pick a simulator profile from a menu.
- `just validate sites/e4-boston/flows/e4-boston.json`: validate a flow (the matching panel manifest is added automatically).
- `just check`: run the fast offline checks.

## How to ask the agent for a flow
- "Build a flow in `sites/boardroom/flows/room.json` matching `sites/boardroom/panels/tp1.json` to switch inputs on an MX-0404-SCL and control volume on an APO-VX20-UCv2."
- "Run `runtime/nr export`, then add button feedback on `BTN1-1` for our SW-640L-TX-W following `docs/style-guide.md`."
- "Validate `sites/boardroom/flows/room.json` against `sites/boardroom/panels/tp1.json`, fix any issues, and list every device command with its API PDF source."

## Folder map
~~~
AGENTS.md / CLAUDE.md / GEMINI.md  agent instructions
docs/style-guide.md                AV control flow style guide (v4)
skills/node-red-flows/             step-by-step agent flow skill
api/                               official WyreStorm device API PDFs
runtime/                           local Node-RED container scripts and data/
palette/                           stand-in touch panel nodes, test page, and in-container device simulators
tools/                             flow validator (validate_flow.py)
drivers/                           reusable Control drivers sorted by product category (<category>/<model>/)
tests/                             end-to-end verification and platform testing guide
sites/                             your site folders (copy sites/_template/)
vendor/                            optional WyreStorm tools and plugins
scripts/                           release and skill packaging scripts (package.sh, package-skill.sh)
skill-package/                     claude.ai skill source (wyrestorm-node-red-flows)
~~~

See [tests/PLATFORM-TESTING.md](tests/PLATFORM-TESTING.md) for cross-platform verification instructions (Windows, macOS, and Linux).

## Optional WyreStorm tools in `vendor/`
The two zips are included in the shared zip of this workspace, not in its git repository.
- `vendor/wyrestorm-syn-ctl-1.9.3.zip` -> WyreStorm's official plugin for Synergy `.wtp` touch panel design, SYN-CTL REST deploy/projects, and Synergy Designer end-to-end tests. Never install it; the agent reads its skills by path.
- `vendor/touch-ctl-cli-0.5.1-all-platforms.zip` -> WyreStorm's cross-platform touch panel CLI (`touch-ctl-cli`) for `.wtp` encrypt, decrypt and verify.
- `runtime/nr vendor` (Windows: `runtime\nr vendor`; or `just vendor`) unpacks the plugin and this computer's `touch-ctl-cli` build into `vendor/unpacked/` and prints the paths. The zips come with the packaged workspace. Agents (Claude Code, Antigravity, Codex) then follow "Panel design (.wtp)" in `AGENTS.md`.
- `vendor/plugin_install_guide.pdf` -> WyreStorm's plugin installation guide (written in Chinese); it describes installing the plugin, which this workspace never does.

## claude.ai skill package
To build a self-contained `wyrestorm-node-red-flows` skill package for claude.ai:
1. Run `bash scripts/package-skill.sh` from the repository root to write `dist/wyrestorm-node-red-flows-skill-<short-sha>.zip` (bundles `SKILL.md`, `docs/style-guide.md` as `reference/style-guide.md`, `components/`, and `tools/validate_flow.py`).
2. In claude.ai, open **Settings -> Capabilities -> Skills**, upload the generated zip, and replace the previous `wyrestorm-node-red-flows` upload.
3. Replace or remove the old Style Guide v2 file from your claude.ai project (the skill package now bundles Style Guide v4).

## Limits
- The `/panel-standin/` page is a local stand-in, not a real SYN-TP10-B panel. Always confirm final panel layout and behavior on hardware.
- Command pacing, timeouts, and any timing changes cannot be verified locally and must be tested on real WyreStorm devices.
- Without physical devices on the LAN, local testing uses the in-container device simulators (`runtime/nr sim start <profile>`); simulators model documented replies and selected field quirks, not hardware timing, and are reachable only inside the container (see `palette/node-red-device-sim/README.md`).
