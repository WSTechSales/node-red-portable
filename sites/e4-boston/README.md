# E4 Boston Site

Back to [README](../../README.md). See also [Site template](../_template/README.md).

Node-RED AV control flow and touch panel contract for E4 Boston, rebuilt from `sites/e4-boston/source/E4 Boston v14.json`.

## Contents

- `flows/e4-boston.json` — v4-refactored 545-entry Node-RED flow (zero validator errors or warnings, deployable to SYN-CTL via Import > Replace).
- `panels/e4-boston.json` — touch panel manifest (`tpId: "1"`, 23 buttons across Home, Camera/Volume, and Kodi).
- `features.md` — full F1–F90 feature contract matching the v4-refactored flow.
- `notes.md` — device/panel inventory, API command reference, v4 refactoring notes, and Hardware checklist for Ryan.
- `check_features.py` — automated parity checker comparing `source/E4 Boston v14.json` against `flows/e4-boston.json`.
- `test.sh` — end-to-end simulator test harness exercising F1–F90 against `nhd-ctl` (seeded with E4's aliases through `runtime/nr sim set`), `apo-vx20`, and `kodi`; set `NR_CONTAINER` / `NR_PORT` to avoid clashing with a running container.
- `source/E4 Boston v14.json` — read-only original v14 reference export.

## Local Validation & Simulation

```bash
python3 tools/validate_flow.py sites/e4-boston/flows/e4-boston.json --panel sites/e4-boston/panels/e4-boston.json
python3 sites/e4-boston/check_features.py
bash sites/e4-boston/test.sh
```

Before deploying to the production SYN-CTL controller, set each tab's IP/URL environment variable in the tab properties (`NHD_IP`, `APO_IP`, `KODI_URL`) instead of leaving the `*-NOT-SET` placeholders, and check that `NHD_INPUTS` / `NHD_OUTPUTS` (`2` / `2`) match the system. Each device tab also has `DEBUG_RAW` (`bool`, default `false`); set it to `true` in that tab's properties and deploy to see the device's raw replies in the debug sidebar (`<PREFIX> raw replies`, gated by the `DEBUG_RAW enabled?` switch), and set it back to `false` before handoff.

## NHD endpoint naming

The NHD tab discovers endpoint aliases from the controller (`config get name`); no alias is stored in the flow. Name the endpoints in NetworkHD Console as `IN<n>...` (input, TX hostname), `OUT<n>...` (output, RX hostname) and `USB<n>...` (USB endpoint; TX, RX or TRX), for example `IN1-PRESENT`, `IN2-COLLAB`, `OUT1-MAIN`, `OUT2-COLLAB`, `USB1-Camera`. The room tab refers to them by number. `NHD problems` (the one active debug node) lists anything that does not fit.
