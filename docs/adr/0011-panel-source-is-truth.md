# The committed panel source is the source of truth for a panel

A touch panel's layout lives in the repo as `sites/<site>/panels/<panel>.panel.json`, the decrypted `.wtp` JSON with `device.ip`, `device.username` and `device.password` blanked (they are the SYN-CTL login). `runtime/nr panel build` injects the real values from the gitignored `env.json` and encrypts to a gitignored `.wtp`; `runtime/nr panel import` goes the other way. The **Panel manifest** is generated from the source, and `tests/check.sh` fails when it drifts or when a source carries a credential. A password anywhere else in the panel (for example on a trigger) cannot be restored by `build`, so `check` and `import` refuse it by name. When the SYN-CTL address is not known yet, `env.json` keeps the RFC 5737 placeholder `192.0.2.1` and `build` writes `<panel>.preview.wtp` with a warning, so a preview can never be mistaken for a pushable panel or reach a real device. A reviewer can diff the layout, the manifest can never disagree with the panel, and no secret or binary is committed. The cost is that a design made in Synergy Designer must be imported before it counts, and the first import normalises the file (the touch-ctl-cli round trip reorders keys and drops `.0` from whole-number floats).

## Considered Options

- Committing the encrypted `.wtp`: rejected, because it embeds the SYN-CTL login and cannot be diffed.
- Hand-written manifests as the only record, as before: kept only for flow-first jobs, because they drift from the real panel (E4 Boston's sample `.wtp` and manifest already disagree).
