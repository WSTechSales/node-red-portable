# The setup wizard deploys the stored Control driver; sizing stays in generate.py

The `/setup-wizard/` page probes an NHD-CTL, then deploys `drivers/networkhd/nhd-ctl/nhd-ctl.json` exactly as committed, changing only the NHD tab's env vars (`NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS`, `DEBUG_RAW`). It replaces only the NHD tab unless the user opts into a full replace. Test groups sized to a rack come only from `generate.py` (`just nhd-generate` / `just nhd-deploy`). This keeps one generator, so a new driver group is written once and cannot drift between a Python copy and a JavaScript copy.

## Considered Options

- **A JavaScript copy of the generator inside the wizard:** built first and deleted, because every new driver group (video walls were next) had to be written twice and kept in step.
- **The wizard shelling out to `generate.py`:** rejected, because the Node-RED container has no Python.
