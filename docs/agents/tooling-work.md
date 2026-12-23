# Change the tooling, tests or docs

Read this before you change `runtime/`, `tools/`, `tests/`, `scripts/` or the docs.

## Rules
- `justfile`: a new command, script or simulator profile that people run gets a recipe. Update a recipe and its `# doc` comment when the command, its options or what it does for the user changes. A change inside a script that is run the same way needs no `justfile` edit.
- Windows CLI parity: `runtime/nr.ps1` covers the core local loop, `vendor`, `panel`, and `synctl`. Day-one onboarding commands (`setup`, `update`, `uninstall`, `site new`, `report`) are bash-first in `runtime/nr` until a Windows user needs them.
- System requirements: when adding or changing any host tool, runtime, or dependency, update the **System requirements** section in `README.md`.
- `touch-ctl-cli`: never modify or patch it; it comes from WyreStorm engineering. Work around its behaviour in our tools (ADR 0017) and hand CLI bugs to the user to raise with engineering.

## Folder map
~~~
AGENTS.md                         rules for every agent (this file)
docs/agents/                      rules for one kind of task; AGENTS.md says when to read each
docs/skills/                      lessons from past work, one file per topic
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
