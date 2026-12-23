# Run and test a flow locally

1. Start the local Node-RED container:
   - bash: `runtime/nr start`
   - Windows: `.\runtime\nr.cmd start` (PowerShell) or `runtime\nr start` (cmd.exe). Other `nr` commands below follow the same pattern.
   -> Editor: `http://127.0.0.1:1880`
   -> Stand-in control page: `http://127.0.0.1:1880/panel-standin/`
   - Any second container (tests, live checks, parallel agents) sets its own `NR_CONTAINER` and `NR_PORT` and gets its own data folder (`runtime/data-<NR_CONTAINER>/`). Deploy to the main `node-red-portable` container only when the user asks.
2. Write or edit the flow in `sites/<site>/flows/<name>.json`.
3. Validate the flow (must exit 0):
   - bash: `python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json [--base <previous export>]`
   - Windows: `py -3 tools\validate_flow.py sites\<site>\flows\<name>.json --panel sites\<site>\panels\<panel>.json [--base <previous export>]`
4. Load the site's panel manifests into the stand-in (only when manifests changed):
   - bash: `runtime/nr panels sites/<site>`
   - Windows: `.\runtime\nr.cmd panels sites\<site>`
5. Deploy to the local container (full deploy replaces all flows):
   - bash: `runtime/nr deploy sites/<site>/flows/<name>.json`
   - Windows: `.\runtime\nr.cmd deploy sites\<site>\flows\<name>.json`
   - After a redeploy, clear old panel feedback with `runtime/nr reset`.
6. Test buttons and read results:
   - Use `/panel-standin/` or send a press (Push, then Release after `holdMs`, default 100):
     `runtime/nr press 1 BTN1-1` (Windows: `.\runtime\nr.cmd press 1 BTN1-1`). Sliders: `runtime/nr event 1 <path> Slide 65`.
   - Read panel button states and `lastPage`:
     `runtime/nr state` (Windows: `.\runtime\nr.cmd state`)
   - Check the Node-RED debug sidebar.
7. Devices: the container reaches LAN devices by outbound TCP using each device tab's `<PREFIX>_IP` env var. Without hardware, start an in-container simulator (`runtime/nr sim start <profile>`), set `<PREFIX>_IP` to the printed `127.0.0.x` address (real port unchanged), and inspect state/traffic with `runtime/nr sim show <name>` (see `palette/node-red-device-sim/README.md`).
8. When the user edits in the editor, export first and work from that export:
   - bash: `runtime/nr export`
   - Windows: `runtime\nr export`
