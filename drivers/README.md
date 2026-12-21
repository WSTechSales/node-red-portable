# Control Driver Library

Back to [README](../README.md). See also [Style guide](../docs/style-guide.md) and [ADR 0023](../docs/adr/0023-sites-follow-generated-driver-tabs.md).

Reusable **Control drivers** (ready-to-load **Device tabs** with `components/watchdog.json` embedded) sorted by product category. Each driver is pure device control (no touch panel `ui command` or `ui feedback` nodes) and works on a SYN-CTL after setting only its tab environment variables.

## Catalog

| Category | Model | Driver | Transport | API Document | Simulator Profile | Hardware Status |
| --- | --- | --- | --- | --- | --- | --- |
| `networkhd` | NHD-CTL-PROv2 | [nhd-ctl](networkhd/nhd-ctl/) | TCP :23 (Telnet) | `api/NetworkHD_API_v6.7.pdf` | `nhd-ctl` | Verified on real NHD-500/510 hardware (`2x5`, v2.0.0; driver `2.2.0`) |
| `conferencing` | APO-VX20-UCv2 | [apo-vx20-ucv2](conferencing/apo-vx20-ucv2/) | TCP :23 (Telnet) | `api/APO-VX20-UC_v2_API_1.1.pdf` | `apo-vx20` | Verified on E4 Boston |
| `media-players` | Kodi | [kodi](media-players/kodi/) | WebSocket :9090 (JSON-RPC) | External Kodi JSON-RPC API | `kodi` | Verified on E4 Boston |

### Planned Categories & Next Drivers

- `matrix/`: `mx-0404-scl`, `mxv-mx-kit-mk2`
- `presentation/`: `sw-0501-hdbt`, `sw-620-tx-w`, `sw-640l-tx-w`
- `cameras/`: `cam-420-ptz`
- `conferencing/`: `com-mic-hub`

## Reference Driver Checklist

A driver in this library is the copy every Site flow starts from, so it must meet every item below. `nhd-ctl` and the `lock-demo` Site are the reference pair (2026-12-21) and are measured against this list.

- [ ] **Gates pass with no noise.** `python3 tools/validate_flow.py --driver` exits 0 with zero warnings, and `just driver-test <model>` passes.
- [ ] **Every known fix is in the driver.** A fix found on a Site's copy of a Device tab goes into the driver (and its generator, if it has one) and its test. A fix that exists only in a Site copy is a regression in the driver.
- [ ] **Tests cover the whole contract.** The simulator test exercises every link in, every `-> <PREFIX> State Changed` topic, every problem the tab reports, and the offline path (Watchdog timeout and `socket lost`). Each case asserts what the simulator received and what state resulted.
- [ ] **The driver follows the style guide it teaches.** JSONata steps stay at or under 200 characters, and groups stay near 8 rows. Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when it is built from named functions, keeps all state in one node-context object, and has a spec per behaviour in `components/test/`. Current examples: `nhd-matrix-ui` and `nhd-videowall-ui`.
- [ ] **Published state is a written contract.** Every `global.<prefix>` key a room tab or component reads is listed in the driver README. Parser working state (section cursors, partial poll results) stays out of the published object, and a multi-line poll commits only when its reply is complete.
- [ ] **Rebuilds are reproducible.** If the driver has a generator, regenerating the committed baseline gives a byte-identical file, and a second run changes nothing.
- [ ] **Docs match the flow.** Driver version, link contract, commands table and state shape in the README agree with the JSON. The reference Site's `notes.md` agrees with its panel manifest.
- [ ] **Deploying needs no hand edits.** Device addresses reach the tab env vars from the Site's config at deploy time, not by patching a copy of the flow.

## Using a Control Driver

1. **Import into a Site flow:** import `drivers/<category>/<model>/<model>.json` into Node-RED (or compose it into `sites/<site>/flows/<site>.json`). Each driver uses a unique node-ID prefix (`drv_<model>_`), so different drivers import together without ID collisions. If another tab already embeds `Watchdog`, keep the single shared `Watchdog` subflow.
2. **Set tab env vars:** double-click the tab in Node-RED > *Environment variables* and replace the `*-NOT-SET` placeholder with the real device IP/URL.
3. **Wire the Room tab:** connect your Room tab to the driver's documented `link in`s and subscribe to `-> <PREFIX> State Changed`.
4. **Multiple units of the same model:** import a second copy with new node IDs and rename its prefix across the tab (e.g. `APO_IP` -> `APO2_IP`, `global.apo` -> `global.apo2`, link names `APO ...` -> `APO2 ...`).

## Validation & Testing

- **Static validation (fast, runs in `tests/check.sh`):**
  ```bash
  python3 tools/validate_flow.py --driver drivers/<category>/<model>/<model>.json
  ```
- **Simulator test harness (uses an isolated container):**
  ```bash
  just driver-test <model>
  just driver-test-all
  ```
