# Control drivers are copy-on-import, pure device tabs under drivers/

Reusable **Control drivers** live under `drivers/<category>/<model>/` (sorted by product category: `networkhd`, `matrix`, `presentation`, `cameras`, `conferencing`, `media-players`). Each driver is a single-tab, pure device-control flow (`<model>.json`) with `Watchdog` embedded, a unique node-ID prefix (`drv_<model>_`), a `README.md`, and an isolated simulator `test.sh`. Unlike `components/` in [0008](0008-components-embedded-per-site.md), Control drivers are versioned copy-on-import templates with no site-vs-driver drift check, because real sites legitimately customize device tabs (for example, adding site-specific remote buttons). `tools/validate_flow.py --driver` enforces pure device control (no touch panel nodes, single tab) while allowing unwired `* State Changed` link-outs and public link-ins. For variable-size matrices such as NetworkHD, a deterministic single-tab generator (`generate.py`) sizes the tab's test controls to `N × M × U` because Node-RED cannot hide or show canvas nodes at runtime from environment variables.

## Considered Options

- **Site-vs-driver drift checking (like `components/`):** rejected, because sites often add site-specific remote buttons or trim unused commands on a device tab, and fighting a drift check would discourage reuse.
- **Pre-built max-size tab with disabled nodes (`"d": true`):** rejected, because Node-RED still renders disabled nodes dimmed on the canvas, creating clutter.
- **Separate test tab for larger matrices:** rejected, because keeping all controls for one device on its single Device tab is cleaner to navigate and import.
