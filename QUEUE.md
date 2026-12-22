# Queue: node-red-portable

Lifecycle: filed → approved → queued → claimed → done, plus `needs-ryan` and
`queued-for-review`. Rules: ~/AI-Engineering/Projects/factory/docs/queue.md.
Edit with `just -f ~/AI-Engineering/Projects/factory/justfile queue-…` or by hand.

## needs-ryan

- **Q30** [test] Bench: recorded check of the Q28 stale-hold fix on the panel (2026-12-22)
  - Ryan tested on 2026-12-21 after the 15:38 bench deploy, but nothing recorded the run. Next time: before testing, start a logger that captures the commands the flow sends to the NHD-CTL (not only 1 s samples of global.nhd, which can miss a clear followed by a route). Then on a Split scene, hold a TG target, switch the active scene from outside the panel, and press/release the target again. Pass = no matrix set/clear reaches the old decoder. Logger scripts from 2026-12-21: ~/.local/share/node-red-portable-bench/ (q26_watch.py samples global.nhd; watch_comms.py watches SYN-CTL /comms).
  - Test item moved from queued by foreman; hardware/bench tests are Ryan's.
- **Q31** [followup] Guard block: approval flag rejected (2026-12-22)
  - Guard blocked an agent command in node-red-portable for using Ryan's approval flag. Review whether this was an unintended attempt or a note mentioning the flag (no allow.txt rule proposed; it is a protected gate flag).
  - Claude 2026-12-22: this was my 2026-12-21 memory note that quoted the flag name while explaining how ship works, not an attempt to pass it. I reworded the note; nothing to change in the guard.
- **Q44** [followup] Guard block: feat-q36-synctl-watch ran a delete with unexpanded $tmp (2026-12-22)
  - Blocked by guard during node-red-portable feat-q36-synctl-watch (now shipped and worktree removed): `$tmp`: can't verify what an unexpanded variable deletes. No allow.txt rule proposed; unexpanded variables in rm should stay blocked, or tighten the guard only if you want temp-dir patterns allowed.
- **Q45** [test] Hardware check for nhd-videowall-ui 3.0.0 (after Q41 wires lock-demo): 1) With MainWall active on Split, tap an inactive scene (e.g. Combined) on P5 to open P6 without recalling, then tap a source on its Logical Screen and record synctl watch output. Confirm whether vw change <wall>-<scene>_<lscreen> <TX> updates the inactive scene or returns an error/affects live output. 2) Test 800 ms hold feel on P5 scene recall (stays on P5, updates P4 active scene) and P6 lit display source clear (shows Unrouted, Release does not re-route); verify holding a lit Logical Screen source or unlit display source does nothing. (2026-12-22)
- **Q46** [test] Bench test nhd-ctl 2.4.0 IR, serial and CEC send/listen (Q33): with an IR emitter/receiver or RS-232 device attached to an NHD endpoint (and a 600-series endpoint for matrix infrared2/serial2 set), run NHD Send IR, NHD Send Serial (ASCII and hex), NHD Send CEC, and NHD Listen (on/off) via runtime/nr synctl watch; confirm commands echo with no unparsed errors, attached device responds, and -> NHD Received emits {endpoint, kind, format, data} matching real API framing (especially multi-line serialinfo infolen and line endings). (2026-12-22)

## queued-for-review

- **Q39** [feature] nhd-videowall-ui 3.0.0 for the zones-first panel (2026-12-22)
  - ADR 0025. P4 card shows active scene and tap opens P6; P5 tap opens P6, hold 800 ms recalls; P6 target-first (Logical screens then uncovered wall displays on the left, sources on the right), hold a lit source to clear a display, Scenes button in the top bar. Keep the formal verifier and specs passing and extend them.
  - branch: Messaiga/feat/q39-videowall-ui-3
  - Ryan 2026-12-22 grill Q19 order: after Q38 landed (c5d0fed).
  - dispatch: ctx_ff452a2dd91b (antigravity gemini-helium high, feature role)
  - Branch Messaiga/feat/q39-videowall-ui-3 at f51a36d passes just check (13 Mocha specs, 2446 verifier transitions / 632 states / 34 mutations caught). Ship stopped after 3 tries (exit 4) on one remaining gpt-6.3-astra review blocker: overlapping source presses (hold lit SRC1, tap SRC2 at 600-700 ms, then reach 800 ms before device confirms IN2) emit route IN2 followed by clear on the same display. Fix: call clearHoldMap("srcHolds") when routing in srcSlot Release (and optionally suppress clear when a different pendingRoutes entry exists) plus add the overlapping SRC1/SRC2 case to the spec and formal verifier. Also filed Q45 (needs-ryan) for post-Q41 hardware checks.
  - Claude 2026-12-22: fixed the last review block (route on Release cancels other srcHolds), spec + verifier invariant + boundary case; retrying ship.

## claimed

- **Q33** [feature] nhd-ctl 2.4.0: send IR, serial and CEC; listen for received IR, serial and CEC (2026-12-22)
  - Driver README Scope. Link ins NHD Send IR (infrared, API 8.2), NHD Send Serial (serial -b/-r/-n/-h, 8.2), NHD Send CEC (cec, 8.1); NHD Listen on/off per endpoint or group (matrix infrared2 set <ep> api, serial2 on 600-series, config set device cec notify, 6.5/6.6/12.2); one link out -> NHD Received with {endpoint, kind, format, data} from notify irinfo/serialinfo/cecinfo. Events, not state. After the 2.3.0 Zones item lands. IR and serial stay built, not proven on hardware.
  - branch: Messaiga/feat/q33-nhd-send-listen
  - Ryan 2026-12-22 grill Q19 order: next after Q32 landed (d036e9d).
  - dispatch: ctx_b59b23e4a2dc (antigravity gemini-helium high, feature role)

