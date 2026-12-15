---
name: wyrestorm-node-red-flows
description: Build or edit Node-RED control flows for WyreStorm AV devices (NetworkHD, APO, SW-640L, CAM-420, MX, touch panels) following the AV Control Flow Style Guide v2.
---

# WyreStorm Node-RED control flows

Use this whenever you create or change a Node-RED flow for a WyreStorm system, or review one against the style guide.

## Before you start

1. Read the **Node-RED AV Control Flow Style Guide v2** in full (in the project files or `style-guide/`). It is the source of truth; this skill is the procedure around it.
2. Get the user's **latest Node-RED export** (one tab or all flows). Never work from your own earlier copy: imports can regenerate IDs and the user may have edited by hand.
3. Open the device's **API PDF** and confirm every command you will send and the exact reply format. A command not in the API gets tested with `<PREFIX> raw replies` on first, and goes into the guide's Known device quirks table.

## Hard rules

- Core nodes only, **no function nodes** (touch panel `ui command` / `ui feedback` excepted). Use change nodes with JSONata.
- **One command per change node**: payload = exact API string, topic = node name, no CR/LF.
- **One TCP connection per device** in the whole workspace. The address lives only in tab env var `<PREFIX>_IP` (or `<PREFIX>_URL`). Never type an IP into a node.
- **State only from replies**, into one `global.<prefix>` object per device.
- Every node in a group; every group starts with a comment node; groups colored by role on device tabs, by device on room tabs.
- Device tabs carry the four infrastructure groups: Polling, Connection, Reply Parser, State Changes. Room tabs only link into `<PREFIX> Telnet` link ins.

## Editing procedure

1. Plan the change against the guide's checklists (Add a control / Add a touch panel button / Track a new state / Add a new device).
2. **Incremental edit**: keep every existing node ID, give new nodes a fresh ID prefix not used anywhere in the export, and move nothing the user didn't ask to move.
3. Every state-changing command gets a parser rule, a `Store <path>` node into `Only real changes`, and a GET in the polling chain.
4. Lay out on the 10px grid per the guide (group columns ~40/760/1480, rows ~50px apart).

## Validate before delivering

Write and run a script over the JSON that checks:

- every wire target and every link id points at an existing node;
- every link out has a matching link in (check cross-tab links from the link-out side);
- every node is inside a group, and no two groups on a tab overlap;
- no two link outs share a position;
- no duplicate IDs across all tabs, and no new ID collides with the user's export;
- no function nodes, no IP literals in node fields, one tcp node per device.

Where possible, run new logic in Node-RED against a simulated device (a small TCP server that answers like the API) before delivery.

## Delivering

- Give the full flow file for **Import > Replace**, named so the user can tell versions apart.
- Summarize what changed, the new ID prefix, any assumptions to confirm on hardware, and a list of things you noticed but did not change.
- Pacing or timing changes are not done until tested on the real device.
