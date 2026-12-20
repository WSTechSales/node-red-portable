# node-red-portable

Internal WyreStorm tooling. All rights reserved.

`node-red-portable` is a local workspace for building and testing WyreStorm AV control flows with an AI coding agent. It runs Node-RED 4.0.9 with a local **Stand-in** (`ui command` and `ui feedback`) so flows move unchanged to a WyreStorm **SYN-CTL** controller and **Touch panel**.

## Where to go

| If you want to | Read |
| --- | --- |
| Install on macOS, Linux, or Windows, update, uninstall, or fetch `vendor/` files | [Setup and requirements](docs/setup.md) |
| Create a site, run the local flow loop, deploy to a SYN-CTL, or push a `.wtp` panel | [Daily workflows](docs/workflows.md) |
| Look up `runtime/nr` commands, container settings, and environment variables | [Runtime CLI reference](runtime/README.md) |
| Browse reusable **Control drivers** (NetworkHD, APO-VX20, Kodi) | [Control drivers](drivers/README.md) |
| Browse reusable **Components** (Expect-confirm, Hold-press, Watchdog, Lock screen) | [Components](components/README.md) |
| Use the **Stand-in** panel, **Simulator**, or **Setup wizard** | [Stand-in](palette/node-red-panel-standin/README.md), [Device simulator](palette/node-red-device-sim/README.md), [Setup wizard](palette/node-red-setup-wizard/README.md) |
| Set up a new site folder or inspect example sites | [Site template](sites/_template/README.md), [lock-demo](sites/lock-demo/README.md), [e4-boston](sites/e4-boston/README.md) |
| Follow flow rules, project terms, or architecture decisions | [Style guide](docs/style-guide.md), [Glossary](GLOSSARY.md), [ADRs](docs/adr/) |
| Run cross-platform verification checks | [Platform testing](tests/PLATFORM-TESTING.md) |

## Quick start on macOS

1. Install [Homebrew](https://brew.sh/) if needed, and follow its **Next steps** to add `brew` to your shell:

```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
```

2. Sign in with a GitHub account that can read `WSTechSales/node-red-portable-vendor`:

```bash
brew install gh
gh auth login
```

3. Clone the workspace, run setup, and start Claude Code:

```bash
gh repo clone WSTechSales/node-red-portable
cd node-red-portable
runtime/nr setup
claude
```

Setup asks once about missing tools and **Synergy Designer**, verifies the simulators, deploys the offline `lock-demo`, and opens the [Stand-in](http://127.0.0.1:1880/panel-standin/). Press `LOCK1_K1` through `LOCK1_K4` in order and confirm `lastPage: P3`.

For Linux, Windows, updating, uninstalling, or troubleshooting reports, see [Setup and requirements](docs/setup.md). For creating a real hardware site and deploying flows, see [Daily workflows](docs/workflows.md).

## System requirements

Required on every platform: Podman or Docker, Python 3.9+, an official device API PDF in `api/`, and an AI coding agent opened at the workspace root. Full platform matrices, test dependencies (Node.js 18+ with npm, `pytest` or `uvx`, `git`), and optional tools (`just`, `gh`, **Synergy Designer**) live in [Setup and requirements](docs/setup.md#system-requirements). `just check` installs missing npm test dependencies from the lockfiles and may need registry access on the first run. The `factory` recipes (`just ship`, `just queue`) are maintainer-only: they need the maintainer's separate factory checkout and do nothing without it.
