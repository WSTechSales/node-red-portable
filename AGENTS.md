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

## Read before you start

The files below are part of these rules. Read each one that matches your task, in full, before you act.

| If you will | Read |
|---|---|
| build, change or review a flow, driver, component or panel | [flow-work.md](docs/agents/flow-work.md) |
| run, press or simulate anything in the local container | [local-loop.md](docs/agents/local-loop.md) |
| design, build, import or push a `.wtp` panel | [panel-design.md](docs/agents/panel-design.md) |
| run any `runtime/nr synctl` command | [synctl-deploy.md](docs/agents/synctl-deploy.md) |
| change `runtime/`, `tools/`, `tests/`, `scripts/` or docs, or find your way around | [tooling-work.md](docs/agents/tooling-work.md) |
| work on something a past agent already learned about | the matching file in `docs/skills/` |

## Rules for every task
- When workspace tooling (runtime/nr, tests, validators, setup) fails in a way you cannot fix within the user’s request, run `runtime/nr report "<what failed>"` and tell the user.
- Device commands: send only commands from an official API PDF in `api/` or documents the user supplied. Never guess one.
- Scope: a Control driver, Component or the Reference site takes a new feature only when its README `## Scope` lists it under **In**. Anything else needs Ryan's scope decision first, recorded in that Scope section or an ADR (ADR 0024).
- Bench tag: `main` is not proof that a flow works on hardware. The newest `bench-YYYY-MM-DD` tag is. Until the first one, lock-demo, the NHD driver and the NHD panel components take only bug fixes. After it, a site with more than three open bench tests gets no new features (ADR 0027).
- Item size: one queue item changes one driver, component or site. Commit regenerated JSON separately (ADR 0027).
- Validation: `tools/validate_flow.py` must exit 0 before delivering.
- Checks: run `tests/check.sh` before delivering; it must print `CHECK PASS`. Repository maintainers who commit changes enable the pre-commit hook once with `git config core.hooksPath .githooks`. The hook runs `tests/check.sh --staged`.
- Live hardware: delegated workers (subagents, Orca workers) test against fakes, simulators or a scratch container only. Only the agent talking with the user runs anything against a real SYN-CTL, touch panel or device.
- Panel ADB: use a touch panel's ADB only to diagnose a **Bench controller** panel, with a key the user gives in the conversation. Never write the key to a file, and never build repo tooling on ADB.
- Secrets: no secrets in files. Put device IPs in tab env vars only. Exception: a **Lock screen** PIN is an access code and lives in a tab env var (`LOCK<n>_PIN`), so it travels with the flow file.
- Decisions: use the terms in `GLOSSARY.md` and follow `docs/adr/`.
- Maintenance grilling: if the `grill-maintenance` skill is installed, run `just grill-due` at the start of a session that lands work on `main` and after each merge. When it says DUE, follow the skill. The cadence lives in `.grilling/config.json` and can be changed with `just grill-every <n>`. If the skill is absent, silently skip this maintenance workflow.
- Tests: fix the code, not the test. Never delete, skip or loosen a test to make a change pass. If a test is wrong, say why in the commit and add one that checks the right behavior.
- Deploy and push: only to a **Bench controller** (`"agentDeploy": true` in that site's `env.json`). Every other site needs the user's explicit request in this conversation. Never set `agentDeploy` yourself.

## What needs the user
Hand these back to the user:
- Any step requiring real hardware (real-device tests, pacing/timing verification, undocumented command tests).
- Deploying to a SYN-CTL that is not a **Bench controller**, unless they asked for it in this conversation (see `docs/agents/synctl-deploy.md`).
- A SYN-CTL web interface account for `env.json` (created under Access Control), and deciding whether a site is a Bench controller.
- Pushing a `.wtp` to a real panel, unless the site is a **Bench controller** (see `docs/agents/panel-design.md`, step 5).
- The SYN-CTL address for `env.json` when it was not given; then run `runtime/nr panel build <site>` to turn the `.preview.wtp` into the pushable `.wtp`.
- Installing the vendor plugin or `touch-ctl-cli` on the host itself (the `runtime/nr vendor` route needs no install).

Write a lesson for the next agent in `docs/skills/`, not here. This file holds only what every task needs.
