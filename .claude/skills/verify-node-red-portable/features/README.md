# Feature Map — node-red-portable

User-facing features covered by `verify-node-red-portable`:

| Feature | File | Summary |
| --- | --- | --- |
| Flow validation & deploy | [flow-validation-and-deploy.md](flow-validation-and-deploy.md) | Static validation with `validate_flow.py`, local deploy via `runtime/nr deploy`, and `runtime/nr export` |
| Stand-in touch panel | [panel-standin-interaction.md](panel-standin-interaction.md) | Loading panel manifests, triggering `press` / `event`, and verifying feedback in `runtime/nr state` |
| Device simulator loop | [device-simulator-loop.md](device-simulator-loop.md) | Running in-container device simulators (`runtime/nr sim`) and verifying command/reply state |
| Isolated E2E suite | [isolated-e2e-suite.md](isolated-e2e-suite.md) | Full automated `tests/verify.sh` run with evidence archiving |
