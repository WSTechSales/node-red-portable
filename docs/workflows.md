# Daily workflows

Back to [README](../README.md). See also [Setup and requirements](setup.md) and [Runtime CLI reference](../runtime/README.md).

## Create a site

For a real hardware job on macOS or Linux, run:

```bash
runtime/nr site new boardroom
```

Replace `boardroom` with your site name and answer the prompts for the controller and touch panel. The command copies [sites/_template/](../sites/_template/README.md) to `sites/boardroom/`, removes the template README and example panel, and writes the gitignored `sites/boardroom/env.json`.

On Windows, copy `sites\_template\` to `sites\<site-name>\`, delete the copied `README.md` and `panels\example-panel.json`, and copy `env.example.json` to `env.json`.

## Build, validate, and test locally

1. Start local Node-RED:
   - macOS and Linux: `runtime/nr start`
   - Windows: `.\runtime\nr.cmd start` (PowerShell) or `runtime\nr start` (cmd.exe)

   Local URLs:
   - Node-RED editor: `http://127.0.0.1:1880`
   - **Stand-in** touch panel: `http://127.0.0.1:1880/panel-standin/`
   - NetworkHD **Setup wizard**: `http://127.0.0.1:1880/setup-wizard/`

2. Open the workspace root in your AI coding agent and ask it to build or edit `sites/<site>/flows/<name>.json`. Example prompts:
   - "Build a flow in `sites/boardroom/flows/room.json` matching `sites/boardroom/panels/tp1.json` to switch inputs on an MX-0404-SCL and control volume on an APO-VX20-UCv2."
   - "Run `runtime/nr export`, then add button feedback on `BTN1-1` for our SW-640L-TX-W following `docs/style-guide.md`."
   - "Validate `sites/boardroom/flows/room.json` against `sites/boardroom/panels/tp1.json`, fix any issues, and list every device command with its API PDF source."

3. Validate the flow (must exit `0`):

```bash
python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json
```

   On Windows, replace `python3` with `py -3`.

4. Load manifests (when changed) and deploy locally:

```bash
runtime/nr panels sites/<site>
runtime/nr deploy sites/<site>/flows/<name>.json
```

5. Test in `/panel-standin/` or from the terminal (`runtime/nr press 1 BTN1-1` and `runtime/nr state`). If you edit flows in the Node-RED editor, run `runtime/nr export` so your agent works from the latest copy.

6. Without physical devices on the LAN, start an in-container simulator (`runtime/nr sim start <profile>`) and point the tab's `<PREFIX>_IP` env var at the printed `127.0.0.x` address. See [Device simulator](../palette/node-red-device-sim/README.md).

## Developer shortcuts (`just`)

Run `just` in the repository root to list every grouped recipe (`runtime`, `sim`, `panel`, `site`, `test`, `release`, `maintenance`). Common commands:

- `just dev-lock` starts Node-RED with `lock-demo` and a simulated NetworkHD controller.
- `just dev-e4` starts Node-RED with the `e4-boston` panels, simulators, and a sim-patched flow.
- `just sim-start` opens an interactive menu to start a simulator profile.
- `just sim-toggle cam-420 cam1 127.0.0.20` starts a simulator or stops it if running.
- `just validate sites/e4-boston/flows/e4-boston.json` validates a flow against its matching panel manifest.
- `just check` runs the container-free check suite (`tests/check.sh`) and installs missing npm test dependencies.

## Deploy to a SYN-CTL and push panels

### Flows (`runtime/nr synctl`)

With `sites/<site>/env.json` configured, you can inspect and deploy directly to a **SYN-CTL** through its Node-RED editor API (see [ADR 0016](adr/0016-agents-deploy-to-a-syn-ctl-through-node-red.md)):

```bash
runtime/nr synctl status <site>
runtime/nr synctl deploy <site> --new-project
runtime/nr synctl watch <site> --out bench.log
runtime/nr synctl rollback <site>
```

You can also import the validated JSON manually in the SYN-CTL Node-RED editor with **Import > Replace**.

### Touch panels (`runtime/nr panel`)

Panel designs live in `sites/<site>/panels/<panel>.panel.json` (see [ADR 0011](adr/0011-panel-source-is-truth.md) and [ADR 0017](adr/0017-agents-push-a-wtp-through-synergy-designer-by-file-path.md)):

```bash
runtime/nr panel build <site>
runtime/nr panel push <site>
```

Keep **Synergy Designer** running for `panel push`. When `nodeRed.host` is still the `192.0.2.1` placeholder, `panel build` writes a `.preview.wtp` for previewing in Designer and refuses to push.

## Limits

- `/panel-standin/` is a local stand-in, not a real SYN-TP10-B panel. Confirm final layout and behavior on hardware.
- Command pacing, timeouts, and timing changes cannot be verified locally. Test them on real WyreStorm devices.
- Device simulators model documented replies and selected field quirks, not hardware timing, and are reachable only inside the container.

## Maintainer packaging

- **Private workspace archive:** Run `runtime/nr vendor` so all six files in `vendor/assets.tsv` are present, then run `bash scripts/package.sh` to build `dist/node-red-portable-<version>.zip`. Keep the resulting zip private.
- **claude.ai skill package:** Run `bash scripts/package-skill.sh` to write `dist/wyrestorm-node-red-flows-skill-<short-sha>.zip` (bundles `skill-package/wyrestorm-node-red-flows/SKILL.md`, `docs/style-guide.md` as `reference/style-guide.md`, `hold-press.json`, `expect-confirm.json`, `watchdog.json`, `components/README.md`, and `tools/validate_flow.py`). In claude.ai, open **Settings > Capabilities > Skills**, upload the zip, and replace any prior `wyrestorm-node-red-flows` upload.
