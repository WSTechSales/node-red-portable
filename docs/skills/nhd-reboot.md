# Rebooting controller, endpoints and zones in `nhd-ctl`

Lessons from Q34 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, 2.5.0).

## What to keep in mind

1. **API v6.7 Sec 5.1 reboot replies have no blank-line terminator.** `config set reboot` replies `system will reboot now`. `config set device reboot <TX|RX...>` replies `the following device will reboot now:` followed by one alias per line. Because `IN1-PRESENT` / `OUT1-MAIN` match the scene-list regex (`^\S+-\S+(\s+\S+-\S+)*$`) and bare aliases like `SOURCE1` fall into `unparsed`, intercept them synchronously in `Reboot boundary?` right before `Route by keyword`, gating on pure-boolean `global.nhd_parser.rebootOpen` (zero JSONata in the boundary). Close `rebootOpen` on `system will reboot now`, blank/multi-word/JSON lines, `Start serialinfo`, or any unknown single token (forwarded to `Route by keyword`). Reset `rebootOpen` to `false` in the `0.1 s` deploy cleanup node.

2. **Place `Reboot boundary?` at the shared hop depth of `Route by keyword`.** Both `Normal line hop 2` and `Route notify after flush` (interrupting headers from `Serialinfo boundary?`) must feed `Reboot boundary?` at the same hop depth (5 from `NHD Parser`) so same-chunk `serialinfo` / reboot / poll transitions stay strictly FIFO. Add `the following device will reboot now:\s*$|system will reboot now\s*$` to `Serialinfo boundary?` rule 1 so a reboot ack closes an open `serialinfo` block too.

3. **Keep `global.nhd.rebooting` additive and wrap empty JSONata `$reduce` calls.** `global.nhd.rebooting` maps `"controller"` and/or endpoint IDs (`"in<n>"`, `"out<n>"`) to `true` (`{}` when idle). Combined TRX aliases expand to both `in<n>` and `out<m>` (matching `endpointsOnline`). Clearing on `devicelist` preserves `"controller"`; clearing `"controller"` on Watchdog `Back online` preserves endpoint keys. Empty `$reduce([], ...)` returns `undefined` in JSONata, so guard with `$count(keepKeys) > 0 ? $reduce(...) : {}`.

4. **`sim set` takes JSON, and discovery replaces `global.nhd.problems`.** In `test.sh`, pass JSON-quoted strings to `sim set nhd-ctl devicelist '"IN1-PRESENT ..."'`. After any `sim stop`/`sim start` cycle, call `seed_nhd_state` and wait for `global.nhd.groups` (i.e. the 3 s-collapsed discovery run) before testing command-rejection problems, or discovery will overwrite `global.nhd.problems` in flight.

5. **Confirm on hardware (bench check):** `config set device reboot` may clear `rebooting.<ep>` early if a poll fires within ~1–2 s of the ack before the endpoint drops off `devicelist`. Verify actual timing and exact live reply lines (especially whether a blank line follows the alias list) on real hardware.
