# Agents deploy Site flows to a SYN-CTL through its REST API, with a per-site opt-in

`runtime/nr synctl` (`tools/synctl.py`) deploys a **Site flow** to a real **SYN-CTL** through the controller's own REST API (`/api/v1`, `Authorization: Bearer <apiKey>` from the gitignored `env.json`). Every deploy runs `tests/check.sh` and the validator, saves the live flows to `sites/<site>/backups/`, deploys, checks that the runtime is running, the live node count matches and no new ERROR logs appeared, then stages and commits `flows.json` in the SYN-CTL **Project** so a restart cannot revert it. A deploy replaces the whole project, so when the live project has tabs that are not in the Site flow the tool sends nothing until the user picks `--new-project` (a new project, leaving the old one untouched and switchable with `synctl activate`) or `--force` (replace, restorable with `synctl rollback`). An agent may deploy on its own only to a **Bench controller**, a site whose `env.json` sets `"agentDeploy": true`; every other site needs the user's explicit request in the conversation, passed as `--yes`. The tool never calls `/auth/token`, because one call locks every SYN-CTL REST API for about ten minutes.

This replaces handing every SYN-CTL deploy back to the user: an agent can now close the loop from flow edit to real hardware on a bench controller, while a room in use still only changes when the user says so.

## Considered Options

- **Keep deploys with the user (Import > Replace):** the previous rule; dropped for bench controllers because every hardware test waited on a manual import.
- **The vendor plugin's `flow-deploy` skill as written:** its REST calls are the same, but it belongs to the plugin route that generates `telnet-session` flows ([0010](0010-vendor-skills-read-by-path.md)) and leaves backup, merge and commit as loose curl steps. One tool with tests makes the safety steps unskippable.
- **Stock Node-RED `POST /flows`:** the SYN-CTL does not accept it for its projects, and it skips the project commit.
- **Merging into the live project's other tabs:** not offered, because a Site flow is a single importable file and merging would bring IDs and config nodes the validator never saw.
