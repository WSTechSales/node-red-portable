# Site folder template

Copy this directory to sites/<site-name>/ for each new job:

~~~bash
cp -R sites/_template sites/<site-name>
~~~

## Folder layout

- flows/ — Node-RED flow JSON files for this site. Whenever you export from the local Node-RED editor (runtime/nr export), save the export here with a date in the filename (for example, <site-name>-YYYY-MM-DD.json) and always edit from the latest export.
- panels/ — Panel manifest JSON files (one per touch panel) used by tools/validate_flow.py (--panel) and the local stand-in palette.
- notes.md — Site details: room list, devices (model, prefix, env var, firmware, API doc), panel tpId values, and open questions.

## Panel manifest format

Each file in panels/<panel>.json maps a panel tpId to its button and slider paths, types ("Button" or "Slider"), and valid status IDs (matching the button statuses in the .wtp design; default two-state buttons use 1 = standby, 2 = selected):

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