## queued

- **Q34** [feature] nhd-ctl 2.5.0: reboot controller, endpoints and zones (2026-12-22)
  - Driver README Scope. Link in NHD Reboot: controller (config set reboot) or a list of encoders, decoders or group:<name> (config set device reboot, API 5.1). Publish per-endpoint rebooting state cleared when the endpoint is seen online again, for the Service page countdown. After 2.4.0.
- **Q35** [feature] nhd-ctl 2.6.0: Multiview (2026-12-22)
  - Driver README Scope. Every API section 11 command and the 13.5 queries, with published Multiview state per decoder; simulator support. Built, not proven on hardware (no Multiview decoder on the bench). After 2.5.0, because every driver item edits nhd-ctl.json, generate.py, test.sh and lock-demo's generated tab.
- **Q40** [feature] Service and Home components: P7 reboot page and P1 status banner and Displays On/Off (2026-12-22)
  - ADR 0025. Service: categories Controller, All endpoints, Encoders, Decoders, Zones; every reboot is a 3 s hold; Rebooting m:ss until the endpoint is online. Home: banner online/offline and time since global.nhd.onlineSince, hold 2 s opens P8; Displays On/Off sends cec to every decoder and shows the decoders the NHD did not acknowledge within 15 s. After nhd-ctl 2.5.0.
- **Q41** [feature] lock-demo zones-first panel: generator layout, panel source and wiring (2026-12-22)
  - ADR 0025. tools/nhd_panel_layout.py builds the 9 pages (P1-P9, Multiview tab placeholder), lock-demo panel source and manifest regenerate, Room tab wires the new components and a second Lock screen instance LOCK2 for P8 with LOCK2_PIN. After the zones, videowall 3.0.0 and Service/Home items. Then Ryan runs a recorded bench pass per page.

## approved

## filed

- **Q3** [test] Confirm nr.ps1 on Windows, setup on macOS, and the Docker engine path (2026-12-20)
  - Ryan 2026-12-18: Windows confirmation will wait.
- **Q1** [test] E4 Boston hardware: rename CameraUSB to USB1-… so presentation modes work (2026-12-21)
  - From the 2026-12-16 redesign; checklist in sites/e4-boston/notes.md.
  - Ryan 2026-12-21: E4 Boston is a reference flow; backburner. Priority is nhd-ctl-pro v2 and lock-demo.
- **Q22** [feature] Move E4 Boston to the generated NHD driver tab (2026-12-21)
  - Grill 2026-12-21 Q2, ADR 0023. E4 Boston's NHD tab is hand-built (0 shared node IDs, 117 vs 262 nodes) and lacks Q13. On hold with E4 Boston; needs Ryan's approval and a hardware retest.
- **Q29** [bug] nhd-ctl driver test: a bare 'USB2-Camera' line intermittently reaches nhd_unparsed (CI arm64 flake) (2026-12-21)
  - CI run 50891258001 (main 7f78cb8, Q23, which did not touch the driver) failed on container-arm64 in just driver-test-all at drivers/networkhd/nhd-ctl/test.sh:972 (V10): unparsed was ['USB2-Camera', 'Row 1: OUT1-MAIN', 'zzz control line']. The runs before (ab69112) and after passed. 'USB2-Camera' comes from the alias-gap step at test.sh:511, where the sim alias set changes and discovery re-runs, so a config get name reply landed outside the parser's expected window. Find out whether that is a driver race (a real controller could do it too, so fix the driver and port per ADR 0023) or only a test race (wait for discovery to settle), prove it with repeated throttled runs of just driver-test-all, and do not widen V10's allowed list to hide it.
- **Q24** [followup] Extend drivers/*/apo-vx20-ucv2/test.sh to the full driver contract (Reference Driver Checklist bar 3) (2026-12-22)
  - Grill 2026-12-21 Q6 (Ryan: yes). Today it checks only startup and camera mode Gallery. Cover every link in, every State Changed topic, offline after reply silence and socket lost, and the unparsed debug staying empty; drivers/networkhd/nhd-ctl/test.sh is the template. Start after Q20 puts driver tests in CI.
  - Grill 2026-12-22 (ADR 0024): start by writing this driver's README ## Scope (In, Out, Non-goals, exit criteria), then extend the test to it.
- **Q25** [followup] Extend drivers/*/kodi/test.sh to the full driver contract (Reference Driver Checklist bar 3) (2026-12-22)
  - Grill 2026-12-21 Q6 (Ryan: yes). Today it checks only startup and Player.Open. Cover every link in, every State Changed topic, offline after reply silence and socket lost, and the unparsed debug staying empty; drivers/networkhd/nhd-ctl/test.sh is the template. Start after Q20 puts driver tests in CI.
  - Grill 2026-12-22 (ADR 0024): start by writing this driver's README ## Scope (In, Out, Non-goals, exit criteria), then extend the test to it.

## done

