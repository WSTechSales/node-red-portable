---
name: verify-lock-screen-formal
description: "Formally verify the Lock screen component (components/lock-screen.json, node avcomp_ls_fn) by running its real code over every reachable keypad state, every PIN and MAX_TRIES 1..5, and two-keypad interleavings. Use after any change to the lock screen or its docs."
disable-model-invocation: true
---

# Formally verify the Lock screen

## Target and harm

- **Target:** `components/lock-screen.json`, function node `avcomp_ls_fn` (`Check keypad entry`): its `initialize` and `func` source. Behaviour is documented in `components/README.md` and `docs/style-guide.md` ("Lock screen").
- **Promise:** the protected page opens only on Enter with exactly the PIN. The `MAX_TRIES`-th consecutive wrong 4-digit entry sends the return page and resets the strikes. A short Enter never costs a strike, digits past the fourth are ignored, an invalid PIN config blocks the keypad, and two keypads never touch each other.
- **Harm if broken:** someone opens a protected room page without the PIN, a keypad locks out early or never, or one keypad's presses change another keypad's state.

## Tool and why

A Node.js script ([scripts/verify_lock_screen.mjs](scripts/verify_lock_screen.mjs)) pulls `initialize` and `func` out of the JSON and runs them in a `node:vm` sandbox with stub `context`, `env` and `node`. It checks the real code, not a copy. The function has no timers and its whole memory is `{entry, strikes}`, so exhaustive search over that state is a complete proof and needs no TLA+ or solver. Node is already a required tool for `components/`.

## Properties (P1 to P5)

- **P1.** The unlock page and the `unlocked` event are sent if and only if Enter is pressed with `entry === PIN`.
- **P2.** The return page and `lockout` are sent exactly on the `MAX_TRIES`-th consecutive wrong 4-digit entry. Strikes then reset to 0, and `strikes` stays in `0..MAX_TRIES-1`. Unlock also resets strikes.
- **P3.** A short Enter and a digit past the fourth produce no output and change nothing. Strikes change only on a wrong 4-digit Enter or unlock.
- **P4.** For any PIN outside `^[1-9]{4}$`, `initialize` blocks the keypad with `PIN config error` and no key produces output.
- **P5.** Presses for another `LOCK` number, malformed paths, non-`Push` events and non-string paths change nothing. Two instances fed every key behave as if each saw only its own keypad.
- Also checked on every press: the exact display, masking (`MASK`), `text2` and event output against a small spec function in the script.

## Bound and why it covers the state space

| Tier | Covers | Bound |
| --- | --- | --- |
| Reachable states | Every key at every state reachable from power-up. | **No length bound.** The keypad state is `entry` (0 to 4 digits from 1-9, 7381 values) times `strikes` (0 to `MAX_TRIES-1`). The search walks all of it to a fixed point, about 7381 x `MAX_TRIES` states per config, and checks every key at every state. Each next state was also checked, so every key sequence of any length is covered by induction. |
| PIN patterns | 15 PINs, one per equality pattern of the four positions (`1111` to `1234`), each with `MAX_TRIES` 1..5. | The code only appends digits and compares the entry to the PIN as a string, so renaming digits is a symmetry. This is an argument, not a proof by the tool (see below). |
| Every PIN | All 6561 PINs x `MAX_TRIES` 1..5, all 11 keys. | Bounded: entries are empty, the PIN prefixes, the PIN, two one-digit changes at each position, and unrelated entries, at strikes 0 and `MAX_TRIES-1`. This backs the symmetry argument on every digit. |
| Attempt sequences | Judged from outputs only, with a hand count of consecutive wrong entries. Five whole attempts (right, wrong, short Enter, overtyped wrong, delete-and-fix). | Every sequence of `MAX_TRIES+1` attempts, so a lockout, the reset after it and one more attempt are all seen. |
| Invalid PINs | 15 chosen bad values plus every string up to 5 characters over `0 1 9 a space`. | All keys to depth 4 for the chosen values, one press per key for the strings. State stays blocked, so depth adds nothing. |
| Two instances | `LOCK1`/`LOCK2` with different PINs, with the same PIN, and `LOCK1`/`LOCK11` (prefix trap). Every key goes to both. | Foreign presses are a no-op in every state of the reachable tier (all lengths). On top: every interleaving to 4 presses and every interleaving of 8 attempts. |

The bound is the state space, not a guess at a trace length. `MAX_TRIES` above 5 only adds more strike levels to the same walk.

## Assumptions and out of scope

- The symmetry across digits (see above) and across `MAX_TRIES` above 5.
- Node-RED gives each subflow instance its own function-node context, and resolves the subflow `env` vars as the script's `env` stub does. The wiring of `ui command` Push into the node is not modelled.
- Not run: the `MAX_TRIES` fallback to 3 for a non-positive or non-integer value (the spec function states it, no check drives it), timing, the stand-in and panel files.
- The `MASK`, `UNLOCK_PAGE` and `RETURN_PAGE` values are fixed at `true`, `P3` and `P1`, except that `MASK` is also run as `false` and `"false"`.

## Coverage record

- **Covered file:** `components/lock-screen.json` (`avcomp_ls_fn`: `initialize`, `func`).
- **Sync commit:** `7d3204a`.

When the covered code changes after that commit, re-read this skill's properties against the new code, update the script, and move the sync commit forward only after the check and the self-test below both pass.

## How to run

From the repo root:

~~~bash
node .claude/skills/verify-lock-screen-formal/scripts/verify_lock_screen.mjs
~~~

Takes about 50 seconds. `bash tests/check.sh` runs it as the `lock-screen-formal` row.

- **Pass:** prints `PASS: ...` with the counts and exits 0.
- **Fail:** prints `COUNTEREXAMPLE FOUND:` with the config, the keys from power-up (or the start state) and the broken property, and exits 1. Read it as a keypad story: "with PIN 1234 and 3 tries, pressing K1 K2 K3 K9 Enter unlocked".
  - If the component's contract changed on purpose, edit the `spec` and `violation` functions and the properties above, then rerun. Update `components/README.md` and the style guide too.
  - Otherwise fix `components/lock-screen.json` and run `cd components && npm test`.
  - Do not loosen a property to make a counterexample pass.

## Self-test

~~~bash
node .claude/skills/verify-lock-screen-formal/scripts/verify_lock_screen.mjs --self-test
~~~

Applies 17 deliberate breaks to the extracted code in memory (unlock on 3 matching digits, off-by-one lockout, strikes surviving lockout, short Enter counting, a fifth digit accepted, a PIN rule that allows 0, a keypad that reads other keypads, and others). Every one must be caught, in about 30 seconds. It reports a stale break if the text it edits has moved. Run it whenever you change the script or the component. Add a break to `MUTANTS` for each new rule.
