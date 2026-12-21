# Queue: node-red-portable

Lifecycle: filed → approved → queued → claimed → done, plus `needs-ryan` and
`queued-for-review`. Rules: ~/AI-Engineering/Projects/factory/docs/queue.md.
Edit with `just -f ~/AI-Engineering/Projects/factory/justfile queue-…` or by hand.

## needs-ryan

- **Q1** [test] E4 Boston hardware: rename CameraUSB to USB1-… so presentation modes work (2026-12-20)
  - From the 2026-12-16 redesign; checklist in sites/e4-boston/notes.md.

## queued-for-review

## claimed

## queued

## approved

## filed

- **Q3** [test] Confirm nr.ps1 on Windows, setup on macOS, and the Docker engine path (2026-12-20)
  - Ryan 2026-12-18: Windows confirmation will wait.
- **Q10** [followup] Tighten NHD alias whitespace regex outside E4 Boston (nhd-ctl, lock-demo, nhd-probe) (2026-12-21)
  - Found during Q5 (6a76fbe): drivers/networkhd/nhd-ctl/nhd-ctl.json, sites/lock-demo/flows/lock-demo.json, and palette/node-red-setup-wizard/lib/nhd-probe.js share the same ^(in|out|usb)(\d+)(?:-|$)/i pattern that accepts aliases with spaces.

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
