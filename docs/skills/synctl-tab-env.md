# Injecting device tab env vars with synctl

Committed **Site flows** keep device addresses on RFC 5737 placeholders (`192.0.2.x`) or `*-NOT-SET`. Never patch a flow file in git or maintain a hand-edited temp copy for `synctl deploy`. Put real values in the gitignored `sites/<site>/env.json` under the top-level `tabEnv` object (ADR 0020).

## Shape

```json
"tabEnv": {
  "NHD_IP": "10.0.0.20",
  "KODI_URL": "ws://10.0.0.21:9090/jsonrpc"
}
```

- Keys match `env[].name` on `type: "tab"` nodes only (`subflow` and `subflow:<id>` env arrays are untouched).
- `sites/_template/env.example.json` carries `"tabEnv": {}` so `tests/site-new-selftest.sh` stays aligned with `runtime/nr site new`.
- `synctl deploy` validates the committed flow, applies `tabEnv` in memory, refuses with exit 3 on unknown keys or remaining empty / `192.0.2.x` / `NOT-SET` values in any `^[A-Z][A-Z0-9_]*_(IP|URL)$` tab env var, and validates the patched flow before opening a connection.

## Checks to remember

- `tools/validate_flow.py`'s `check_ip_literals` intentionally skips `tab` and `comment` nodes, so real device IPs placed in `tab.env` pass patched-flow validation.
- `synctl status` compares live flows against the `tabEnv`-patched copy when `tabEnv` is valid, and prints a `tabEnv:` note without failing when `tabEnv` is incomplete or invalid (it stays read-only).
- Always inspect `env.example.json` when designing `env.json` changes, and never read or print a real `sites/*/env.json`.
