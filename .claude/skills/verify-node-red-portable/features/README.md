# Feature Map — node-red-portable

User-facing features covered by `verify-node-red-portable`:

| Feature | File | Summary |
| --- | --- | --- |
| Flow validation & deploy | [flow-validation-and-deploy.md](flow-validation-and-deploy.md) | Static validation with `validate_flow.py`, local deploy via `runtime/nr deploy`, and `runtime/nr export` |
| Stand-in touch panel | [panel-standin-interaction.md](panel-standin-interaction.md) | Loading panel manifests, triggering `press` / `event`, and verifying feedback in `runtime/nr state` |
| Device simulator loop | [device-simulator-loop.md](device-simulator-loop.md) | Running in-container device simulators (`runtime/nr sim`) and verifying command/reply state |
| Isolated E2E suite | [isolated-e2e-suite.md](isolated-e2e-suite.md) | Full automated `tests/verify.sh` run with evidence archiving |
| Setup wizard | [setup-wizard.md](setup-wizard.md) | `/setup-wizard/` probe, generate and deploy of the stored NHD driver against the `nhd-ctl` simulator (ADR 0014) |
| Driver tests and panel build | [driver-tests-and-panel-build.md](driver-tests-and-panel-build.md) | `just driver-test <driver>` and `runtime/nr panel build <site>` producing `.preview.wtp` for the placeholder SYN-CTL address |

The lock screen component is a scenario inside the stand-in touch panel feature, not its own file.

## Coverage record

Last synced 2026-12-17 (grill Q6). Every scenario ran in its own `NR_CONTAINER`/`NR_PORT`; the shared `node-red-portable` container on 1880 was not touched. Evidence from that run is in `tests/evidence/verify-skill-sync-20261217/` (gitignored).

| Feature | Scenario | Container / port | Result |
| --- | --- | --- | --- |
| Setup wizard | probe, generate, deploy against `nhd-ctl` sim | `nrp-verify-wizard` / 18901 | probe 2 in, 2 out, 1 usb; deploy `upsert`, kept `Keep me` tab; deployed flow polled the sim |
| Driver tests | `just driver-test nhd-ctl` | `nrp-verify-driver` / 18902 | `DRIVER TEST PASS: nhd-ctl` |
| Panel build | `runtime/nr panel build` with placeholder host | none | `lock-screen.preview.wtp` written, placeholder warning, no `.wtp` |
| Stand-in, lock screen | correct PIN, three wrong, two keypads | `nrp-verify-lock` / 18903 | P4; `Wrong PIN, 2 left`, `1 left`, then P1; Room 2 opened P5 while Room 1 kept `••` |

Not re-run this pass: flow validation and deploy, the device simulator loop for other profiles, and the isolated E2E suite (`tests/verify.sh`).