- **Q4** [bug] Make just check work in a fresh worktree: install components/ and palette/* node_modules when missing (or add an orca.yaml setup hook) (2026-12-20)
  - Found 2026-12-20 by ship: check failed in a new worktree on missing node_modules; every dispatched worker would hit it.
  - dispatch: ctx_80b848c980d6
  - branch: fix/q4-worktree-node-modules
  - shipped dd225cf; reviewed by gemini-4-neon via antigravity
- **Q2** [followup] Check whether the E4 Boston review-nit polish (2026-12-16 redesign) is still outstanding; queue each remaining nit or close this (2026-12-20)
  - dispatch: ctx_d6de12171eeb
  - ship: no other-family reviewer available (gemini-4-neon via antigravity: exit 0, no verdict (jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.); claude-opus-5-5 via antigravity: exit 0, no verdict (I'll review this read-only: check the links, commits and claims in the doc, and run the repo checks.))
  - ship: no other-family reviewer available (gemini-4-neon via antigravity: exit 0, no verdict (jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.); claude-opus-5-5 via antigravity: exit 0, no verdict (I'll review the diff read-only. I won't write a plan artifact, since this review changes nothing.))
  - branch: chore/q2-e4-boston-review-nits
  - shipped 1eef00b; reviewed by gemini-4-neon via antigravity
- **Q5** [bug] E4 Boston discovery should report aliases containing spaces as unrecognised and exclude them from routing (2026-12-21)
  - Q2 item 1. Add a sixth TX named IN3-West Hall to the five valid E4 aliases. Collect hostname → alias silently drops it. Assert a hostname-specific problem, no IN3 mapping and intact valid endpoints in sites/e4-boston/test.sh.
  - dispatch: ctx_470330e1dc73
  - branch: Messaiga/fix/q5-alias-spaces-unrecognised
  - shipped 6a76fbe; reviewed by gpt-6.3-astra via codex
- **Q7** [followup] Split E4 Boston NHD alias classification and count comparisons into short named JSONata steps (2026-12-21)
  - Q2 item 3. Classify each alias and Compare counts with NHD_INPUTS / NHD_OUTPUTS have 510 and 618 characters. Aim below 200 per expression and preserve versioned hostnames and blank count guards.
  - dispatch: ctx_24c03ea9c6f1
  - branch: Messaiga/feat/q7-split-nhd-jsonata
  - shipped ae9567c; reviewed by gpt-6.3-astra via codex
- **Q8** [followup] Assert the E4 Boston NHD problems debug status in sites/e4-boston/test.sh (2026-12-21)
  - Q2 item 5. Observe the node status through the Node-RED admin interface. Check red with the problem count on invalid discovery and green endpoints ok after DISC-CLEAR. Current checks only inspect global.nhd.problems.
  - dispatch: ctx_332fe10c47ab
  - branch: Messaiga/feat/q8-assert-nhd-debug-status
  - shipped f45d337; reviewed by gpt-6.3-astra via codex
- **Q9** [chore] Clarify the test-only scope of nr sim set in the device simulator README (2026-12-21)
  - Q2 item 7. The command table already says it replaces one top-level key. Make explicit that this is test data only and setting aliases replaces the entire map, so omitted entries disappear.
  - dispatch: ctx_b9b532803088
  - branch: Messaiga/chore/q9-sim-set-readme
  - shipped c010cbc; reviewed by gpt-6.3-astra via codex
- **Q6** [bug] E4 Boston should report no endpoints discovered after a silent config get name at startup (2026-12-21)
  - Q2 item 2. Seed empty nhd-ctl aliases before deploy. After the 3 s discovery window expect a visible problem even without an alias line. Verify a valid discovery clears it.
  - dispatch: ctx_14451acdeede
  - Fix complete on Messaiga/fix/q6-silent-config-no-endpoints (5c307a9): merged main (Q5), moved nhd.discovered reset post-pacing, and cancelled the 2.5s no-reply timer on first alias line; just check PASS and sites/e4-boston/test.sh 104 PASS, 0 FAIL, 2 SKIP. Stopped at the 3-try ship limit after 2 review blocks (both fixed) and 1 exit-5 merge; ready to re-run ship.
  - 2026-12-21 re-ship by Claude: review BLOCK (real): the silent-discovery timeout also fires on periodic rediscovery, so one unanswered config get name wipes previously valid endpoints/IDs. Fix: report the problem but keep the last confirmed map (AGENTS.md reply-derived state rule). Continue on branch Messaiga/fix/q6-silent-config-no-endpoints (5c307a9); retry count resets.
  - dispatch: ctx_fec81ea71d7a
  - branch: Messaiga/fix/q6-silent-config-no-endpoints
  - shipped 4fd3d54; reviewed by gpt-6.3-astra via codex
  - Ryan 2026-12-21: E4 Boston is a reference flow; backburner. Priority is nhd-ctl-pro v2 and lock-demo. Worker may still finish it; don't redispatch.
  - Restored: had already shipped before the 2026-12-21 backburner move.
- **Q10** [followup] Port E4 Boston NHD fixes Q5-Q8 into nhd-ctl (generator + test), then regenerate lock-demo (2026-12-21)
  - Found during Q5 (6a76fbe): drivers/networkhd/nhd-ctl/nhd-ctl.json, sites/lock-demo/flows/lock-demo.json, and palette/node-red-setup-wizard/lib/nhd-probe.js share the same ^(in|out|usb)(\d+)(?:-|$)/i pattern that accepts aliases with spaces.
  - Ryan 2026-12-21: nhd-ctl-pro v2 and lock-demo set the bar for future drivers; this hardens both.
  - Widened 2026-12-21 (reference review, checklist in drivers/README.md): also port Q6 silent-discovery problem that keeps confirmed endpoints, Q7 JSONata split (Classify each alias 824 chars, Compare counts 618; aim <=200), and Q8 NHD problems status assertion. Extend drivers/networkhd/nhd-ctl/test.sh to cover watchdog offline and socket lost, displayPower (CEC), inputPort (video_source_switch), notify re-query, endpointsOnline and NHD_INPUTS/NHD_OUTPUTS count mismatch; sites/e4-boston/test.sh is the template. Make the change in generate.py, then regenerate lock-demo's NHD tab (2x5x0).
  - dispatch: ctx_791c49fb9dda
  - Committed on Messaiga/feat/q10-port-e4-nhd-fixes (2a63d8a); just check and all 35 nhd-ctl simulator tests pass. ship exited 5 (needs rebase onto main 1e95132, which only touched QUEUE.md and drivers/README.md), and git rebase is blocked by a deny rule in this session.
  - 2026-12-21 Claude rebased onto main (d74d4af), driver test 35 PASS; re-running ship.
  - branch: Messaiga/feat/q10-port-e4-nhd-fixes
  - shipped 02450f4; reviewed by gemini-4-neon via antigravity
- **Q12** [feature] synctl deploy sets device tab env vars (NHD_IP) from sites/<site>/env.json (2026-12-21)
  - From the 2026-12-21 reference review. Today a bench deploy of lock-demo needs a hand-patched temp flow (.claude/HANDOFF.md). Mirror how panel build injects env.json into the .wtp; keep the committed flow on the 192.0.2.x placeholder.
  - Ryan 2026-12-21: dispatch it (approval given in chat).
  - dispatch: ctx_377e03ca496b
  - branch: Messaiga/feat/q12-synctl-device-env
  - shipped 8ff3a0d; reviewed by gpt-6.3-astra via codex
- **Q11** [followup] Add sites/lock-demo/test.sh: panel press through room tab and NHD tab to the simulator and back to ui feedback (2026-12-21)
  - From the 2026-12-21 reference review. Build on just dev-lock. Cover P2 unlock, P3 route and hold-to-clear, P5 scene, P6 vw change; assert simulator commands and runtime/nr state.
  - Kind corrected test -> followup 2026-12-21: this is a simulator harness, not a hardware check. Ryan asked to dispatch it.
  - dispatch: ctx_04764e631135
  - Branch Messaiga/feat/q11-lock-demo-test (head b466960) passes just test-lock (9 PASS, 0 FAIL, 0 SKIP) and just check (CHECK PASS). All three ship review findings from gpt-6.3-astra are fixed and verified (existing-container refusal, panel_wait retry, fresh NR_DATA, STARTED=1 before nr start, port moved 18894->18896, sim stop gated on READY=1). Stopped after 3 ship tries per instructions; re-run ship on Messaiga/feat/q11-lock-demo-test to review b466960 and merge.
  - 2026-12-21 Claude: reran just test-lock (9 PASS), rebased onto main, re-running ship.
  - branch: Messaiga/feat/q11-lock-demo-test
  - shipped fdc9d98; reviewed by gpt-6.3-astra via codex
- **Q16** [test] Confirm Q12 synctl tabEnv deploy on bench SYN-CTL: add "tabEnv": {"NHD_IP": "<real NHD-CTL IP>"} to sites/lock-demo/env.json, run runtime/nr synctl deploy lock-demo --new-project, confirm DEPLOY OK with committed sites/lock-demo/flows/lock-demo.json still on 192.0.2.10, run runtime/nr synctl status lock-demo (expect matches the live flows), confirm NHD comes online on the controller, then runtime/nr synctl rollback lock-demo. (2026-12-21)
  - 2026-12-21 Claude: tabEnv.NHD_IP=192.168.20.100 added to sites/lock-demo/env.json (NHD port 23 answers). Blocked before deploy: the SYN-CTL at .102 refuses HTTPS 443 but serves plain HTTP 80, and its clock reads 1970-01-01, so it looks rebooted or reset. env.json has tls: true. Needs Ryan: restore HTTPS on the controller, or decide to set tls: false.
  - 2026-12-21 Claude ran it on the bench. The SYN-CTL had moved to 192.168.20.100 (HTTPS works, tls stays true) and the NHD-CTL is at 192.168.20.102; env.json updated. synctl deploy --new-project: DEPLOY OK, 469/469 live nodes, live NHD_IP 192.168.20.102, committed flow still 192.0.2.10, status matches the live flows, global.nhd.online true, 7 endpoints discovered, problems []. synctl rollback restored project lock-demo (459 nodes) and deleted lock-demo-20261221-135139.
- **Q15** [chore] Clean lock-demo and component docs and make the reference pair validator-warning-free (2026-12-21)
  - From the 2026-12-21 reference review. notes.md says lock-screen 2.2.0, a 4-page panel with NHD_VW_LS1 and a 500 ms collapse (actual 2.3.0, 6 pages, 75 buttons, 2 s debounce); room tab info still lists P3 Routing and one P4; components/README lists nhd-videowall-ui 2.0.0 (file 2.0.1); split the 87-node P4-P6 group; teach validate_flow.py feedback-only and local paths (LOCK1_PIN, P*_MODE_*, P1_TITLE) and unused USB link ins so lock-demo has 0 warnings; make generate.py keep node order so regenerating the baseline is byte-identical.
  - Added 2026-12-21 after Q10: split the 14 driver JSONata steps still over 200 chars (Store nhd.videowallOutputs 462, Build the endpoint map 380, NHD: wscene2 window open 372, Build the alias → number lookup 365, NHD: wscene2 window move 350, NHD: wscene2 window adjust 320, NHD: scene set 304, NHD: vw change 298, and 6 more). Done when every change and switch JSONata rule in drivers/networkhd/nhd-ctl/nhd-ctl.json <=200 chars, then regenerate lock-demo.
  - Ryan 2026-12-21: dispatch it. The driver JSONata split moved to its own item (waits for Q13); Q15 no longer edits nhd-ctl.json.
  - dispatch: ctx_0bc52bfc327f
  - branch: Messaiga/chore/q15-reference-docs-and-warnings
  - shipped fae9359; reviewed by gpt-6.3-astra via codex
- **Q14** [chore] Amend the component function-node rule to allow one structured function node in stateful UI components (option B) (2026-12-21)
  - From the 2026-12-21 reference review. components/README.md says small, single-purpose; the reference components break it. Either split into named steps (paging, routing, feedback) or change the rule with the reason.
  - Ryan 2026-12-21 chose option B: amend the rule, do not split. In docs/style-guide.md (Component rules) and components/README.md, a stateful UI component may be one function node when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour; helper nodes stay small and single-purpose. Record the six helpers duplicated between nhd-matrix-ui and nhd-videowall-ui (readPosInt, readMs, displayLabel, sortedNumericKeys, parseRouteInput, clearAllHolds) and that sharing them waits for a third NHD UI component. Dispatch after Q15 lands (Q15 edits components/README.md).
  - dispatch: ctx_fbffadcd93ae
  - branch: Messaiga/chore/q14-component-rule-option-b
  - shipped 1b6f98f; reviewed by gpt-6.3-astra via codex
- **Q13** [followup] Separate published global.nhd from parser state and stage vw get until complete (2026-12-21)
  - From the 2026-12-21 reference review. Move _vwSection/_vwCurWall/_vwCurLscreen/_matrixSection out of the published object; commit lscreens/outputs/lscreenOutputs on the blank-line end (HANDOFF item 2); document every key nhd-matrix-ui and nhd-videowall-ui read, including lscreenOutputs, in drivers/networkhd/nhd-ctl/README.md.
  - Ryan 2026-12-21: dispatch it.
  - dispatch: ctx_8b939e252f80
  - Work complete on Messaiga/feat/q13-nhd-published-state (0a8760f): moved _vwSection/_vwCurWall/_vwCurLscreen/_matrixSection/discovered to global.nhd_parser (ADR 0022, style guide updated), switched Route by keyword to pure regex + 1-hop matrix headers + 3 core join buffers committing atomically on blank line, fixed trailing CRLF stripping in drv_nhd_011, documented full global.nhd contract in README and tab info, regenerated byte-identical nhd-ctl.json and 2x5x0 lock-demo.json (both 0 errors, 0 warnings), added Q13 tests in nhd-ctl/test.sh (DRIVER TEST PASS: nhd-ctl), wrote docs/skills/nhd-published-state.md, queued live hardware check as Q18. Blocked only by factory/ship/ship.py bug: MAX_DIFF=180_000 exceeds Linux MAX_ARG_STRLEN (131_072) when passing the 159 KB diff as a single argv to codex exec (OSError: [Errno 7] Argument list too long).
  - 2026-12-21 Claude: root cause is factory ship.py passing the review prompt as one argv string (Linux MAX_ARG_STRLEN 128 KiB) with MAX_DIFF 180,000. Fix on factory branch fix/ship-review-prompt-arg-limit (cfe02c6, failing test first, factory check green); ship/ is gated so Ryan lands it. Q13 branch 0a8760f rechecked: up to date with main, validator 0/0 on driver and lock-demo, driver test 39 PASS, test-lock 9 PASS. Re-ship Q13 after the factory fix lands.
  - 2026-12-21 factory ship fix landed; re-running ship.
  - 2026-12-21 ship ran after the factory fix: codex BLOCK (legacy parser keys survive an in-place upgrade; two style-guide nits). Recovery worker in the same worktree. dispatch: ctx_e6e966a7de27
  - branch: Messaiga/feat/q13-nhd-published-state
  - shipped f38db9f; reviewed by gpt-6.3-astra via codex
- **Q18** [test] Confirm live NHD-CTL vw get, scene get and wscene2 get blank-line end behavior (Q13). Steps: enable DEBUG_RAW=true on NHD-CTL-PROv2 Control tab, run NHD Discover and NHD Poll Now, inspect raw replies and global.nhd / global.nhd_parser. Expected: no blank line between header/names or between vw get rows; one trailing blank line commits scenes, wscenes, lscreens, outputs, lscreenOutputs and videowallOutputs cleanly, and global.nhd contains no _vwSection/_vwCurWall/_vwCurLscreen/_matrixSection/discovered keys. (2026-12-21)
  - Ryan 2026-12-21: Claude runs this on the lock-demo bench once Q13 lands.
  - 2026-12-21 Claude on the lock-demo bench (NHD-CTL 192.168.20.102, SYN-CTL .100). Raw replies: scene get 'scene list:\r\n TestVW-Split TestVW-Combined\r\n\r\n', wscene2 get 'wscene2 list:\r\n TestVW-Windows\r\n\r\n', vw get 'Video wall information:\r\nTestVW-Combined_Full IN1-Media\r\nRow 1: OUT1-TL OUT2-TR\r\nRow 2: OUT3-BL OUT4-BR\r\n\r\n\r\n' (vw get ends with TWO blank lines; the simulator reproduces that). Deployed Q13 in place (DEPLOY OK, 498 nodes, kept live). global.nhd has no legacy keys after upgrading from the Q10 flow; nhd_parser holds discovered/matrixSection/vwSection; outputs, lscreenOutputs and videowallOutputs = displays 1-4 from Row lines; 131 samples over 70 s (two polls): never empty, one distinct state.
- **Q20** [followup] Run just driver-test-all and just test-lock in CI next to tests/verify.sh (2026-12-21)
  - Grill 2026-12-21 Q3 (Ryan: yes). List both in tests/check.sh --list as slow, not run locally. E4 Boston's test-e4 stays out while it is on hold.
  - dispatch: ctx_c73c2a044b49
  - branch: feat/q20-ci-behaviour-tests
  - shipped bff9ea7; reviewed by gemini-4-neon via antigravity
- **Q21** [followup] check.sh fails when a generated driver tab drifts from its generator (lock-demo NHD tab, 2x5x0) (2026-12-21)
  - Grill 2026-12-21 Q2, ADR 0023. Compare the site's generated device tab with generate.py output, ignoring the site's tab env values and cross-tab links. Hand-built tabs (E4 Boston) are not checked.
  - Ryan 2026-12-21: dispatch it. Held behind Q20 (both edit tests/check.sh) and the 2-workers-per-project cap; next slot after Q13 lands goes to Q17, then Q21, then Q19.
  - dispatch: ctx_b15d47d4e02c
  - ship: no other-family reviewer available (gemini-4-neon via antigravity: exit 0, no verdict (jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.); claude-opus-5-5 via antigravity: exit 0, no verdict (I'll review the change read-only. Starting with the check harness and the new test.))
  - branch: feat/q21-generated-tab-drift-check
  - shipped 38f687e; reviewed by gemini-4-neon via antigravity
- **Q17** [followup] Split the 14 nhd-ctl JSONata steps over 200 chars (after Q13 lands) (2026-12-21)
  - Split out of Q15 on 2026-12-21 because Q13 is rewriting Store nhd.videowallOutputs in the same file. Longest: Store nhd.videowallOutputs 462, Build the endpoint map 380, NHD: wscene2 window open 372, Build the alias → number lookup 365. Done when every change and switch JSONata rule in drivers/networkhd/nhd-ctl/nhd-ctl.json is <=200 chars, generate.py reproduces it, and lock-demo is regenerated. Dispatch only after Q13 is done.
  - Ryan 2026-12-21: dispatch once Q13 lands.
  - dispatch: ctx_dd3c8ca95b83 (12 rules over 200 chars on main after Q13)
  - ship: no other-family reviewer available (gemini-4-neon via antigravity: exit 0, no verdict (jetski: no output produced — a tool required the "command" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. command(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.); claude-opus-5-5 via antigravity: exit 0, no verdict (I'll review this read-only: check the diff's assumptions against the generator, the checks and the downstream consumers.))
  - branch: refactor/q17-split-nhd-jsonata
  - shipped ad23d98; reviewed by gemini-4-neon via antigravity
- **Q19** [chore] Align drivers/README.md checklist and both node-red-flows SKILL.md files with the Q14 component rule (ADR 0021) (2026-12-21)
  - From Q14 (1b6f98f). drivers/README.md:29 (Reference Driver Checklist bar 4), skills/node-red-flows/SKILL.md:18 and skill-package/wyrestorm-node-red-flows/SKILL.md:18 still say every component function node stays small and single-purpose. Copy the shared wording from docs/style-guide.md:178. Dispatch after Q13 lands, since Q13 edits drivers/.
  - Ryan 2026-12-21: dispatch once Q13 lands.
  - dispatch: ctx_46321a97e845 (Antigravity gemini-helium medium: Codex near its usage limit, Ryan 2026-12-21)
  - branch: Messaiga/chore/q19-align-component-rule-wording
  - shipped d95b73b; reviewed by claude-opus-5-5 via antigravity
- **Q26** [test] Q17 bench check on lock-demo. Run NHD Discover with the configured IN1–2 and OUT1–5 aliases, then unlock P3, select IN2 and tap OUT5. Expect green endpoints ok, the exact aliases in global.nhd.endpoints, OUT5 showing IN2 after the poll and no NHD problems. On P4 choose a configured wall, activate a scene on P5 and route IN1 to its logical screen on P6. Expect the wall to show IN1 and feedback to stay selected after the next poll. (2026-12-21)
  - 2026-12-21 Ryan at the lock-demo bench panel with Q17 live (deploy 14:49, .wtp pushed), Claude logging global.nhd each second. Endpoints exact (IN1-Media, IN2-BYOD, OUT1-TL..OUT5), NHD problems green 'endpoints ok', problems [] and online true throughout. P3: OUT5 null -> in1 -> in2 after the poll; wall displays tap-route and hold-clear in Split. P5: Combined activated; P6: vw change Combined_Full -> in2 with its four displays following on the poll; re-activation reset Full to in1 as documented; Split-mode P6 single-display route (out4). Two bulk reverts (14:53:18, 14:55:59) confirmed by Ryan as his own presses.
- **Q27** [bug] Replace fixed 20 ms waits in nhd-videowall-ui and nhd-matrix-ui specs with waits for the expected message (2026-12-21)
  - CI run 50883908858 (Q17 merge, 2026-12-21) failed on macOS: 'P6 Combined scene shows only its Logical Screen and routes it on Push' saw ['Main','Laptop',1] instead of ['Full','Media',1] after await wait(20). Passed on the next macOS run and locally. 47 fixed waits in nhd-videowall-ui_spec.js, 36 in nhd-matrix-ui_spec.js. Wait on the received messages with a deadline instead; prove it by running each spec many times with CPU throttled (e.g. taskset/nice) and keeping assertions unchanged.
  - Ryan 2026-12-21: dispatch it; Q28 follows after it lands.
  - dispatch: ctx_ac85e9852c16 (antigravity gemini-helium high; Codex near its limit)
  - ship: no other-family reviewer available (no other-family reviewer seat in models.json)
  - ship: no other-family reviewer available (no other-family reviewer seat in models.json)
  - branch: Messaiga/fix/q27-spec-event-waits
  - shipped ab69112; reviewed by claude-sonnet-5-5 via antigravity
- **Q23** [followup] Formal verification skill for nhd-videowall-ui pending, timeout and hold logic (2026-12-21)
  - Grill 2026-12-21 Q5 (Ryan: yes). Model on verify-lock-screen-formal; run the real function code against a virtual timer table; add to check.sh. Start after Q13 and Q17 land. nhd-matrix-ui waits until this proves its cost.
  - Ryan 2026-12-21: dispatch it (Q13 and Q17 have landed).
  - dispatch: ctx_dcd46fb6feea (antigravity gemini-helium high; Codex near its limit)
  - ship: no other-family reviewer available (claude-opus-5-5 via antigravity: exit 0, no verdict (I'll review read-only: run the new verifier and the check, and confirm the claims against the repo.))
  - branch: Messaiga/feat/q23-videowall-ui-formal
  - shipped 7f78cb8; reviewed by claude-sonnet-5-5 via antigravity
- **Q28** [bug] nhd-videowall-ui: external scene change during active hold leaves stale decoder hold timer running (2026-12-21)
  - Found by verify-nhd-videowall-ui-formal (Q23). If TG1 is pushed while it is a decoder target (Split), an external refresh switches the active scene so TG1 becomes a Logical Screen (Combined) or empty, and TG1 is pushed again, avcomp_nvu_fn returns early (lines 378 / 385) without cancelling state.holds[1]. At CLEAR_HOLD_MS the stale hold timer fires clear on the old decoder. Release without a second Push also emits route for the old decoder. Repro: node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs --include-known-findings
  - Ryan 2026-12-21: dispatch after Q27 lands (both touch nhd-videowall-ui spec/component).
  - Ryan 2026-12-21: dispatch after Q27 (landed ab69112).
  - dispatch: ctx_8b96d358ad66 (antigravity gemini-helium high; Codex near its limit)
  - ship: no other-family reviewer available (claude-sonnet-5-5 via antigravity: exit 3, no verdict (RESOURCE_EXHAUSTED (code 429): Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 49h44m38s.","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"0615a32b-70a7-4ddc-b10a-af1dbda79077-5"}))
  - ship: no other-family reviewer available (claude-sonnet-5-5 via antigravity: exit 3, no verdict (RESOURCE_EXHAUSTED (code 429): Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 49h43m47s.","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"42ba6231-5e91-4c43-916d-15374225db35-1"}))
  - ship: no other-family reviewer available (claude-sonnet-5-5 via antigravity: exit 3, no verdict (RESOURCE_EXHAUSTED (code 429): Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 49h42m57s.","status":"RESOURCE_EXHAUSTED","error_code":429,"code_kind":"http","retryable":true,"error_id":"437693f9-ccbe-47af-afb3-f240100c9fb3-1"}); gpt-6.2-sol via codex: exit 1, no verdict (explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at 5:00 PM.
  - branch: Messaiga/fix/q28-videowall-stale-hold
  - shipped 51ba781; reviewed by skipped (--no-review, Ryan)
- **Q36** [feature] runtime/nr synctl watch <site>: record controller debug output for bench passes (2026-12-22)
  - ADR 0024 exit criteria. Turn DEBUG_RAW on via the deploy-time tab env override (ADR 0020) only for the session, subscribe to the editor's debug stream, and write timestamped messages from NHD raw replies (the NHD-CTL echoes each accepted command) to --out FILE. Read-only apart from the debug toggle; restore it on exit. Test against a scratch container, never real hardware. Update justfile and README System requirements if needed. Prior art: ~/.local/share/node-red-portable-bench/watch_comms.py.
  - Ryan 2026-12-22 grill Q19: dispatch.
  - dispatch: ctx_fd7c2d8429f2 (antigravity gemini-helium high, feature role)
  - Branch Messaiga/feat/q36-synctl-watch (0fcdc05, rebased on main 0d32723): synctl watch implemented with stdlib RFC 6455 /comms client, pre-watch backup, 60/60 unit tests, scratch Node-RED 4.0.9 container proof (duration + SIGINT), docs/skills/synctl-watch.md, justfile/nr/nr.ps1 updates; hardware check filed as Q42. Still blocked after 3 ship tries by 2 codex review findings: (1) tools/synctl.py:1109-1110,1144 project switch between active_project() and read_flows() could toggle DEBUG_RAW on the wrong project; (2) tools/synctl.py:1181 out_path.open("w") silently truncates an existing --out file (use "x" or require --overwrite).
  - Claude 2026-12-22: fixed both review blocks in a997e94 (refuse existing --out before any write; refuse project switch between active_project and read_flows), 62/62 synctl tests, CHECK PASS. Retrying ship.
  - branch: Messaiga/feat/q36-synctl-watch
  - shipped 860df1a; reviewed by gpt-6.3-astra via codex
- **Q42** [test] Verify runtime/nr synctl watch <bench-site> --out /tmp/q36-bench.log against a real SYN-CTL (HTTPS wss:// with self-signed cert and web login token) and NHD-CTL: trigger a matrix route or discovery command on the panel, confirm timestamped "NHD raw replies:" lines appear in the log and stdout, press Ctrl-C, confirm "restored previous flows and verified" prints, and confirm DEBUG_RAW is back to false with no new Node-RED project commit. (2026-12-22)
  - Claude 2026-12-22 on the bench (SYN-CTL 192.168.20.102 HTTPS, NHD 192.168.20.100): watch backed up 498 nodes, enabled DEBUG_RAW, recorded 38 timestamped NHD raw replies lines (discovery, scene/wscene2 lists, matrix video/audio, devicelist, vw get) to /tmp/q42-bench.log and stdout; SIGINT -> 'restored previous flows and verified', exit 0. Afterwards DEBUG_RAW false, flow rev identical to before, no new project commit (latest still c36c0a0 09:52 deploy).
- **Q32** [feature] nhd-ctl 2.3.0: Zones (Console display groups) and online-since (2026-12-22)
  - ADR 0024/0025, driver README Scope. Discover each decoder's Console display group from config get devicejsonstring (API 13.2, Appendix A), publish global.nhd.groups {<name>: [out<n>...] in sequence order}, accept group:<name> wherever the driver takes a decoder list (route, breakaway, sinkpower, cec, later reboot) and send one command covering the group. Also publish global.nhd.onlineSince (ms epoch, set when the Watchdog sees the NHD come online, cleared offline) for the P1 status banner. Simulator profile gets groups. Regenerate lock-demo's tab (ADR 0023). Bench: Ryan creates a Console display group.
  - Ryan 2026-12-22 grill Q19: dispatch.
  - dispatch: ctx_2c861447b8b2 (antigravity gemini-helium high, feature role)
  - branch is Messaiga/feat/q32-nhd-zones (Orca adds the prefix)
  - branch: Messaiga/feat/q32-nhd-zones
  - shipped d036e9d; reviewed by gpt-6.3-astra via codex
- **Q43** [test] Bench: verify nhd-ctl 2.3.0 Zones (config get devicejsonstring, global.nhd.groups, group:<name>) and global.nhd.onlineSince. Steps: 1) In NetworkHD Console, create a display group (e.g. BenchZone) with at least two decoders in non-numeric sequence order. 2) Deploy lock-demo (or nhd-ctl 2.3.0) with DEBUG_RAW=true and trigger NHD Discover. 3) Confirm the raw reply format of config get devicejsonstring (header spacing before [, line endings, TX ungrouped entries, combined TRX if present, closing ]) and update docs/style-guide.md quirks table if it differs from Appendix A. 4) Check global.nhd.groups matches the Console group in sequence order and global.nhd.onlineSince is a ms epoch integer. 5) Send msg.output='group:<BenchZone>' on Route, Clear, Sink power, and Display on/standby; confirm each sends one command listing every decoder in sequence order and unknown group reports 'unknown group ...' with nothing sent. 6) Disconnect the NHD briefly and confirm global.nhd.onlineSince clears to null, then sets to a new ms epoch on reconnect. (2026-12-22)
  - Claude 2026-12-22: 2.3.0 deployed to the bench (10:06). Proven: groups Bar [out5] and Wall [out1-out4] discovered; group:Bar route via a temporary inject sent 'matrix set IN2-BYOD OUT5' then 'matrix set IN1-Media OUT5', state followed, no problems, nothing unparsed (log ~/.local/share/node-red-portable-bench/q43-group-route.log); devicejsonstring format confirmed (style guide). Committed flow redeployed after. Left for Ryan: onlineSince across an NHD disconnect/reconnect (unplug or power-cycle the NHD). Note the SYN-CTL clock reads 1970-08-10, so onlineSince is a 1970 timestamp; durations are still right.
  - Claude 2026-12-22: NHD power-cycled by Ryan. Watchdog marked offline at 10:12:17 and cleared onlineSince to null; back online at 10:12:40 with a new onlineSince 211 s after the old one (matches time since the 10:09 deploy); no problems. All Q43 checks done.
- **Q38** [feature] nhd-zones-ui component for P3 Zones and P9 Zone displays (replaces nhd-matrix-ui) (2026-12-22)
  - ADR 0025. Stateful UI component per ADR 0021 with a spec per behaviour and a formal verifier (ADR 0024). Target-first: zones (All Displays first, wall decoders excluded) on the left, sources on the right; lit sources with counts; hold a lit source to clear; hold a zone to open P9; P9 whole zone and each display, Display On/Off, Zone On/Off. After the 2.3.0 Zones driver item. Delete nhd-matrix-ui in the same wave once lock-demo uses this.
  - Ryan 2026-12-22 grill Q19 order: next after Q32 landed (d036e9d).
  - dispatch: ctx_08830aff1ea3 (antigravity gemini-helium high, feature role)
  - branch: Messaiga/feat/q38-nhd-zones-ui
  - shipped c5d0fed; reviewed by gpt-6.3-astra via codex
- **Q37** [followup] Scope sections for Watchdog, Hold-press, Expect-confirm and nhd-videowall-ui (2026-12-22)
  - ADR 0024 and AGENTS.md Scope rule. Write each component's ## Scope (In, Out, Non-goals, exit criteria) in components/README.md from what it does today; nhd-videowall-ui's In list follows ADR 0025. Skip nhd-matrix-ui, which the zones component replaces. Docs only.
  - Ryan 2026-12-22: dispatch next, when Q33 or Q39 frees a worker slot (2 per project). Leave nhd-videowall-ui's Scope to Q39, which rewrites that component and its README entry; Q37 covers Watchdog, Hold-press and Expect-confirm.
  - Slot freed by Q39.
  - dispatch: ctx_272ee77bce33 (antigravity gemini-helium medium; docs only)
  - Scope sections added for Hold-press, Expect-confirm and Watchdog in components/README.md on Messaiga/docs/q37-component-scopes (all checks pass). Try-3 review blockers fixed in latest commit; ship stopped at 3-try limit. Ready for one final ship pass or Ryan sign-off on unfinished-spec gaps.
  - Claude 2026-12-22: final ship pass after d0d322b.
  - branch: Messaiga/docs/q37-component-scopes
  - shipped af8ab3f; reviewed by gpt-6.3-astra via codex
