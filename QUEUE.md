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

- **Q2** [followup] Check whether the E4 Boston review-nit polish (2026-12-16 redesign) is still outstanding; queue each remaining nit or close this (2026-12-20)
- **Q4** [bug] Make just check work in a fresh worktree: install components/ and palette/* node_modules when missing (or add an orca.yaml setup hook) (2026-12-20)
  - Found 2026-12-20 by ship: check failed in a new worktree on missing node_modules; every dispatched worker would hit it.

## approved

## filed

- **Q3** [test] Confirm nr.ps1 on Windows, setup on macOS, and the Docker engine path (2026-12-20)
  - Ryan 2026-12-18: Windows confirmation will wait.

## done
