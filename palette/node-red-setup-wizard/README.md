# node-red-setup-wizard

Back to [README](../../README.md). See also [NHD-CTL Control driver](../../drivers/networkhd/nhd-ctl/README.md), [Runtime CLI reference](../../runtime/README.md), and [ADR 0014](../../docs/adr/0014-setup-wizard-deploys-stored-driver.md).

Browser **Setup wizard** plugin for Node-RED (`>= 4.0.0`, Node `>= 18`, no runtime dependencies).

## What it does

When the local container is running, open `http://127.0.0.1:1880/setup-wizard/` to:

1. Probe an NHD-CTL controller (or the `nhd-ctl` **Simulator**) by IP address to discover endpoint counts.
2. Set `NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS`, and `DEBUG_RAW` on the stored **Control driver** tab (`drivers/networkhd/nhd-ctl/driver.json`).
3. Deploy the driver tab into local Node-RED (`upsert`, preserving unrelated tabs).

The wizard deploys the stored driver as-is without resizing test groups. To generate a sized flow with custom group counts, run `just nhd-generate` (`drivers/networkhd/nhd-ctl/generate.py`).

## Tests

```bash
npm test --prefix palette/node-red-setup-wizard
```
