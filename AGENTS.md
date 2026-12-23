# Agent Instructions

## What this workspace is
This workspace builds and edits Node-RED control flows for WyreStorm AV systems.
- Production target: a WyreStorm SYN-CTL controller running Node-RED with WyreStorm touch panel nodes (`ui command` and `ui feedback`), driving a SYN-TP10-B Synergy touch panel.
- Local development: a Node-RED 4.0.9 container with a stand-in palette (`palette/node-red-panel-standin/`) providing the same two node types so flows move to the controller unchanged.

## Proof and release

This project holds two kinds of work. Decide which one a change is by what it can alter on the controller or the panel.

| | Flows, drivers, components, panels | Tooling (`runtime/nr`, `tools/`, tests, docs) |
|---|---|---|
| What proves a change | `just check` and the **Simulator**, then the bench session | `just check`, on each platform the change touches |
| What counts as a release | a **Bench tag** (ADR 0027) | the merge to `main` |
| What only the maintainer does | press the panel on the bench, judge look and feel | test Windows and macOS on a real machine |

A tooling change that alters a generated flow or panel, or what a deploy sends, counts as flow work.

## Before any flow work
1. Read `docs/style-guide.md` in full.
2. Read `skills/node-red-flows/SKILL.md` for the build and edit procedure.
3. If editing an existing flow, get the latest export (`runtime/nr export`) and work from that file, never an older copy.
4. Open the official device API PDF in `api/` (or the user-supplied API document) for every device in the flow.

## Folder map
~~~
AGENTS.md                         rules for every agent (this file)
CLAUDE.md / GEMINI.md             agent-specific entry files and notes
README.md                         human overview and quick start
docs/style-guide.md               Node-RED AV Control Flow Style Guide (v4)
skills/node-red-flows/SKILL.md    flow build and edit procedure
api/                              official device API PDFs
runtime/                          nr / nr.ps1 / nr.cmd, Containerfile, settings.js; runtime/data/ and runtime/data-<NR_CONTAINER>/ (gitignored)
palette/node-red-panel-standin/   stand-in ui command / ui feedback nodes + /panel-standin/ page
palette/node-red-device-sim/      in-container TCP device simulator plugin and profiles
palette/node-red-setup-wizard/    /setup-wizard/ page: probe an NHD-CTL, set the tab env vars and deploy the stored NHD driver tab (no group sizing; that is generate.py)
tools/validate_flow.py            flow validator (stdlib Python)
drivers/                          reusable Control drivers sorted by product category (<category>/<model>/)
sites/_template/                  copy to sites/<site-name>/ per job (flows/, panels/, notes.md); replace its README and delete panels/example-panel.json in the copy
Brewfile                          Homebrew packages installed by `runtime/nr setup` on macOS
vendor/                           `assets.tsv` (SHA-256 manifest for private `WSTechSales/node-red-portable-vendor` release v1); fetched zips/PDFs/dmg and `vendor/unpacked/` are gitignored and managed by `runtime/nr vendor`
scripts/package.sh                builds dist/node-red-portable-<version>.zip
GLOSSARY.md / docs/adr/           project terms and architecture decisions (from grilling sessions)
.grilling/config.json             grill cadence (every N PRs on main) and the last session's commit
~~~

