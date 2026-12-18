# Agents deploy Site flows to a SYN-CTL through its Node-RED admin API, with a per-site opt-in

`runtime/nr synctl` (`tools/synctl.py`) deploys a **Site flow** to a real **SYN-CTL** through the stock Node-RED admin API the controller runs at `https://<host>:1880`. It signs in the way the controller's web interface does: one `POST /api/v1/login` with a web interface account from the gitignored `env.json`, then `GET /api/v1/nodered/url`, which returns the editor address with a Node-RED access token, and it logs out when done. A rejected login stops the run without retrying, because the web interface locks out repeated failures. Every deploy runs `tests/check.sh` and the validator, saves the live flows to `sites/<site>/backups/`, and deploys against the flow revision it just read, so a deploy made in the editor in between is refused instead of overwritten. It then checks that the live flows equal what was sent before it commits anything. When the Node-RED projects feature is on, it stages the active **Project**'s own flow file and commits it. An in-place deploy replaces every tab, so when the controller has tabs that are not in the Site flow the tool sends nothing until the user passes `--force` (undone with `synctl rollback`). An agent may deploy on its own only to a **Bench controller**, a site whose `env.json` sets `"agentDeploy": true`. Every other site needs the user's explicit request in the conversation, passed as `--yes`. The same opt-in covers a **Panel push** to the site's touch panel ([0017](0017-agents-push-a-wtp-through-synergy-designer-by-file-path.md)).

An agent can now go from a flow edit to real hardware on a bench controller, while a room in use changes only when the user says so.

## Considered Options

- **The vendor REST API (`/api/v1/flow-manager`, `/project-manager`, Bearer API key):** built first, from the vendor plugin's docs, and dropped. The SYN-CTL-FL10 firmware we have (build 2026-07-29) has no such API (404), its web interface has no API-key page, and the user manual (260904) and API manual (Telnet only) never mention one.
- **Keeping every deploy with the user (Import > Replace):** the previous rule. It was dropped for bench controllers, because every hardware test waited on a manual import.
- **Node-RED's own login (`POST /auth/token`):** rejected. The editor's accounts are not the web interface's accounts (both `admin` and a new web interface user were refused), and the web interface is how the controller hands out editor access.

## Deploying in a separate Project

The SYN-CTL-FL10 exposes Node-RED 4.0.9 Projects. After backing up the running flows, `deploy SITE --new-project [NAME]` creates a separate Project. The default name combines the site folder and local time (`SITE-YYYYMMDD-HHMMSS`). We require a previous active Project so the printed `activate SITE PROJECT` command can restore it. Existing names and unknown switch targets are refused before writing.

- In `@node-red/editor-api/lib/editor/projects.js`, `app` passes the body of `POST /projects` to `createProject`. We send `name`, `files.flow` set to `flow.json` and a fresh random `credentialSecret` stored by Node-RED. We omit `migrateFiles`. In `@node-red/runtime/lib/storage/localfilesystem/projects/Project.js`, `createProject` rejects an existing directory and `createDefaultProject` commits an empty flow and credentials file.
- In the same storage directory, `index.js` calls `setActiveProject` from `createProject`. The response contains project metadata. `PUT /projects/<id>` with `{"active":true}` returns the project list and defaults `clearContext` to true. The runtime API (`lib/api/projects.js`, `setActiveProject`) skips a switch to the current name. Storage's `reloadActiveProject` stops flows, clears context if requested and loads and starts the selected flows. Creation leaves context intact and starts empty flows before deploy.
- We check `GET /projects` for the requested active name. A new deploy uses the empty project's fresh revision for the usual verified deploy and commit. Avoid concurrent project switches because `POST /flows` checks a revision and has no project parameter. After a project write, an unconfirmed result exits 4. Switch back with `activate` to restore the previous Project.

## Removing Projects

`synctl` deletes only the Projects it created, so a Project someone built in the editor, which can hold work that exists nowhere else, is never touched. Each Project that `deploy --new-project` creates is added to a gitignored list in the site, `sites/<site>/backups/created-projects.json`. A Project `synctl` created holds only a **Site flow** that is already in the repo, so deleting it loses nothing.

- `rollback` after a `--new-project` deploy switches back to the previous Project and then deletes the one the deploy created, so a test deploy and its rollback leave nothing on the controller.
- `delete-project SITE NAME` deletes one listed Project. `prune SITE [--dry-run]` deletes every listed Project except the active one. Both refuse the active Project and names that are not on the list ("delete it in the Node-RED editor"), and both follow the same `agentDeploy` / `--yes` rule as other writes.
- Leaving old test Projects on the controller was considered and rejected: the user does not want test Projects piling up on a SYN-CTL.
