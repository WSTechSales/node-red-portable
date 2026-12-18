# Site folder template

Copy this directory to sites/<site-name>/ for each new job:

~~~bash
cp -R sites/_template sites/<site-name>
~~~

After copying, replace this README with a short summary of the site (or delete it), and delete `panels/example-panel.json` once the real panel manifests are in place: `runtime/nr panels` loads every manifest in `panels/`, so a leftover example shows up on the stand-in page. Copy `env.example.json` to `env.json` (gitignored) when the site has a panel source.

## Folder layout

- flows/ — Node-RED flow JSON files for this site. Whenever you export from the local Node-RED editor (runtime/nr export), save the export here with a date in the filename (for example, <site-name>-YYYY-MM-DD.json) and always edit from the latest export.
- panels/ — Panel sources (`<panel>.panel.json`, committed, credentials blank) and the manifests (`<panel>.json`) generated from them, used by tools/validate_flow.py (--panel) and the local stand-in palette. `<panel>.wtp` build outputs are gitignored.
- env.json — gitignored; the real SYN-CTL address and panel login that `runtime/nr panel build` injects into the .wtp. Copy env.example.json. While `nodeRed.host` is still the `192.0.2.1` placeholder, the build writes `<panel>.preview.wtp` (Designer preview only, never push it). `nodeRed.username` / `password` (a SYN-CTL web interface account, made under Access Control) let `runtime/nr synctl` deploy to it; `agentDeploy: true` marks a Bench controller that agents may deploy to without asking (ADR 0016). `devices.touch-panel.host` is the panel's own IP.
- notes.md — Site details: room list, devices (model, prefix, env var, firmware, API doc), panel tpId values, device commands with their API sources, and open questions.

## Panel source and manifest

With a panel design, work from the panel source:

~~~bash
runtime/nr vendor                                    # once: unpack the plugin and touch-ctl-cli
runtime/nr panel import <file.wtp> <site-name>       # a .wtp becomes panels/<panel>.panel.json (credentials blanked) + manifest
runtime/nr panel build <site-name>                   # panels/<panel>.panel.json + env.json -> gitignored panels/<panel>.wtp + manifest
runtime/nr panel push <site-name>                    # push the built .wtp to the panel via Synergy Designer (Designer running, nothing unsaved; Bench controller or --yes)
~~~

On Windows PowerShell: `.\runtime\nr.cmd panel build <site-name>`. Never edit a generated manifest; `tests/check.sh` fails when it differs from its panel source.

For a flow-first job with no panel source yet, write the manifest by hand. Each file in panels/<panel>.json maps a panel tpId to its button and slider paths, types ("Button" or "Slider"), and valid status IDs (matching the button statuses in the .wtp design; default two-state buttons use 1 = standby, 2 = selected):

~~~json
{
  "tpId": "1",
  "buttons": {
    "BTN1-1": { "type": "Button", "statuses": [1, 2] },
    "BTN1-2": { "type": "Button", "statuses": [1, 2] },
    "BTN1-3": { "type": "Button", "statuses": [1, 2] },
    "VOL": { "type": "Slider", "statuses": [1] }
  }
}
~~~

When manifests change, load them into the stand-in (from the workspace root):

~~~bash
runtime/nr panels sites/<site-name>
~~~

On Windows PowerShell: `.\runtime\nr.cmd panels sites\<site-name>`.
