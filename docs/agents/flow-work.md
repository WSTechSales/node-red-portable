# Build or change a flow

Read this before you touch a flow, a driver, a component or a panel.

## Before any flow work
1. Read `docs/style-guide.md` in full.
2. Read `skills/node-red-flows/SKILL.md` for the build and edit procedure.
3. If editing an existing flow, get the latest export (`runtime/nr export`) and work from that file, never an older copy.
4. Open the official device API PDF in `api/` (or the user-supplied API document) for every device in the flow.

## Rules
- Commands: use only commands from an official API PDF in `api/` (or user-supplied docs). Test any undocumented command with `<PREFIX> raw replies` on first and record it in the style guide's quirks table.
- Nodes: core Node-RED nodes only on tabs; no `function` nodes on tabs. `function` nodes are allowed only inside reusable component subflows in `components/`. Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui` and `nhd-videowall-ui`. Touch panel `ui command` and `ui feedback` are the panel exception.
- Connections: one `tcp request` node per device in the whole workspace. Put the address only in the tab env var `<PREFIX>_IP` (or `<PREFIX>_URL`). Never put an IP in a node.
- State: derive state only from device replies. Keep one `global.<prefix>` object per device.
- Layout: put every node in a group, start every group with a comment node, and follow the guide's colors.
- Edits: edit incrementally from the latest export. Keep existing node IDs, give new nodes a fresh ID prefix, and move nothing unasked.
- Driver tabs in sites: a generated driver tab in a site is regenerated from its driver, never hand-edited. A fix found in a hand-built device tab is ported to its Control driver and that driver's test in the same work (ADR 0023).
- Touch panel: `tpId` must be a string (e.g., `"1"`). `buttonType` must be `"Button"` or `"Slider"`. Feedback `msg.payload` must be an object carrying every field the button shows (replace semantics). `status` must be one of that button's status IDs. `ui command` and `ui feedback` for a button share `tpId` + `path`, matching the panel file exactly. On new panel designs, give every button a unique non-empty Component ID (`button.path`) so the SYN-TP10-B does not draw a highlighted outline (ADR 0019).
- Reboot on a panel: put every reboot control behind a **Lock screen** (ADR 0025).

## Precedence
When sources disagree, follow this order:
1. A quirk confirmed on real hardware and recorded in the style guide's quirks table -> wins over the API or vendor documentation for that device, SYN-CTL or touch panel behavior. A quirk not yet confirmed on hardware does not override the API.
2. Official device API document -> wins over everything below for command strings and reply formats.
3. `docs/style-guide.md` -> governs flow structure, device connections (core `tcp request`, one per device, address in tab env var), queueing/pacing, parsing, state, polling, layout, and naming.
4. Vendor plugin skills (`vendor/wyrestorm-syn-ctl-1.9.3.zip`, read by path per `docs/agents/panel-design.md`) -> govern touch panel design (`.wtp` files, styles, layouts) and `touch-ctl-cli`. Plugin flow-generation rules that conflict with the guide (`telnet-session`/`telnet in`/`telnet out`, global `cmd_queue` 0.1 s drain, function-node reply parsing, generate-from-scratch, band layout) do NOT apply here; use `docs/style-guide.md` instead.
5. Plugin hook rule -> never install or load the vendor plugin (no `claude plugin install`, no `agy plugin install`, no `--plugin-dir`), so its SessionStart hook never runs.

## Delivering
Always include:
- The full flow JSON file ready for Import > Replace on the SYN-CTL.
- A summary of changes.
- The new ID prefix used for any new nodes.
- Every device command the flow sends with its source (API document + section); also write this table into `sites/<site>/notes.md` under "Commands" so it outlives the chat.
- Assumptions to confirm on real hardware (including pacing/timing).
- Anything noticed in the flow or workspace that was not changed. Always include this item; if there is nothing, write "Nothing else noticed."
