# AV Flow Components

Reusable Node-RED subflows for WyreStorm AV control flows. Each component lives in `components/<kebab-name>.json` as a standard Node-RED export containing one subflow definition plus its internal nodes, under category `AV components` with shared colour `#d1c4e9`.

## Available components

- `components/hold-press.json` (`hold-press`): Handles momentary `ui command` push/release events on one input and emits `Tap` (released before `HOLD_MS`), `Hold` (at `HOLD_MS`, then every `REPEAT_MS` when non-zero), and `Released after hold` (on release after hold or at `MAX_MS` safety stop). Setting `HOLD_MS = 0` selects repeat-only mode: emits `Hold` immediately on Push, repeats every `REPEAT_MS` while held, never emits `Tap`, and emits `Released after hold` on Release. Node status shows `idle` or `held`.
- `components/expect-confirm.json` (`expect-confirm`): Tracks per-key pending expectations (`msg.topic === "expect"`, `{key, value, timeoutMs}`) against device-reported state (`msg.topic === "state"`, `{key, value}`, including `"offline"`). Output 1 (`Show`) emits `{key, value, pending}` with pending winning over differing state; Output 2 (`Timed out`) emits `{key, expected, actual}` on timeout (default `DEFAULT_TIMEOUT_MS = 8000`), followed by Output 1 emitting the last real value with `pending: false`. Node status shows `<n> pending`.
- `components/watchdog.json` (`watchdog`): Owns a device's online state (`waiting` / `online` / `offline`). Every device reply resets it; a message with `msg.topic = "socket lost"` takes it offline at once. Emits `Offline` (`msg.payload = false`, once) on `socket lost` or when `TIMEOUT_MS` (default `60000`) passes with no reply, and `Back online` (`msg.payload = true`) on the first reply after deploy or after going offline. Node status shows `waiting`, `online`, `offline – no reply <TIMEOUT_MS/1000> s` or `offline – socket lost`.

## Component rules

- `function` nodes are allowed only inside component subflows. Each `function` node must be small, single-purpose, named for what it does, and have a non-empty Description (`info`). Bare `function` nodes on a tab remain flagged by the validator and fail if `info` is empty.
- Components keep internal state in their own node-scoped `context`, never in `flow` or `global` context.
- Every component uses semver in `meta.version` and documents its purpose, interface, and changelog in both `meta.desc` and the subflow `info`.
- Sites embed a copy of the subflow in their flow JSON so each site remains a single importable file for SYN-CTL `Import > Replace` with no build step.
- `tools/validate_flow.py` compares each embedded subflow whose `name` matches `components/*.json` (override path with `--components DIR`). A version difference reports a warning (`site uses <name> <v>, library has <v>`), and matching versions with different functional content (node types, `func`/`libs`/`outputs`, wire topology, or `env` defaults) report an error.

## Importing into a site

1. Open the site flow in Node-RED and import `components/<kebab-name>.json` (or copy the subflow definition and its internal nodes into the site flow JSON).
2. Place subflow instances inside a group on a tab, configure their instance properties (`HOLD_MS`, `REPEAT_MS`, `MAX_MS`, `DEFAULT_TIMEOUT_MS`, `TIMEOUT_MS`), and export the site flow.
3. Validate the exported flow with `python3 tools/validate_flow.py sites/<site>/flows/<name>.json`.
4. Do not edit internal nodes of a library subflow inside a site flow; update the library component instead and re-import.

## Bumping versions

1. Update the subflow in `components/<kebab-name>.json` and increment `meta.version` according to semver.
2. Update `meta.desc` and the changelog in the subflow `info`.
3. Update the corresponding spec in `components/test/` and example in `components/examples/`.
4. Run the component tests and validator checks before committing. Existing site flows using an earlier version will emit a version-drift warning until updated.

## Running tests

Component unit tests (using `mocha`, `node-red` 4.0.9, and `node-red-node-test-helper`):

```bash
cd components && npm install && npm test
```

Validator tests and example flow checks:

```bash
python3 -m pytest tools/test_validate_flow.py
python3 tools/validate_flow.py components/examples/hold-press-example.json
python3 tools/validate_flow.py components/examples/expect-confirm-example.json
python3 tools/validate_flow.py components/examples/watchdog-example.json
```