## Hard rules
- When workspace tooling (runtime/nr, tests, validators, setup) fails in a way you cannot fix within the user’s request, run `runtime/nr report "<what failed>"` and tell the user.
- Commands: use only commands from an official API PDF in `api/` (or user-supplied docs). Test any undocumented command with `<PREFIX> raw replies` on first and record it in the style guide's quirks table.
- Nodes: core Node-RED nodes only on tabs; no `function` nodes on tabs. `function` nodes are allowed only inside reusable component subflows in `components/`. Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui` and `nhd-videowall-ui`. Touch panel `ui command` and `ui feedback` are the panel exception.
- Connections: one `tcp request` node per device in the whole workspace. Put the address only in the tab env var `<PREFIX>_IP` (or `<PREFIX>_URL`). Never put an IP in a node.
- State: derive state only from device replies. Keep one `global.<prefix>` object per device.
- Layout: put every node in a group, start every group with a comment node, and follow the guide's colors.
- Edits: edit incrementally from the latest export. Keep existing node IDs, give new nodes a fresh ID prefix, and move nothing unasked.
- Driver tabs in sites: a generated driver tab in a site is regenerated from its driver, never hand-edited. A fix found in a hand-built device tab is ported to its Control driver and that driver's test in the same work (ADR 0023).
- Scope: a Control driver, Component or the Reference site takes a new feature only when its README `## Scope` lists it under **In**. Anything else needs Ryan's scope decision first, recorded in that Scope section or an ADR (ADR 0024).
- Bench tag: `main` is not proof that a flow works on hardware. The newest `bench-YYYY-MM-DD` tag is. Until the first one, lock-demo, the NHD driver and the NHD panel components take only bug fixes. After it, a site with more than three open bench tests gets no new features (ADR 0027).
- Item size: one queue item changes one driver, component or site. Commit regenerated JSON separately (ADR 0027).
- Touch panel: `tpId` must be a string (e.g., `"1"`). `buttonType` must be `"Button"` or `"Slider"`. Feedback `msg.payload` must be an object carrying every field the button shows (replace semantics). `status` must be one of that button's status IDs. `ui command` and `ui feedback` for a button share `tpId` + `path`, matching the panel file exactly. On new panel designs, give every button a unique non-empty Component ID (`button.path`) so the SYN-TP10-B does not draw a highlighted outline (ADR 0019).
- Reboot on a panel: put every reboot control behind a **Lock screen** (ADR 0025).
- Validation: `tools/validate_flow.py` must exit 0 before delivering.
- Checks: run `tests/check.sh` before delivering; it must print `CHECK PASS`. Repository maintainers who commit changes enable the pre-commit hook once with `git config core.hooksPath .githooks`. The hook runs `tests/check.sh --staged`.
- `justfile`: when adding or changing simulator profiles, scripts, `runtime/nr` commands or test commands, update the matching `justfile` recipe and its `# doc` comment.
- Windows CLI parity: `runtime/nr.ps1` covers the core local loop, `vendor`, `panel`, and `synctl`. Day-one onboarding commands (`setup`, `update`, `uninstall`, `site new`, `report`) are bash-first in `runtime/nr` until a Windows user needs them.
- System requirements: when adding or changing any host tool, runtime, or dependency, update the **System requirements** section in `README.md`.
- `touch-ctl-cli`: never modify or patch it; it comes from WyreStorm engineering. Work around its behaviour in our tools (ADR 0017) and hand CLI bugs to the user to raise with engineering.
- Live hardware: delegated workers (subagents, Orca workers) test against fakes, simulators or a scratch container only. Only the agent talking with the user runs anything against a real SYN-CTL, touch panel or device.
- Panel ADB: use a touch panel's ADB only to diagnose a **Bench controller** panel, with a key the user gives in the conversation. Never write the key to a file, and never build repo tooling on ADB.
- Secrets: no secrets in files. Put device IPs in tab env vars only. Exception: a **Lock screen** PIN is an access code and lives in a tab env var (`LOCK<n>_PIN`), so it travels with the flow file.
- Decisions: use the terms in `GLOSSARY.md` and follow `docs/adr/`.
- Maintenance grilling: if the `grill-maintenance` skill is installed, run `just grill-due` at the start of a session that lands work on `main` and after each merge. When it says DUE, follow the skill. The cadence lives in `.grilling/config.json` and can be changed with `just grill-every <n>`. If the skill is absent, silently skip this maintenance workflow.

## Precedence
When sources disagree, follow this order:
1. A quirk confirmed on real hardware and recorded in the style guide's quirks table -> wins over the API or vendor documentation for that device, SYN-CTL or touch panel behavior. A quirk not yet confirmed on hardware does not override the API.
2. Official device API document -> wins over everything below for command strings and reply formats.
3. `docs/style-guide.md` -> governs flow structure, device connections (core `tcp request`, one per device, address in tab env var), queueing/pacing, parsing, state, polling, layout, and naming.
4. Vendor plugin skills (`vendor/wyrestorm-syn-ctl-1.9.3.zip`, read by path per "Panel design (.wtp)") -> govern touch panel design (`.wtp` files, styles, layouts) and `touch-ctl-cli`. Plugin flow-generation rules that conflict with the guide (`telnet-session`/`telnet in`/`telnet out`, global `cmd_queue` 0.1 s drain, function-node reply parsing, generate-from-scratch, band layout) do NOT apply here; use `docs/style-guide.md` instead.
5. Plugin hook rule -> never install or load the vendor plugin (no `claude plugin install`, no `agy plugin install`, no `--plugin-dir`), so its SessionStart hook never runs.

## The local loop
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

