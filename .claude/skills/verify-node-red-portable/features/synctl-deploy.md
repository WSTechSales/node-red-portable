# SYN-CTL Deploy (`runtime/nr synctl`)

## Sub-features
- Read-only: `synctl status <site>` (Node-RED version, project, live tabs vs the Site flow) and `synctl export <site>`.
- `synctl deploy <site>`: check.sh + validator, backup to `sites/<site>/backups/`, `POST /flows` against the revision just read, verify the live flows equal what was sent, then stage the active project's flow file and commit when Node-RED projects are on.
- Login: one `POST /api/v1/login` on the web interface, then `GET /api/v1/nodered/url` for the editor address and Node-RED token, then `POST /api/v1/logout` at the end.
- Guards: `--yes` unless `agentDeploy: true`; refuses foreign tabs unless `--force` or `--new-project`; one login attempt, never retried.
- `synctl rollback <site>`. Use `synctl deploy SITE --new-project [NAME]` to preserve the previous Project. Verify the new flow with `status`, run `synctl rollback SITE` and check the old tabs return and the created Project disappears. Use `synctl activate SITE PROJECT` to switch without deleting. Duplicate names and unknown switch targets exit 3.

## Offline (always)
```bash
python3 -m pytest -q tools/test_synctl.py      # or: uvx pytest -q tools/test_synctl.py
```
The fake in the test models the controller's web interface login and the Node-RED 4 admin API (`/flows` v2 with rev and 409, `/settings`, `/projects` on and off) and records every call.

## Local Node-RED (real API, no hardware)
Own container and port, no adminAuth, throwaway site folder with `flows/` and `panels/` copied from `sites/lock-demo/` and `env.json` `{"name":"lock-demo","agentDeploy":true,"nodeRed":{"host":"127.0.0.1","editorUrl":"http://127.0.0.1:<NR_PORT>"}}` (`editorUrl` skips the web login). Run `status`, `deploy --force`, `status` (expect "matches the live flows"), `rollback`, `status`.

With Projects enabled, create a Project in the editor first. Run these commands against the scratch site and check `GET /projects` and `backups/created-projects.json` after each step.

1. Run `deploy SITE --new-project one`, then `rollback SITE`. Only the original Project should remain active and the list should be empty.
2. Deploy to new Projects `two` and `three`. Run `prune SITE --dry-run` and expect only `two` in the preview with no changes. Run `prune SITE` and check that only `two` disappears.
3. Check that `delete-project SITE ORIGINAL` and `delete-project SITE three` both exit 3. Activate the original and delete `three` with `delete-project`. Expect exit 0 and an empty list.

## Live (Bench controller only)
Only against a site whose `env.json` sets `"agentDeploy": true` and holds a working web interface account.
```bash
runtime/nr synctl status lock-demo             # read-only first: version, project, live tabs, drift
runtime/nr synctl deploy lock-demo             # refuses foreign tabs; ask the user before --force
runtime/nr synctl status lock-demo             # expect "matches the live flows"
```
Observable end state: `DEPLOY OK`, exit 0, and `status` reports the Site flow matches. Exit 3 means nothing changed; exit 4 means write unverified (switch back with `activate` after project creation, use `rollback` for an in-place deploy).

## Gotchas
- Node-RED's own `/auth/token` rejects web interface accounts; only the web interface login works. A rejected login is final for that run (the web interface locks out); fix `env.json`, never retry with guesses.
- A SYN-CTL may normalize fields on deploy, which would show as exit 4 "live flows differ" although the deploy landed. Check the first real run for this.
- Project commits use the project's own flow file from `GET /projects/<name>` (`files.flow`), not a fixed `flows.json`.
