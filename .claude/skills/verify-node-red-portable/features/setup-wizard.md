# Setup Wizard

## Sub-features
- Probe an NHD controller for its aliases (`POST /setup-wizard/api/probe`)
- Generate the sized NHD driver flow (`POST /setup-wizard/api/generate`)
- Deploy it into the running container (`POST /setup-wizard/api/deploy`), replacing only the NHD tab unless `replaceAll` is set

## How to get to it (user POV)
A user opens `http://127.0.0.1:${NR_PORT}/setup-wizard/`, enters the controller IP, probes it, confirms the input/output counts, and deploys. The wizard deploys the stored `drivers/networkhd/nhd-ctl/nhd-ctl.json` and changes only the NHD tab's `NHD_IP`, `NHD_INPUTS`, `NHD_OUTPUTS` and `DEBUG_RAW` env vars (ADR 0014). The page calls the three JSON endpoints below; driving those is the same path minus the browser.

## Driving it (own container and port)
```bash
export NR_CONTAINER=nrp-verify-wizard NR_PORT=18901 NR_DATA="$(mktemp -d /tmp/nr-wizard-data.XXXXXX)"
./runtime/nr start
./runtime/nr sim start nhd-ctl          # prints 127.0.0.11
./runtime/nr sim set nhd-ctl aliases '{"NHD-510-TX-E4A000000001":"IN1-PRESENT","NHD-500-TXv2-E4A000000002":"IN2-COLLAB","NHD-500-RXv2-E4A000000003":"OUT1-MAIN","NHD-500-RXv2-E4A000000004":"OUT2-COLLAB","NHD-USB-TRX-E4A000000005":"USB1-Camera"}'
P=http://127.0.0.1:$NR_PORT
curl -s -o /dev/null -w '%{http_code}\n' $P/setup-wizard/                                  # 200
curl -s -XPOST $P/setup-wizard/api/probe    -H 'content-type: application/json' -d '{"host":"127.0.0.11"}'
curl -s -XPOST $P/setup-wizard/api/generate -H 'content-type: application/json' -d '{"inputs":2,"outputs":2,"ip":"127.0.0.11","debugRaw":false}'
echo '[{"id":"keeptab","type":"tab","label":"Keep me"}]' > /tmp/keep.json && ./runtime/nr deploy /tmp/keep.json
curl -s -XPOST $P/setup-wizard/api/deploy   -H 'content-type: application/json' -d '{"inputs":2,"outputs":2,"ip":"127.0.0.11","debugRaw":false}'
curl -s $P/flows        # tab env vars
./runtime/nr sim show nhd-ctl
```
Observable end state:
- Probe returns `ok:true`, `counts` of 2 inputs, 2 outputs, 1 usb, nothing `unrecognized`.
- Generate returns `ok:true`, `nodeCount` 253, `groupCount` 15 (the stored driver, unsized).
- Deploy returns `ok:true`, `mode:"upsert"`, `preservedTabs:["Keep me"]`. `/flows` then holds both tabs, and `NHD-CTL-PROv2 Control` has `NHD_IP=127.0.0.11`, `NHD_INPUTS=2`, `NHD_OUTPUTS=2`, `DEBUG_RAW=false`.
- `runtime/nr sim show nhd-ctl` logs a second connection from the deployed flow sending `config get name`, then `scene get`, `matrix video get OUT1-MAIN OUT2-COLLAB`, `config get devicelist`, `vw get`.

Unit tests for the wizard libs: `npm --prefix palette/node-red-setup-wizard test` (runs under `tests/check.sh`).

## Gotchas
- The probe runs inside the container, so the target must be a simulator address (`127.0.0.x`) or a LAN host the container can reach. Never probe a real controller during verification.
- Without seeded aliases the sim reports its default aliases, so the probe counts differ; seed them as above.
- `runtime/nr deploy` is a full replace, so deploy the `Keep me` tab before the wizard deploy, not after.
- Sized test groups come from `just nhd-generate`/`nhd-deploy`, not the wizard.
