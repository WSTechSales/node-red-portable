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

- Core nodes only on tabs; no `function` nodes on tabs. `function` nodes are allowed only inside reusable component subflows in `components/` (see `components/README.md`). Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui` and `nhd-videowall-ui`. Touch panel `ui command` / `ui feedback` are the panel exception.
- Keep JSONata readable at a glance (one idea per change rule; split long expressions into named steps).
- One command per change node: payload = exact API string, topic = node name, no CR/LF. No per-command Telnet retries (absolute commands + polling / re-query correct missed replies).
- One `tcp request` per device in the whole workspace; address only in tab env var `<PREFIX>_IP` (or `<PREFIX>_URL`), never an IP in a node. Keep site values (media paths) in env vars, never inside commands or JSONata. NetworkHD endpoint aliases are not env vars: the NHD tab discovers them (`config get name`) using the naming convention `IN<n>...` (input, TX hostname), `OUT<n>...` (output, RX hostname), `USB<n>...` (USB endpoint; TRX fits either), and the room tab refers to endpoints by number only (`msg.input`, `msg.output`, `msg.usb`). The NHD tab env vars `NHD_INPUTS` / `NHD_OUTPUTS` declare the system size; an endpoint number with no discovered alias sends nothing and raises a problem.
- State only from device replies, into one `global.<prefix>` object per device. Flow context is for legacy button timing only (never device state or pending/held feedback).
- Every node in a group; every group starts with a comment node; colors per `docs/style-guide.md`.
- Device tabs are reusable modules (documented link-in/link-out contract in tab info) carrying Polling, Connection, Reply Parser, State Changes, and one `Watchdog` component (`components/watchdog.json`) in Connection fed from the reply path after `Clean line` (or `Key reply` on WebSocket; `TIMEOUT_MS` `60000`, status `waiting` / `online` / `"offline – no reply <s> s"` / `"offline – socket lost"`). The Watchdog is the only owner of online state: `<PREFIX> connection status` (`Disconnected?` -> `Socket lost`, `msg.topic = "socket lost"`) feeds the Watchdog, and only its `Offline` / `Back online` feed `Store <prefix>.online` into `Only real changes` → `<PREFIX> State Changed`. Keep `GETs × poll pace < poll interval` (≥1 s between messages for devices needing settle time).
- Room tabs hold everything site-specific (`Touch Panel Buttons`, `Touch Panel Feedback: <page>`, modes, site env vars) and link into `<PREFIX> Telnet` (or `<PREFIX> WebSocket`) and `<PREFIX> Poll Now` link ins.
- All debug nodes stay wired in place and ship disabled (`active: false`), with two exceptions. Each device tab's `<PREFIX> raw replies` debug ships active behind a core switch `DEBUG_RAW enabled?` (JSONata `$env("DEBUG_RAW") = true or $env("DEBUG_RAW") = "true"`, rule `is true`), gated by the tab env var `DEBUG_RAW` (type `bool`, default `false`); set it to `true` in the tab properties to see that device's raw replies. The NHD tab's **NHD problems** debug node is always active (discovery problems and unknown endpoint numbers, with a red node status).
- No secrets in files.

## Touch panel and component rules (see docs/style-guide.md and components/README.md)

- Components (`components/`): `meta.version` semver (`1.0.0`), changelog in Description, category `"AV components"`, colour `#d1c4e9`; site flows embed a copy (validator reports drift). Current components: `Hold-press` (`components/hold-press.json`), `Expect → confirm` (`components/expect-confirm.json`), `Watchdog` (`components/watchdog.json`). Name instances for what the button, page, or watchdog does (e.g. `Select: tap Select, hold 600 ms Context`, `Feedback: Main`, `APO Watchdog`).
- `ui command`: `tpId` is a string (e.g. `"1"`), `path` matches `sites/<site>/panels/<panel>.json` verbatim, `buttonType` is `"Button"` or `"Slider"` only; set `eventType` `"push_release"` with `outputs` `2` when Release is needed. Use `Hold-press` (`HOLD_MS` `600`, `REPEAT_MS` `0`, `MAX_MS` `10000`, status `idle`/`held`) for tap/hold (`Tap` out1, `Hold` out2, `Released after hold` out3), or `HOLD_MS = 0` for repeat-only volume ± (`Hold` immediately on Push, repeat every `REPEAT_MS` ≥ device pace, never `Tap`, `Released after hold` on Release).
- `ui feedback`: matching `tpId` + `path`; `msg.payload` is an object `{status, text1, text2, value, page}` carrying every field the button shows (replace semantics); `status` must be one of that button's status IDs; send `page` only on user navigation. On frozen paths, offline (`global.<prefix>.online = false`, arriving as `Show` `{key, value: "offline", pending: false}`) drops that device's buttons to their inactive/off `status` (no new paths).
- Optimistic feedback: use one `Expect → confirm` per panel page inside a `Touch Panel Feedback: <page>` group (`DEFAULT_TIMEOUT_MS` `8000`, status `"<n> pending"`). Send `expect` `{key, value, timeoutMs}` on press, and wire `<PREFIX> State Changed` (plus the 3 s deploy recompute) through `To expect/confirm state` (`msg.payload = {key: msg.topic, value: msg.payload}`, `msg.topic = "state"`) plus offline fan-out (`<prefix>.online = false` -> `"state"` `{key, value: "offline"}` for that device's keys). Output 1 (`Show` `{key, value, pending}`) wires through a `switch` on `msg.payload.key` -> builder change node -> `ui feedback`. Output 2 (`Timed out` `{key, expected, actual}`) wires to `<PREFIX> Poll Now` (or through a `switch` on `msg.payload.key` prefix to each device's `<PREFIX> Poll Now` on multi-device pages), then output 1 emits last real value `pending: false`. Pending wins over differing/offline state until timeout and clears early on a matching reply.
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

- Provide the validated flow file for Import > Replace (or plugin deploy), named so versions are distinguishable, with every `DEBUG_RAW` set to `false` and all debug nodes disabled (`active: false`) except the gated `<PREFIX> raw replies` nodes and **NHD problems** where an NHD tab is present.
- List every device command the flow sends with its source (API document + section), summarize what changed and the new ID prefix, state assumptions to confirm on hardware, and list anything noticed but not changed.
- Pacing or timing changes are not done until tested on the real device.
