# Parsing `config get devicejsonstring` and expanding `group:<name>` in `nhd-ctl`

Lessons from Q32 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, 2.3.0, [ADR 0025](../adr/0025-zones-first-nhd-panel.md)).

## What to keep in mind

1. **Always set `"useparts": false` and `"count": "0"` on custom `join` nodes downstream of `Split into lines`.** `Split into lines` attaches `msg.parts` to every emitted line. When `useparts` is omitted on a custom array `join`, Node-RED honours `msg.parts.count` and emits after the first line (`["{"]`), which throws in the `json` node and raises `"invalid devicejsonstring reply"`. Match `drv_nhd_pstage_join_vw` (`"useparts": false`, `"count": "0"`).

2. **Match JSON lines before video-wall and route regexes, but gate them on `vwSection`.** Compact JSON lines such as `"trueName":"NHD-500-RX-0001"` contain no spaces and contain `-`, so they match the scene-list rule (`^\S+-\S+(\s+\S+-\S+)*$`) if checked after it. Place `^["{}\[\]]` ahead of `matrix` / `scene` / route rules in `Route by keyword`, then route non-`"devicejson"` lines from `Inside device json?` to `NHD unparsed / errors` so stray `{`/`}` lines outside a reply are still reported.

3. **Handle Appendix A's header quirk.** Section 13.1 writes `device json string: <JSONdata>` with a space, while Appendix A prints `device json string:[` with no space, tab-indented multi-line JSON ending on `]` (no blank-line terminator), RX before TX, and TX carrying `"group": [{"name": "ungrouped", "sequence": 1}]`. Match `^device json string:\s*\[.*\]$` (inline) before `^device json string:\s*\[$` (multi-line), close on `^\]$`, exclude `"ungrouped"` and non-`out<n>` IDs, and resolve combined TRX aliases via `<alias> rx` first.

4. **Normalize `msg.output` entries to strings before deduplicating.** `global.nhd.endpoints.outputs` keys are strings (`"1"`, `"2"`). Stripping `"out"` from expanded group IDs and running `$string($)` on plain entries turns `[2, "2", "group:Lobby"]` into uniform strings so `$distinct` deduplicates while preserving first-seen sequence order. Report missing and empty groups as `"unknown group <name>"` / `"empty group <name>"` verbatim in `global.nhd.problems` rather than prefixing `"no alias for "`.

5. **Device simulator `replyEach` works cleanly for multi-line JSON.** Store lines in `state.deviceJsonLines` (ending in `"]"`) and render them with `"replyEach": { "of": "deviceJsonLines", "line": "{value}" }`. `renderTemplate` does a single-pass replace, so JSON braces inside `{value}` stay verbatim and tests can swap group payloads dynamically with `runtime/nr sim set nhd-ctl deviceJsonLines '...'`.

6. **Update `switch.outputs` whenever adding rules to `Route by keyword`.** `tools/validate_flow.py` does not currently flag `outputs < len(rules)`, so a stale `outputs` count passes validation and runtime API deploys while Node-RED's editor truncates trailing wires on import. Always set `outputs = len(rules)` after editing `rules`/`wires`.
