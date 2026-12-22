# Rebooting controller, endpoints and zones in `nhd-ctl`

Lessons from Q34 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, 2.5.0).

## What to keep in mind

1. **API v6.7 Sec 5.1 reboot replies have no blank-line terminator.** `config set reboot` replies `system will reboot now`. `config set device reboot <TX|RX...>` replies `the following device will reboot now:` followed by one alias per line. Because `IN1-PRESENT` / `OUT1-MAIN` match the scene-list regex (`^\S+-\S+(\s+\S+-\S+)*$`) and bare aliases like `SOURCE1` fall into `unparsed`, intercept them synchronously in `Reboot boundary?` right before `Route by keyword`, gating on pure-boolean `global.nhd_parser.rebootOpen` (zero JSONata in the boundary). Close `rebootOpen` on `system will reboot now`, blank/multi-word/JSON lines, `Start serialinfo`, any unknown single token (forwarded to `Route by keyword`), socket loss (`Socket lost`), or deploy (`0.1 s` cleanup).

2. **Place `Reboot boundary?` at the shared hop depth of `Route by keyword`.** Both `Normal line hop 2` and `Route notify after flush` (interrupting headers from `Serialinfo boundary?`) must feed `Reboot boundary?` at the same hop depth (5 from `NHD Parser`) so same-chunk `serialinfo` / reboot / poll transitions stay strictly FIFO. Add `the following device will reboot now:\s*$|system will reboot now\s*$` to `Serialinfo boundary?` rule 1 so a reboot ack closes an open `serialinfo` block too.

3. **Do not clear `rebooting.<ep>` on a stale `devicelist`.** Track `{ ackAt, seenOffline }` per endpoint in `global.nhd_parser.rebootMeta` (set to `{ ackAt: $millis(), seenOffline: false }` on each reboot ack; set `seenOffline: true` when absent from a `devicelist`). Clear an endpoint key only when a `devicelist` lists it after `seenOffline` is `true`, OR when listed in a `devicelist` at least `REBOOT_CLEAR_MS` ms (tab env var, default `90000`) after `ackAt`. Clearing on `devicelist` preserves `"controller"`; clearing `"controller"` on Watchdog `Back online` preserves endpoint keys. Empty `$reduce([], ...)` returns `undefined` in JSONata, so guard with `$count(...) > 0 ? $reduce(...) : {}`.

4. **Keep `group:` strictly lowercase and reject empty alias lists.** Matching `badFormat` with `/i` while `groupRefs` checks `/^group:/` lets `"GROUP:Lobby"` slip through with `aliases = []` and emit a bare `config set device reboot `. Match `badFormat` with `/^([iI][nN]\d+|[oO][uU][tT]\d+|group:.+)$/` (matching 2.3.0/2.4.0) and also guard `Reboot target valid?` with `$count(missing) = 0 and (hasCtl or $count(aliases) > 0)`.

5. **Device simulator supports arbitrary reboot alias counts via `replyEach.split`.** `engine.js` supports `replyEach: { of, split, line }` on string state keys so a single `nhd-ctl` rule handles any number of reboot aliases.

6. **`sim set` takes JSON, and discovery replaces `global.nhd.problems`.** In `test.sh`, pass JSON-quoted strings to `sim set nhd-ctl devicelist '"IN1-PRESENT ..."'`. After any `sim stop`/`sim start` cycle, call `seed_nhd_state` and wait for `config get devicejsonstring` in the fresh sim log before seeding `Empty` or testing command-rejection problems, or discovery will overwrite `global.nhd.groups` and `global.nhd.problems` in flight.

7. **Confirm on hardware (bench check):** verify exact live reply lines for `config set reboot` and `config set device reboot` (including whether a blank line follows the alias list) and confirm real endpoint reboot timing stays within `REBOOT_CLEAR_MS` (`90000`).
