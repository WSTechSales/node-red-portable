# E4 Boston Site

Node-RED AV control flow and touch panel contract for E4 Boston, rebuilt from `sites/e4-boston/source/E4 Boston v14.json`.

## Contents

- `flows/e4-boston.json` — v4-refactored 514-entry Node-RED flow (zero validator errors or warnings, deployable to SYN-CTL via Import > Replace).
- `panels/e4-boston.json` — touch panel manifest (`tpId: "1"`, 23 buttons across Home, Camera/Volume, and Kodi).
- `features.md` — full F1–F85 feature contract matching the v4-refactored flow.
- `notes.md` — device/panel inventory, API command reference, v4 refactoring notes, and Hardware checklist for Ryan.
- `check_features.py` — automated parity checker comparing `source/E4 Boston v14.json` against `flows/e4-boston.json`.
- `test.sh` — end-to-end simulator test harness exercising F1–F85 against `nhd-ctl`, `apo-vx20`, and `kodi`.
- `source/E4 Boston v14.json` — read-only original v14 reference export.

## Local Validation & Simulation

```bash
python3 tools/validate_flow.py sites/e4-boston/flows/e4-boston.json --panel sites/e4-boston/panels/e4-boston.json
python3 sites/e4-boston/check_features.py
bash sites/e4-boston/test.sh
```

Before deploying to the production SYN-CTL controller, set each tab's IP/URL environment variable in the tab properties (`NHD_IP`, `APO_IP`, `KODI_URL`) instead of leaving the `*-NOT-SET` placeholders.
