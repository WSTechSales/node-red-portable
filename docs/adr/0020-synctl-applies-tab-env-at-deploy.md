# synctl applies device tab environment variables from env.json at deploy time

`runtime/nr synctl deploy` (`tools/synctl.py`) applies a flat top-level `tabEnv` object from the gitignored `sites/<site>/env.json` to matching **Device tab** (or **Room tab**) environment variables in the flow it sends. The committed **Site flow** keeps its `192.0.2.x` documentation placeholder (or `*-NOT-SET`), and `synctl` never modifies the flow file on disk.

This mirrors how `runtime/nr panel build` injects `env.json` into a **Panel source** to build a `.wtp` ([0011](0011-panel-source-is-truth.md)) without committing real controller or device addresses.

## Data shape

```json
{
  "tabEnv": {
    "NHD_IP": "192.0.2.10",
    "KODI_URL": "ws://192.0.2.20:9090/jsonrpc"
  }
}
```

- Keys are Node-RED tab environment variable names (general to any `<PREFIX>_IP` or `<PREFIX>_URL`, as well as optional overrides such as `DEBUG_RAW`).
- Values are strings (booleans and numbers are converted to Node-RED's string representation when written into the tab's `env` array).
- Only `type: "tab"` nodes' `env` arrays are modified; `subflow` definitions and instances are untouched.
- `sites/_template/env.example.json` includes `"tabEnv": {}`.

## Considered Options

- **Nested `devices.<key>.tabEnv`:** rejected. Every **Device** already has a unique **Prefix** (`NHD`, `NHD2`, `APO`, `KODI`), so `<PREFIX>_IP` / `<PREFIX>_URL` already identifies the device without introducing an arbitrary `<key>` name that nothing else reads. A top-level `tabEnv` also avoids colliding with the vendor plugin's `devices.<key>` entries (`touch-panel`, `transport`, etc.) and matches how `just dev-lock` and `just dev-e4` already patch flows.
- **Mapping `nodeRed.host` onto a device tab:** rejected. `nodeRed.host` is the **SYN-CTL** address, never a controlled **Device** address.
- **Per-tab keying (`<tab label>: { <var>: <value> }`):** deferred as unnecessary complexity while every device variable carries a unique **Prefix**. Shared names such as `DEBUG_RAW` update across every tab that defines them.

## Guards and Verification

Before making any request to the **SYN-CTL**, `synctl deploy`:

1. Validates the committed flow with `validate_flow.py` (and `runtime/nr` still runs `tests/check.sh` on the committed flow first).
2. Applies `tabEnv` to a deep copy in memory. It refuses with exit 3 and names the variable when `tabEnv` is not an object, when any value is not a string, number, or boolean, or when any key is not present on any tab in the flow.
3. Checks every tab env var matching `^[A-Z][A-Z0-9_]*_(IP|URL)$` **after** applying overrides. It refuses with exit 3 and names every offending variable that is empty or still holds a `192.0.2.x` or `NOT-SET` placeholder (including inside a URL such as `ws://DEVICE-IP-NOT-SET:9090/jsonrpc`).
4. When `tabEnv` is non-empty, validates the patched flow with `validate_flow.py` as well.

During and after deploy:

- `push_flows` sends the patched flow.
- `verify_and_commit` checks that the live flows on the controller equal the patched flow that was sent.
- `write_backup` saves whatever was live before the deploy (including previously sent device addresses), and `rollback` restores that backup and compares live against it.
- `synctl status` applies `tabEnv` when comparing against live flows, so a clean deploy reports `matches the live flows`. Because `status` is read-only, invalid or incomplete `tabEnv` warns instead of failing the command.
