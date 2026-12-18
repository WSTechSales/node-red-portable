# Feature Map — node-red-portable

User-facing features covered by `verify-node-red-portable`:

| Feature | File | Summary |
| --- | --- | --- |
| Flow validation & deploy | [flow-validation-and-deploy.md](flow-validation-and-deploy.md) | Static validation with `validate_flow.py`, local deploy via `runtime/nr deploy`, and `runtime/nr export` |
| Stand-in touch panel | [panel-standin-interaction.md](panel-standin-interaction.md) | Loading panel manifests, triggering `press` / `event`, and verifying feedback in `runtime/nr state` |
| Device simulator loop | [device-simulator-loop.md](device-simulator-loop.md) | Running in-container device simulators (`runtime/nr sim`) and verifying command/reply state |
| Isolated E2E suite | [isolated-e2e-suite.md](isolated-e2e-suite.md) | Full automated `tests/verify.sh` run with evidence archiving |
| Setup wizard | [setup-wizard.md](setup-wizard.md) | `/setup-wizard/` probe, generate and deploy of the stored NHD driver against the `nhd-ctl` simulator (ADR 0014) |
| SYN-CTL deploy | [synctl-deploy.md](synctl-deploy.md) | `runtime/nr synctl` status, export, deploy, rollback and activate against a real SYN-CTL (ADR 0016); offline against the fake API in `tools/test_synctl.py` |
| Driver tests and panel build | [driver-tests-and-panel-build.md](driver-tests-and-panel-build.md) | `just driver-test <driver>` and `runtime/nr panel build <site>` producing `.preview.wtp` for the placeholder SYN-CTL address |

The lock screen component is a scenario inside the stand-in touch panel feature, not its own file.

## Coverage record

Last synced 2026-12-17 (grill Q6); lock screen rows re-synced 2026-12-18 for 2.0.0 (no evidence archived). Every scenario ran in its own `NR_CONTAINER`/`NR_PORT`; the shared `node-red-portable` container on 1880 was not touched. Evidence from that run is in `tests/evidence/verify-skill-sync-20261217/` (gitignored).

| Feature | Scenario | Container / port | Result |
| --- | --- | --- | --- |
| Setup wizard | probe, generate, deploy against `nhd-ctl` sim | `nrp-verify-wizard` / 18901 | probe 2 in, 2 out, 1 usb; deploy `upsert`, kept `Keep me` tab; deployed flow polled the sim |
| Driver tests | `just driver-test nhd-ctl` | `nrp-verify-driver` / 18902 | `DRIVER TEST PASS: nhd-ctl` |
| Panel build | `runtime/nr panel build` with placeholder host | none | `lock-screen.preview.wtp` written, placeholder warning, no `.wtp` |
| Stand-in, lock screen 2.0.0 | example: auto-submit, Delete tap/hold, Back, Relock, strikes, lockout and expiry, idle clear, two keypads | `nrp-verify-lock2` / 18904 | all as expected (re-synced 2026-12-18, grill Q7) |
| SYN-CTL deploy, live | `synctl status`, `deploy`, `status` on the bench SYN-CTL-FL10 (example IP 192.0.2.12, project `lock-demo`) | none (real controller) | 0 live nodes, then DEPLOY OK 395 nodes committed; "matches the live flows"; port 8899 open; `global.nhd.online` true, no problems (2026-12-18) |
| Panel push, live | `runtime/nr panel push lock-demo` to the bench SYN-TP10-B (example IP 192.0.2.13) through Synergy Designer in Bottles | none (real panel) | `Pushed lock-demo.wtp`; panel log: file received, copied to cache, reloaded, logged in to the SYN-CTL (example 192.0.2.12:8899); a Routing press and a wrong PIN round-tripped through the flow (2026-12-18) |
| SYN-CTL new project, live | `synctl deploy lock-demo --new-project`, `activate lock-demo lock-demo`, `status` | none (real controller) | DEPLOY OK 395 nodes committed in `lock-demo-20261218-102032`; switched back, "matches the live flows"; panel presses still reached the flow (2026-12-18) |
| SYN-CTL project cleanup, live | `prune --dry-run`, `delete-project` on the leftover `lock-demo-20261218-102032`; then `deploy --new-project`, `rollback`, `status` | none (real controller) | would delete, then deleted; DEPLOY OK 395 nodes in `lock-demo-20261218-103433`, rollback switched to `lock-demo` and deleted it; "matches the live flows", created list empty (2026-12-18) |
| Stand-in, lock-demo Site | Back, unlock, Relock, lockout | `nrp-verify-lock2` / 18904 | P1, P3, P1, `Too many tries, wait 30 s` on P1 |

Not re-run this pass: flow validation and deploy, the device simulator loop for other profiles, and the isolated E2E suite (`tests/verify.sh`).
