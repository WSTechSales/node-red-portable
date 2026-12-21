# Sites follow their generated driver tab; hand-built device tabs port fixes to the driver

Reusable **Control drivers** live under `drivers/<category>/<model>/`, one single-tab, pure device-control flow (`<model>.json`) per product with `Watchdog` embedded, a unique node-ID prefix (`drv_<model>_`), a `README.md` and an isolated simulator `test.sh`. `tools/validate_flow.py --driver` enforces pure device control (no touch panel nodes, one tab) and allows unwired `* State Changed` link outs and public link ins. A variable-size driver such as NetworkHD has a deterministic generator (`generate.py`) that sizes its test controls to `N × M × U`, because Node-RED cannot show or hide canvas nodes from env vars.

A **Site** uses a driver in one of two ways, decided by Ryan in the 2026-12-21 maintenance grill:

- **Generated driver tab.** The site's **Device tab** comes from the driver or its generator (lock-demo's NHD tab, 2x5x0). It is regenerated whenever the driver changes, keeping the site's tab env values and cross-tab links, and `tests/check.sh` fails when it drifts from what the generator produces. Site customisation lives on the **Room tab**, never on the generated tab.
- **Hand-built device tab.** The site built its own tab for the device (E4 Boston's NHD tab, which shares no node IDs with the driver). It is not drift-checked, but a fix found in it is a defect in the driver too, and is ported to the driver and its test in the same piece of work (Reference Driver Checklist, `drivers/README.md`).

Reason: the **Reference site** (lock-demo) must show the **Reference driver** exactly, and fixes made only in one site's copy left the driver behind E4 Boston (Q5 to Q8, found 2026-12-21).

## Considered Options

- **Copy-on-import with no drift check for every site** (ADR 0012, 2026-12-17): dropped. Sites did customise device tabs, but the cost was a driver that fell behind the sites, and nothing showed it.
- **Drift-check every site against the driver:** rejected, because a hand-built tab shares no node IDs with the driver and cannot be compared or regenerated.
- **Pre-built max-size tab with disabled nodes (`"d": true`):** rejected, because Node-RED still draws disabled nodes on the canvas.
- **Separate test tab for larger matrices:** rejected, because keeping every control for one device on its one **Device tab** is easier to navigate and import.

## Consequences

- Moving E4 Boston to the generated NHD tab is a queue item, not part of this decision.
- The drift check for generated tabs is a code change for a normal PR.
