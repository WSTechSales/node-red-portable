# SYN-CTL Deploy (`runtime/nr synctl`)

## Sub-features
- Read-only: `synctl status <site>` (runtime, projects, live tabs vs the Site flow) and `synctl export <site>`.
- `synctl deploy <site>`: check.sh + validator, backup to `sites/<site>/backups/`, deploy, verify (runtime, node count, new ERROR logs), git stage + commit in the SYN-CTL project.
- Guards: `--yes` unless `agentDeploy: true`; refuses a project with foreign tabs unless `--new-project [NAME]` or `--force`; never calls `/auth/token`.
- `synctl rollback <site>` and `synctl activate <site> <project>`.

## Offline (always)
```bash
python3 -m pytest -q tools/test_synctl.py      # or: uvx pytest -q tools/test_synctl.py
```
The fake API in the test serves the documented `/api/v1` shapes (vendor `syn-ctl-platform/references/syn-ctl-public-api.md`) and records every call.

## Live (Bench controller only)
Only against a site whose `env.json` sets `"agentDeploy": true` and holds a real `apiKey`.
```bash
runtime/nr synctl status lock-demo             # read-only first: project, live tabs, drift
runtime/nr synctl deploy lock-demo             # or --new-project when status lists foreign tabs
runtime/nr synctl status lock-demo             # expect "matches the live flows"
```
Observable end state: `DEPLOY OK`, exit 0, a new commit in the project's history, and `status` reports the Site flow matches. Exit 3 means nothing changed; exit 4 means deployed but unverified (run `synctl rollback`).

## Gotchas
- `nodeRed.tls`/`port` must match what the controller serves; `.110` answers only on port 80 (`tls: false`).
- A 401 is a wrong key. Do not retry with other logins; `/auth/token` locks the REST API for about ten minutes.
- The ERROR-log check compares totals before and after; a log the controller writes for another reason in that window also fails it.
