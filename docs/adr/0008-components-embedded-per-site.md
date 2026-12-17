# Each site flow embeds its own copy of the components

Every site flow carries a copy of each component subflow it uses, so a site is one importable file for SYN-CTL `Import > Replace` with no build step and nothing to install on the controller. This serves the goal of ready-to-go **Control drivers** for products that load onto a SYN-CTL-FL10 and need only env var configuration. `tools/validate_flow.py` compares each embedded copy with `components/` and reports version drift.

## Considered Options

- Installing components as a palette package on the controller: not chosen, because a control driver would then depend on a custom palette being installed on each controller first.
