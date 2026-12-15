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

- Core nodes only. Function nodes only for a specific task standard nodes cannot express cleanly (such as volume slider local-echo/debounce); keep them small, named for what they do, and explain why in the node Description. Touch panel ui command / ui feedback are the panel exception.
- One command per change node: payload = exact API string, topic = node name, no CR/LF.
- One tcp request per device in the whole workspace; address only in tab env var <PREFIX>_IP (or <PREFIX>_URL), never an IP in a node.
- State only from device replies, into one global.<prefix> object per device.
- Every node in a group; every group starts with a comment node; colors per docs/style-guide.md.
- Device tabs carry the four infrastructure groups: Polling, Connection, Reply Parser, State Changes. Room tabs only link into <PREFIX> Telnet link ins.
- No secrets in files.

## Touch panel rules (see docs/style-guide.md for details)

- ui command: tpId is a string (e.g. "1"), path matches sites/<site>/panels/<panel>.json verbatim, buttonType is "Button" or "Slider" only; set eventType "push_release" with outputs 2 when Release is needed.
- ui feedback: matching tpId + path; msg.payload is an object {status, text1, text2, value, page} carrying every field the button shows (replace semantics); status must be one of that button's status IDs; send page only on user navigation.
- Sliders show dB directly (min/max match device range). Drive feedback from <PREFIX> State Changed links on the room tab (plus inject once after 3s on connect/deploy).

## Editing procedure

1. Plan the change against docs/style-guide.md checklists (Add a control / Add a touch panel button / Track a new state / Add a new device).
2. Incremental edit: keep every existing node ID, give new nodes a fresh ID prefix unused anywhere in the export, and move nothing unasked.
3. Every state-changing command gets a parser rule, a Store <path> node into Only real changes, and a GET in the polling chain.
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

- Provide the validated flow file for Import > Replace (or plugin deploy), named so versions are distinguishable.
- List every device command the flow sends with its source (API document + section), summarize what changed and the new ID prefix, state assumptions to confirm on hardware, and list anything noticed but not changed.
- Pacing or timing changes are not done until tested on the real device.
