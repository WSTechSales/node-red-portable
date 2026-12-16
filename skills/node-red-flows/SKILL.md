---
name: node-red-flows
description: "Build, edit or review Node-RED control flows for WyreStorm AV systems (NetworkHD, APO, SW-640L/620, CAM-420, MX, COM-MIC-HUB, SYN-TP10-B touch panels) in this workspace, following docs/style-guide.md."
---

# WyreStorm Node-RED control flows

Use this whenever you create, edit, or review a Node-RED flow for a WyreStorm system in this workspace.

## Before you start

1. Read docs/style-guide.md in full. It is the source of truth; this skill is the procedure around it.
2. Get the latest Node-RED export (from sites/<site>/flows/ or via runtime/nr export if edited in the local editor). Never work from an earlier copy.
3. Open the device API PDF in api/ (or a user-supplied doc) and confirm every command string and reply format. An undocumented command is tested with <PREFIX> raw replies on first and recorded in docs/style-guide.md's quirks table.

## Hard rules

- Core nodes only on tabs; no `function` nodes on tabs. `function` nodes are allowed only inside reusable component subflows in `components/` (see `components/README.md`), each small, single-purpose, named for what it does, and with a Description. Touch panel `ui command` / `ui feedback` are the panel exception.
- Keep JSONata readable at a glance (one idea per change rule; split long expressions into named steps).
- One command per change node: payload = exact API string, topic = node name, no CR/LF. No per-command Telnet retries (absolute commands + polling / re-query correct missed replies).
- One `tcp request` per device in the whole workspace; address only in tab env var `<PREFIX>_IP` (or `<PREFIX>_URL`), never an IP in a node. Keep site values (endpoint aliases, media paths) in env vars, never inside commands or JSONata.
- State only from device replies, into one `global.<prefix>` object per device. Flow context is for legacy button timing only (never device state or pending/held feedback).
- Every node in a group; every group starts with a comment node; colors per `docs/style-guide.md`.
- Device tabs are reusable modules (documented link-in/link-out contract in tab info) carrying Polling, Connection, Reply Parser, State Changes, and a reply watchdog (trigger reset by every reply; no reply for 2 poll cycles / ≈60 s sets `<p>.online = false` and red node status `"offline – no reply 60 s"`). Keep `GETs × poll pace < poll interval` (≥1 s between messages for devices needing settle time).
- Room tabs hold everything site-specific (`Touch Panel Buttons`, `Touch Panel Feedback: <page>`, modes, site env vars) and link into `<PREFIX> Telnet` link ins.
- All debug nodes stay wired in place and ship disabled (`active: false`).
- No secrets in files.

## Touch panel and component rules (see docs/style-guide.md and components/README.md)

- Components (`components/`): `meta.version` semver, changelog in Description, category `"AV components"`, one colour; site flows embed a copy (validator reports drift). Name instances for what the button or page does (e.g. `Select: tap Select, hold 600 ms Context`).
- `ui command`: `tpId` is a string (e.g. `"1"`), `path` matches `sites/<site>/panels/<panel>.json` verbatim, `buttonType` is `"Button"` or `"Slider"` only; set `eventType` `"push_release"` with `outputs` 2 when Release is needed. Use `Hold-press` (`components/hold-press.json`) for tap/hold or hold-to-repeat (`HOLD_MS` 600, `REPEAT_MS` 0, `MAX_MS` 10000).
- `ui feedback`: matching `tpId` + `path`; `msg.payload` is an object `{status, text1, text2, value, page}` carrying every field the button shows (replace semantics); `status` must be one of that button's status IDs; send `page` only on user navigation. On frozen paths, offline (`<p>.online = false`) drops that device's buttons to their inactive/off `status` (no new paths).
- Optimistic feedback: use one `Expect → confirm` (`components/expect-confirm.json`) per panel page inside a `Touch Panel Feedback: <page>` group. Send `expect` `{key, value, timeoutMs}` (default 8000) on press and `state` `{key, value}` from `<PREFIX> State Changed` (plus a 3 s deploy recompute). Output 1 (`Show`) drives `ui feedback`; output 2 (`Timed out`) links to `<PREFIX> Poll Now`. Pending wins over differing/offline state until timeout and clears early on a matching reply.
- Sliders show dB directly (`minValue`/`maxValue` match device range); local-echo/settle belongs in a future slider component under `components/`, not a bare `function` node on a tab.

## Editing procedure

1. Plan the change against docs/style-guide.md checklists (Add a control / Add a touch panel button / Track a new state / Add a new device).
2. Incremental edit: keep every existing node ID, give new nodes a fresh ID prefix unused anywhere in the export, and move nothing unasked.
3. Every state-changing command gets a parser rule, a Store <path> node into Only real changes, and a GET in the polling chain (keeping `GETs × poll pace < poll interval`).
4. Lay out on the 10px grid per docs/style-guide.md.

## Validate and test locally

1. Run the validator (must exit 0):

Windows: use `py -3` in place of `python3`.

~~~bash
python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json [--base <previous-export>]
~~~

2. Start Node-RED if needed (runtime/nr start; editor at http://127.0.0.1:1880). If panel manifests changed, run runtime/nr panels sites/<site>.
3. Deploy locally with runtime/nr deploy sites/<site>/flows/<name>.json, then runtime/nr reset to clear old panel feedback. On Windows PowerShell, run nr as .\runtime\nr.cmd.
4. Test panel interactions via http://127.0.0.1:1880/panel-standin/ or runtime/nr press <tpId> <path> (sliders: runtime/nr event <tpId> <path> Slide <value>), and check runtime/nr state plus the debug sidebar. Without hardware, start an in-container simulator with runtime/nr sim start <profile>, set the device tab's <PREFIX>_IP to the printed 127.0.0.x address (keep the real port), deploy, and inspect state/traffic with runtime/nr sim show <name> (use runtime/nr sim send <name> <line> for unsolicited replies).

## Delivering

- Provide the validated flow file for Import > Replace (or plugin deploy), named so versions are distinguishable, with all debug nodes disabled (`active: false`).
- List every device command the flow sends with its source (API document + section), summarize what changed and the new ID prefix, state assumptions to confirm on hardware, and list anything noticed but not changed.
- Pacing or timing changes are not done until tested on the real device.
