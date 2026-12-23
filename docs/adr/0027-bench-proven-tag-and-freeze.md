# A bench tag marks what works on the rack, and features wait for it

Merging to `main` means the tests and a second model's review passed. It does not mean the flow worked on a real controller and panel. Decided by Ryan in the 2026-12-23 maintenance grill.

**Bench tag.** `bench-YYYY-MM-DD` is an annotated git tag on the exact commit that passed on the **Bench controller**. The newest one is the stable version of the **Reference site**.

1. An agent deploys the flow and pushes the panel from one clean commit, and records its hash.
2. Ryan runs [the bench session](../../sites/lock-demo/bench.md) while `runtime/nr synctl watch` records it.
3. An agent checks the log against the session, and writes each result in `sites/lock-demo/notes.md`.
4. The agent tags the deployed commit only when all 9 pages pass. A fix after a failure is a new commit, so it needs a new deploy and a full session.

**Freeze.** Until the first bench tag, lock-demo, the NHD driver and the NHD panel components take only bug fixes. After it, a **Site** with more than three open bench tests gets no new features until the count drops to three.

**Item size.** One queue item changes one driver, **Component** or **Site**. Regenerated JSON goes in its own commit, so a reviewer can read the hand-written change first.

Reason: every feature in lock-demo's **Scope** was built by 2026-12-22, but no page had a recorded pass for its current design. The routing pages had already been rebuilt once (ADR 0026) after one look at the bench.

## Considered options

- **A `testing` and a `stable` branch, as Project Bluefin has:** rejected. A tag gives the same answer without a second branch to merge.
- **Hold merges until the bench passes:** rejected. Work would stop whenever the rack is out of reach.

## Consequences

- One bench session replaces the separate bench tests in the queue.
- IR, serial, and raw CEC send and listen stay **built, not proven on hardware** (ADR 0024) until a device is attached to the bench. They do not block the bench tag, but the driver is not **Finished** without them.
- `tools/nhd_panel_layout.py` keeps its 18-button limit per page. The experiment to exceed it is dropped.
