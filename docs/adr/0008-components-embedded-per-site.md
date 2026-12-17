# Each site flow embeds its own copy of the components

Every site flow carries a copy of each component subflow it uses, so a site is one importable file for SYN-CTL `Import > Replace` with no build step and nothing to install on the controller. `tools/validate_flow.py` compares each embedded copy with `components/` and reports version drift.

## Considered Options

- Installing components as a palette package on the controller: not chosen, because the site would no longer be a single file that imports with no install step.
