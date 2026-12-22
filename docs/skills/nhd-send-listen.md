# Sending IR, serial and CEC and parsing `notify irinfo` / `serialinfo` / `cecinfo` in `nhd-ctl`

Lessons from Q33 (`drivers/networkhd/nhd-ctl/nhd-ctl.json`, 2.4.0).

## What to keep in mind

1. **Intercept `serialinfo` body lines before `Route by keyword` with a synchronous boolean flag.** `notify serialinfo <ep> [hex|ascii] <infolen>:` has no blank-line terminator, and its body can hold arbitrary bytes or ASCII (including lines that match `unknown command`, `{...}`, or route regexes). Gate `NHD Parser` with a `switch` on `global.nhd_parser.serialOpen` (`t: "true"` vs `else`) and set `serialOpen` with pure `bool` rules (no JSONata) so back-to-back lines in one TCP chunk cannot race ahead of state updates. Reset `serialOpen` to `false` in the `0.1 s` deploy cleanup node.

2. **Store `[headerLine, ...bodyLines]` inside a dedicated `join` node.** Node-RED's manual array `join` clones `msg` from the first buffered message, not from the `msg.complete = true` message. Reset the buffer on `Start serialinfo`, push `headerLine` as element 0 on a separate wire from `Route by keyword` (no `reset` flag), and delete `msg.payload` in `Flush serialinfo` before setting `msg.complete = true` so a triggering `notify` line or timer payload never contaminates `data`.

3. **Do not set both `msg.complete` and `msg.reset` on the same message to a `join` node.** Keep `Cancel serialinfo timer` (`msg.reset = true` -> `trigger`) separate from `Flush serialinfo` (`msg.complete = true` -> `join`).

4. **Put `^matrix (infrared2|serial2) set\s` above `^matrix( \w+)? set\s` in `Route by keyword`.** Otherwise turning IR or serial listen on/off matches the generic matrix-set rule and triggers an unnecessary full poll through `NHD Poll Now`. Remember to update `switch.outputs = len(rules)` on `drv_nhd_041`.

5. **Keep public event link outs wired internally to a disabled debug node.** Sites embedding `drv_nhd_tab` (such as `lock-demo`) validate without `--driver`, where an unwired `link out` is an error. Mirroring `NHD State Changed`, `-> NHD Received` links internally to `NHD Received` -> disabled `NHD received events` debug inside `NHD State Changes (feedback out)` so non-subscribing sites stay validator-clean without loosening `tools/validate_flow.py`.

6. **Verify API v6.7 section numbers directly in the PDF.** `cec` custom commands live in Sec 8.2 (proxy power is 8.1), and `config set device cec notify` lives in Sec 12.1 (received notifications are 12.2).

7. **Avoid `$count(payload)` inside a JSONata predicate on `payload[...]`.** Inside `payload[[1..$count(payload)-1]]`, `$count(payload)` resolves against the context element rather than the outer `msg.payload`. Use `$append([], $filter(payload, function($v, $i) {$i > 0}))` to slice off element 0 safely for 0-, 1-, and N-line payloads.

8. **Intercept `notify serialinfo` headers at wave 0 and equalize BFS hop counts into `Buffer serialinfo lines`.** Node-RED 4.0.9 delivers messages breadth-first. If `serialOpen = true` is set two hops downstream in `Route by keyword`, `body1` arriving in the same TCP chunk checks `Serialinfo open?` while it is still `false` and leaks into `unparsed`. Putting `Serialinfo header?` at wave 0 (`NHD Parser -> Serialinfo header?`) sets `global.nhd_parser.serialOpen = true` in wave 1 *before* `body1` reads it in wave 1. Keep `header`, `prev_flush`, `body`, and `flush` all at exactly 4 hops from `Serialinfo header?` to `Buffer serialinfo lines`, rely on `complete: true` to clear the `join` buffer (resetting only on deploy), and add a 1-hop pass-through (`Route notify after flush`) before re-entering `Route by keyword` on an interrupting `notify` or poll header.

9. **Preserve `msg.rawLine` before `Clean line` and enforce `infolen` plus strict flag and byte validation.** `Clean line` strips all leading `>` and trims whitespace, which corrupts serial ASCII data; save `msg.rawLine` first and strip at most one leading `>` Telnet prompt on serial body lines. Count received length against `infolen` (and flush immediately on `infolen = 0` or on standard NHD poll/reply headers), checking `Serialinfo still open?` before flushing so a stale completion never closes a newer message. Reject invalid `cr`/`lf`/`hex` values (such as `hex: "true"`), malformed serial hex data (`"GG"`, `"4c6f"`), and odd-length CEC hex (`"FF3"`).

10. **Break `serialinfo` at wave 0 on NHD notify/poll headers so 0 ms same-chunk replies stay intact.** If a poll header clears `serialOpen = false` only downstream, the poll's route lines arriving in the same TCP chunk read `serialOpen = true` in wave 1 and get swallowed. Match both `serialinfo` headers and interrupting notify/poll headers in wave 0 (`Serialinfo boundary?`), clear `serialOpen` synchronously in wave 1 (`Break serialinfo on header`), and pad normal lines and body lines to the exact same 4-hop depth into `Route by keyword` and `Buffer serialinfo lines`.