## Panel design (.wtp)
One route for every agent (Claude Code, Antigravity, Codex). The plugin is read by path, never installed.
1. Run `runtime/nr vendor` (Windows: `.\runtime\nr.cmd vendor`; or `just vendor`). It unpacks the plugin and this host's `touch-ctl-cli` into gitignored `vendor/unpacked/` and prints both paths. It verifies vendor/assets.tsv on each run and fetches missing or changed files from the private WSTechSales/node-red-portable-vendor release v1 (requires gh auth login and read access).
2. Set `WYRESTORM_PLUGIN_ROOT` to the printed plugin path (the command prints the line to use). Plugin scripts find their root through `scripts/plugin-root.sh`, which honours it. Call `touch-ctl-cli` by its printed path.
3. Read these plugin skills by path, `$WYRESTORM_PLUGIN_ROOT/skills/<name>/SKILL.md`: `using-wyrestorm-syn-ctl`, `setup` (env.json), `panel-design-workflow`, `panel-design`, `panel-config`. Open `syn-ctl-platform` only for reference data one of them points to.
4. The plugin's `panel-sync`, `flow-mapping`, `flow-deploy` and `manifest` skills do NOT apply here. They generate `telnet-session` flows that conflict with the style guide. Deploy to a SYN-CTL only with `runtime/nr synctl` (see "Deploying to a SYN-CTL").
5. Pushing a `.wtp` to a real panel stays with the user, except for a **Bench controller** site (`"agentDeploy": true` in `env.json`), where agents run `runtime/nr panel push <site> [--panel NAME]` (Windows: `.\runtime\nr.cmd panel push <site>`). It sends the built `.wtp` through Synergy Designer to `devices.touch-panel.host`, so Synergy Designer must be running; what Designer has open is left alone. Designer opens the file by path, so the push first copies it into a folder Designer can read (Bottles flatpak on Linux: `~/.var/app/com.usebottles.bottles/data/node-red-portable/`; elsewhere set `TOUCH_DESIGNER_DIR` if Designer can't see the repo). It refuses a `.preview.wtp`, a missing or stale `.wtp` (run `panel build` first) and a placeholder panel address; any other site needs the user's explicit request, passed as `--yes`.

## Panel source and manifests
New panel designs use `assets/panel-backgrounds/wyrestorm-dark.jpg` as the project background.
The committed **Panel source** `sites/<site>/panels/<panel>.panel.json` is the decrypted `.wtp` JSON with `device.ip`, `device.username` and `device.password` set to `""`. Everything else is verbatim. Never commit a `.wtp`, `sample-design/` or `sites/<site>/env.json`; the real SYN-CTL address and login live in the gitignored `env.json` (copy `sites/_template/env.example.json`).
- `runtime/nr panel build <site>` (needs `runtime/nr vendor`): injects `env.json`, runs the plugin's `validate-wtp.py`, encrypts each `*.panel.json` to a gitignored `panels/<panel>.wtp`, and regenerates the manifest. When the SYN-CTL address is unknown, leave `nodeRed.host` at the template's `192.0.2.1` placeholder (a documentation-only address): the build then writes `panels/<panel>.preview.wtp` for Synergy Designer preview and warns. Deliver the preview, never invent an address, and list the missing SYN-CTL IP under "What needs the user". Windows: `.\runtime\nr.cmd panel build <site>`.
- `runtime/nr panel import <file.wtp> <site>` (needs `runtime/nr vendor`): decrypts, blanks the three fields, writes `<panel>.panel.json`, and regenerates the manifest.
- Edit the panel source (or re-import a redesigned `.wtp`), never the manifest. `tests/check.sh` fails on a manifest that differs from its panel source and on a panel source with a non-blank `device.ip`, `device.username` or `device.password`, or a password anywhere else (for example on a trigger; `build` cannot restore it, so `import` refuses it too).

The manifest `sites/<site>/panels/<panel>.json` is generated by `tools/panel_source.py` from the panel source. Write one by hand only for a flow-first job with no panel source yet. `validate_flow.py --panel` and the stand-in status check use it:
~~~json
{"tpId":"1","buttons":{"BTN1-1":{"type":"Button","statuses":[1,2]},"VOL":{"type":"Slider","statuses":[1]}}}
~~~

## Deploying to a SYN-CTL
`runtime/nr synctl` (`tools/synctl.py`, ADR 0016) talks to the Node-RED editor of the real SYN-CTL named in the gitignored `sites/<site>/env.json`. `nodeRed.host`, `tls`, `username` and `password` are a **web interface** account; the tool signs in there once and gets the editor's address and token from the controller. Windows: `.\runtime\nr.cmd synctl ...` (it skips `tests/check.sh`, which is Bash-only; the validator still runs).
- `synctl status <site>` and `synctl export <site>` are read-only; use them freely.
- `synctl deploy <site>` runs `tests/check.sh` and the validator on the committed flow, applies `env.json`'s top-level `tabEnv` overrides (any `<PREFIX>_IP`, `<PREFIX>_URL`, or other tab env var name; see ADR 0020) to an in-memory copy, refuses with exit 3 if an override names an unknown tab env var or any `<PREFIX>_IP` / `<PREFIX>_URL` remains empty or on a `192.0.2.x` / `NOT-SET` placeholder, validates the patched copy, backs up the live flows to `sites/<site>/backups/` (gitignored), deploys the patched copy against the revision it read, checks the live flows equal what was sent, and commits in the active Node-RED project when projects are on. The committed flow file is never modified. It exits 0 only when every check passed (3 = refused, nothing changed; 4 = write sent but unverified, so report it and offer the appropriate undo command).
- **When an agent may deploy:** only to a **Bench controller** (`"agentDeploy": true` in that site's `env.json`) without asking. Every other site needs the user's explicit "deploy it" in this conversation, passed as `--yes`. Never set `agentDeploy` yourself.
- When the controller has tabs that are not in the Site flow, an in-place deploy refuses. Offer `--new-project` to replace nothing. Ask the user before passing `--force` (replace; undo with `synctl rollback`) or running `synctl export` first.
- `synctl deploy <site> --new-project [NAME]` keeps the active Project intact and starts a new one (default `<site>-YYYYMMDD-HHMMSS`). It requires an active Project, refuses existing names and accepts unrelated tabs without `--force`. Running flows stop during the switch. Use `synctl rollback <site>` to switch back, verify the previous Project is active and delete the new one. After an in-place deploy, rollback restores the flow backup.
- `synctl delete-project <site> <name>` removes one inactive Project created by synctl. `synctl prune <site> --dry-run` previews all such Projects without `--yes` or changes. Omit `--dry-run` to delete them and forget missing names. Both commands use the gitignored list in `sites/<site>/backups/created-projects.json`. Pruning may remove the previous Project needed for rollback.
- `synctl activate <site> <project>` switches to an existing Project, clears runtime context on switch and verifies the active name. All Project writes follow the same Bench controller or explicit `--yes` rule.
- `synctl watch <site> --out FILE [--node NAME | --all] [--duration SECS]` turns `DEBUG_RAW` on in the live flows via the tab env override (ADR 0020) for the session only, subscribes to `/comms` `debug`, writes timestamped lines from `NHD raw replies` (or `--node`/`--all`) to `FILE` (a new file; it refuses one that exists, and exits 130 with no file when Ctrl-C lands before recording starts), and restores and verifies the previous flows on exit (including Ctrl-C) without creating project commits. It writes a `pre-watch` backup and follows the same Bench controller or explicit `--yes` rule.
- A rejected login means the web interface username or password is wrong. Ask the user; never retry or try other credentials (the web interface locks out repeated failures). Use a dedicated web interface account for agents, not the owner's.

## Delivering
Always include:
- The full flow JSON file ready for Import > Replace on the SYN-CTL.
- A summary of changes.
- The new ID prefix used for any new nodes.
- Every device command the flow sends with its source (API document + section); also write this table into `sites/<site>/notes.md` under "Commands" so it outlives the chat.
- Assumptions to confirm on real hardware (including pacing/timing).
- Anything noticed in the flow or workspace that was not changed. Always include this item; if there is nothing, write "Nothing else noticed."

## What needs the user
Hand these back to the user:
- Any step requiring real hardware (real-device tests, pacing/timing verification, undocumented command tests).
- Deploying to a SYN-CTL that is not a **Bench controller**, unless they asked for it in this conversation (see "Deploying to a SYN-CTL").
- A SYN-CTL web interface account for `env.json` (created under Access Control), and deciding whether a site is a Bench controller.
- Pushing a `.wtp` to a real panel, unless the site is a **Bench controller** (see "Panel design (.wtp)" step 5).
- The SYN-CTL address for `env.json` when it was not given; then run `runtime/nr panel build <site>` to turn the `.preview.wtp` into the pushable `.wtp`.
- Installing the vendor plugin or `touch-ctl-cli` on the host itself (the `runtime/nr vendor` route needs no install).
