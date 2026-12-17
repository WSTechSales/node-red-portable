---
name: verify-lock-screen-formal
description: Check Lock screen 2 keypad transitions, PIN acceptance, navigation and timers after component or contract changes.
disable-model-invocation: true
---

Run `node .claude/skills/verify-lock-screen-formal/scripts/verify_lock_screen.mjs --self-test` from the repository root. An optional JSON path selects another export. Only run trusted Function code.

The checker executes initialization and input code with a virtual clock. It enumerates every 0–3 digit prefix at each pre-lockout strike count for the default three tries in both modes. It checks digit four, tap and hold, idle clearing, Back, Relock, foreign keys and every countdown tick. It also tests all 15 digit repetition patterns and nearby entries for all 6561 PINs at limits 1–5.

The self-test must reject every deliberate mutation. Investigate any assertion or stale mutation before delivery. These finite transition checks assume serialized events. Run the component tests for actual Node-RED timers and multi-instance isolation, then verify panel behavior separately.
