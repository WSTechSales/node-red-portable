# Drivers, components and the Reference site carry a written scope and can be finished

Every **Control driver**, **Component** and the **Reference site** has a `## Scope` section in its README with three lists, **In**, **Out** and **Non-goals**, and its **Exit criteria**. The Reference Driver Checklist (`drivers/README.md`) stays the quality bar. The Scope section is the completeness bar. Decided by Ryan in the 2026-12-22 maintenance grill.

An artifact is **finished** when every **In** item is built and its exit criteria pass. After that it takes only these changes:

- bug fixes
- quirks confirmed on hardware
- updates for a new revision of the device API
- regeneration from its source

A new feature needs a scope decision first: an ADR or an edit to the Scope section, with a minor version bump. Until then the feature is **Out**, never "planned".

Exit criteria include these, where they apply:

- A **Control driver** meets all eight bars of the Reference Driver Checklist. Its **In** list matches its "Commands Sent" table. Every **In** feature has one recorded bench pass.
- A stateful UI **Component** (ADR 0021) has a spec per behaviour and a formal verifier.
- A **Site** has a recorded bench pass for each **Page**: a command log taken while someone runs a written press script, checked against what the page must do, and noted in `notes.md`. "It looked right" is not a pass.
- A feature the bench cannot prove is marked **built, not proven on hardware**. It does not count as finished until a bench with the hardware proves it.

Reason: the Reference driver's only feature edge was a list of what another vendor's plugin does ("Q-SYS parity"), every row marked "planned". Nothing could ever be finished, and scope grew one reasonable addition at a time.

## Considered Options

- **Keep the Q-SYS parity table as the driver's scope:** rejected. It is someone else's list, and it has no "out" column.
- **Scope in a central document:** rejected. A scope beside the artifact is read by whoever edits it.
- **Quality checklist alone defines done:** rejected. It says when a driver is good, not when it is complete.

## Consequences

- The NHD driver, the **Lock screen** and lock-demo get Scope sections in the same change as this ADR. The other components (Watchdog, Hold-press, Expect → confirm, `nhd-videowall-ui`) get theirs in a queue item. APO and Kodi get theirs as the first step of Q24 and Q25.
- `runtime/nr synctl watch <site>` (a queue item) records the command log for bench passes. It turns `DEBUG_RAW` on through the deploy-time tab env override (ADR 0020) and records the controller's debug messages, because the NHD-CTL echoes each command it accepts.
