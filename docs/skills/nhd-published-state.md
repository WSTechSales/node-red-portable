# Separating published `global.nhd` state from parser working state

Lessons from Q13 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, [ADR 0022](../adr/0022-parser-working-state-separate-global.md)).

## What to keep in mind

1. **`tcp request` keeps the trailing `\r\n`.** With Node-RED's `tcp request` node in `split: "\n"` mode, every emitted message still ends with `\r\n` (for example `">scene list:\r\n"`). A naive `Normalize line endings` rule of `$replace($string(payload), /\r\n?/, "\n")` turns that trailing `\r\n` into `\n`, so `Split into lines` emits a phantom `""` blank line after *every* reply line. On a parser that commits a multi-line section on a blank line, that immediately closes the section right after its header. Strip the trailing line ending first:
   ```jsonata
   $replace($replace($string(payload), /\r?\n$|\r$/, ""), /\r\n?/, "\n")
   ```
   A real blank line `">\r\n"` becomes `">"` -> `""` after `Clean line`, while normal lines emit once with no phantom blank line.

2. **Never mix `jsonata_exp` and regex rules in a section router (`Route by keyword`).** In Node-RED's `10-switch.js`, `jsonata_exp` rules evaluate asynchronously via callbacks/Promises, while regex rules fire synchronously. A blank-line or header line matching an earlier regex rule will overtake a body line paused on `jsonata_exp` and commit or clear `global.nhd_parser.vwSection` early. Keep `Route by keyword` 100% pure regex + `else`, and put section checks in downstream `switch` nodes reading `global.nhd_parser.vwSection` directly (`propertyType: "global"`, not JSONata).

3. **Keep section-header updates 1-hop synchronous.** Routing `matrix audio information:` through an extra `switch` node before setting `global.nhd_parser.matrixSection` adds a hop, so the first line of `matrix audio get` can reach `Store nhd.routes.<stream>` (1 hop) and read the stale `"video"` value. Put `^matrix\s+audio\s+information:`, `^matrix\s+usb\s+information:` and `^matrix( \w+)? information:` as separate 1-hop rules directly in `Route by keyword`.

4. **`join` in `manual`/`array` mode clones `group.msg` from the first message.** A property set only on the `msg.complete = true` message (such as `msg.vwSection`) is dropped when body lines came before it. Use one dedicated `join` node per multi-line section (`scene`, `wscene`, `vw`) so the output wire already identifies the section, and reset all three on every header.

5. **Empty JSONata `$reduce($each({}, ...), ..., [])` returns `undefined`.** Wrap the result with `$append([], ...)` when feeding a downstream `split` node so an empty `vw get` reply emits zero events cleanly.

6. **Canonicalize `nhd-ctl.json` after editing.** `generate.py` strips generated groups and re-appends them at the end of the array. After adding or editing core nodes in `drivers/networkhd/nhd-ctl/nhd-ctl.json`, run `generate.py --inputs 2 --outputs 2 --usb 1 --out drivers/networkhd/nhd-ctl/nhd-ctl.json` and diff a second run to confirm byte-identical output.

7. **Clean legacy global keys on deploy for in-place upgrades.** Node-RED preserves `global` context across full deploys, so moving keys out of `global.<prefix>` leaves stale keys behind on upgraded controllers. Add a `once: true` inject (`onceDelay: "0.1"`, before discovery at `0.5 s` and the first poll at `3 s`) wired to a core `change` node with `delete` rules for each legacy key. Verified on Node-RED 4.0.9: those `delete` rules are safe and idempotent when `global.nhd` is undefined on a fresh install. In `test.sh`, run any deploy-based upgrade test after checks that expect the previous TCP session to stay open.
