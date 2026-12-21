# node-red-device-sim

Back to [README](../../README.md). See also [Runtime CLI reference](../../runtime/README.md) and [Stand-in](../node-red-panel-standin/README.md).

In-container TCP and WebSocket device simulator plugin for Node-RED (`>= 4.0.0`, Node `>= 18`, no runtime dependencies).

## What it is

`device-sim` is a Node-RED plugin (`palette/node-red-device-sim/plugin.js`) that lets you test WyreStorm AV control flows inside the local Node-RED container without physical hardware.

- **No flow dependency:** It registers no Node-RED node types, so flows move unchanged to a production SYN-CTL controller.
- **Per-device loopback IPs:** Each simulator listens inside the container on its own loopback address (`127.0.0.11`, `127.0.0.12`, ...) on the device's real TCP port. Flows only change the device tab's `<PREFIX>_IP` env var; no host ports are opened.
- **Shipped profiles** (in `palette/node-red-device-sim/profiles/`):
  - `nhd-ctl` — NHD-CTL-PRO / NHD-CTL-PROv2 (API 6.7)
  - `apo-vx20` — APO-VX20-UC v2 (API 1.1)
  - `sw-640l` — SW-640L-TX-W (API 2.0)
  - `cam-420` — CAM-420-PTZ (API 2.1)
  - `mx-0404-scl` — MX-0404-SCL
  - `kodi` — Kodi (JSON-RPC over WebSocket, port 9090, `/jsonrpc`)
- **Persistence:** Running simulators are saved to `<userDir>/sims/running.json` (`runtime/data/sims/running.json` in this workspace) as `[{name, profile, host}]` on every start/stop. They survive flow deploys and are restored when the plugin loads on `nr restart` (restore failures are logged, not fatal). All servers close on Node-RED shutdown.

## `nr sim` usage

`runtime/nr sim` (and `runtime/nr.ps1 sim` on Windows PowerShell) wraps the plugin's admin HTTP API at `http://127.0.0.1:$NR_PORT`. Non-2xx responses print the response body and exit `1`.

| Command | Description |
| --- | --- |
| `runtime/nr sim profiles` | List available profiles (`id`, `model`, `port`, `api`). |
| `runtime/nr sim list` | List running simulators (`name`, `profile`, `host`, `port`, `clients`). |
| `runtime/nr sim start PROFILE [NAME] [HOST]` | Start a simulator and print its listening address. Default `NAME` is `PROFILE` (then `-2`, `-3`, ...); default `HOST` is the next free address in `127.0.0.11`–`127.0.0.254`. |
| `runtime/nr sim stop NAME\|all` | Stop a named simulator or all running simulators. |
| `runtime/nr sim show NAME` | Pretty-print the simulator's current `state` and last 200 log entries. |
| `runtime/nr sim send NAME LINE...` | Push one or more unsolicited lines (each arg is one line, with `replyPrefix` and `lineEnding`) to all connected clients. |
| `runtime/nr sim reset NAME` | Reset `state` to the profile's initial state and clear the log. |
| `runtime/nr sim set NAME KEY JSON` | **Test data only.** Replace one entire top-level `state` key in the running simulator with a JSON value (not merged; setting `aliases` replaces the whole map, so omitted entries disappear). Rules read the new value on the next command; `sim reset` or a restart restores the profile state. |

Simulator names may contain letters, digits, `_`, and `-` (max 40 characters).

> **Note:** `nr sim set` edits only the running simulator's in-memory test data. It does not change flows, saved profile files, `running.json`, or real hardware. Because each call replaces the whole top-level key instead of merging, supply the complete map when updating `aliases`. For example, `runtime/nr sim set nhd-ctl aliases '{"NHD-500-TX-000000000001":"IN1-PRESENT"}'` removes every other default `nhd-ctl` alias until you run `sim set` again, run `sim reset`, or restart the container.

## Test walkthrough

1. Start Node-RED if it is not running: `runtime/nr start`.
2. Start a simulator:
   ```bash
   runtime/nr sim start nhd-ctl
   ```
   Output:
   ```text
   nhd-ctl listening on 127.0.0.11:23 - set the device tab's <PREFIX>_IP to 127.0.0.11
   ```
3. In the flow's device tab, set `<PREFIX>_IP` to `127.0.0.11`. Leave the port set to the device's real port.
4. Deploy the flow (`runtime/nr deploy sites/<site>/flows/<name>.json`). Running simulators stay up across deploys.
5. Trigger controls via `/panel-standin/`, `runtime/nr press`, or `runtime/nr event`.
6. Inspect simulator state and traffic:
   ```bash
   runtime/nr sim show nhd-ctl
   ```
   This displays the current `state` object and the last 200 log entries (`conn`, `in`, `out`, `dropped`, `disc`).
7. To test unsolicited device messages (such as NetworkHD `notify` lines), push lines to connected clients:
   ```bash
   runtime/nr sim send nhd-ctl "notify video TX1 RX1"
   ```
8. Reset state and logs between runs with `runtime/nr sim reset nhd-ctl`, or stop with `runtime/nr sim stop nhd-ctl` (or `all`).

## HTTP API

Mounted on `RED.httpAdmin` (reuses `RED.auth.needsPermission` when present) using JSON bodies.

| Method & Path | Request Body | Response |
| --- | --- | --- |
| `GET /device-sim/profiles` | — | `[{id, model, port, api}]` |
| `GET /device-sim/sims` | — | `[{name, profile, host, port, clients}]` |
| `POST /device-sim/sims` | `{profile, name?, host?}` | `201` `{name, profile, host, port}`. `400` if `host` is outside `127.0.0.0/8`, `404` for unknown profile, `409` if `name` or `host:port` is in use. |
| `DELETE /device-sim/sims/:name` | — (`all` stops all) | `204` (`404` if unknown) |
| `GET /device-sim/sims/:name` | — | `{name, profile, host, port, clients, state, log}` where `log` is the last 200 `{t, dir, text}` entries (`t` ISO timestamp; `dir` is `conn`, `in`, `out`, `dropped`, or `disc`). |
| `POST /device-sim/sims/:name/send` | `{lines: [...]}` | `{sent: <clients>}` (writes lines with `replyPrefix`/`lineEnding` to all connected clients). |
| `POST /device-sim/sims/:name/state` | `{key, value}` | `204` (test data only: replaces the entire in-memory `state[key]` with a copy of `value`, without merging). `400` for a missing/empty/forbidden `key` or missing `value`, `404` for unknown sim. |
| `POST /device-sim/sims/:name/reset` | — | `204` (resets state to initial profile state and clears log). |

## Profile format reference

### Top-level fields

| Field | Type | Description |
| --- | --- | --- |
| `id` | string | Unique profile ID matching `^[a-z0-9-]+$`. |
| `model` | string | Device model name. |
| `api` | string | Reference API document name/version. |
| `port` | integer | TCP port (`1`–`65535`). |
| `lineEnding` | string | Line terminator appended after every reply, banner, broadcast, or echoed line (e.g. `"\r\n"`). |
| `replyPrefix` | string | Prefix prepended before every reply, banner, and broadcast line (e.g. `""` or `">"`). |
| `banner` | string[] | Lines sent immediately on client connect. |
| `login` | object \| `null` | Optional login prompt config: `{"userPrompt":"login: ","passwordPrompt":"Password: ","user":"admin","password":"","shellPrompt":"/ # "}`. After `banner`, sends `userPrompt` (no `lineEnding`), reads user, sends `passwordPrompt`, reads password; sends `shellPrompt` on success, or `"Login incorrect"` + `lineEnding` and `userPrompt` again on failure. When set, `shellPrompt` (no `lineEnding`) is also sent after every reply. |
| `echo` | boolean | When `true`, echoes the received line (with `lineEnding`) before the reply. |
| `minGapMs` | number | Minimum ms after the previous accepted command on the same connection; faster commands are ignored (no state change, no reply) and logged as `dropped`. |
| `replyDelayMs` | number | Delay in ms before sending a reply. |
| `blankLineBetween` | boolean | When `true`, inserts an empty line (just `lineEnding`) between lines of a multi-line reply. |
| `caseInsensitive` | boolean | Default `true`. Compiles rule `match` regexes with case-insensitive matching. |
| `state` | object | Initial device state object. |
| `rules` | object[] | Ordered list of command matching rules; first match wins. |
| `unknownReply` | string[] | Lines sent when no rule matches (`[]` sends nothing). |
| `notes` | string[] | Human notes documenting API assumptions, quirks, and gaps. |

### WebSocket profiles

Profiles with `"transport": "websocket"` and `"path"` (for example `"/jsonrpc"`) listen over HTTP on `host:port`, perform the RFC 6455 upgrade handshake at `path` (returning HTTP `404` on other paths), exchange unmasked server / masked client text frames (rejecting frames larger than 1 MiB), answer ping frames with pong, and handle close frames.

- Point a WebSocket flow tab's `<PREFIX>_URL` env var at `ws://<host>:<port><path>` (for example `ws://127.0.0.11:9090/jsonrpc`).
- `runtime/nr sim send NAME LINE...` sends each `LINE` as a single WebSocket text frame to all connected clients, and `runtime/nr sim show NAME` records the same `conn`, `in`, `out`, `dropped`, and `disc` log entries as TCP profiles.
- Setting `"protocol": "jsonrpc"` with a `"methods"` map dispatches JSON-RPC 2.0 requests declaratively (`when`, `set`, `add`, `clamp`, `result`, and post-reply `notify` broadcasts), returning `-32601` for unknown methods and `-32700` for invalid JSON.

### Input handling and rule execution

1. Incoming TCP data is split on `\n`, trailing `\r` is stripped, and blank lines are ignored.
2. Rules in `rules` are tested in order against the trimmed line (`match` regex); the first match wins. If none match, `unknownReply` is sent.
3. For a matched rule, operations run in this order:
   - `set`: object mapping dot-paths (keys may include `$1`–`$9`; missing intermediate objects are created) to template values. Append `:int` or `:num` to convert to a number.
   - `add`: object mapping dot-paths to a numeric delta or template with `:int`. Non-numeric current values count as `0`.
   - `clamp`: object mapping dot-paths to `[min, max]` bounds.
   - `reply`: array of reply line templates written together in one socket write. Supports `$1`–`$9` (regex capture groups) and `{a.b}` (state dot-path values after `set`/`add`/`clamp`).
   - `replyEach`: `{ "of": "<dot.path>", "line": "<template>" }` — iterates entries of the object at `of` in insertion order, expanding `{key}` and `{value}`, and appends the resulting lines after `reply`.
   - `replyAfter`: array of reply line templates (same syntax as `reply`) appended after the `replyEach` lines, for a footer such as trailing blank lines.
   - `broadcast`: array of line templates sent (with `replyPrefix` and `lineEnding`) to all *other* connected clients of the same simulator.

### Example rule

```json
{
  "match": "^SET AUDOUT_VOLUME (\\d+)$",
  "set": { "volume": "$1:int" },
  "clamp": { "volume": [0, 100] },
  "reply": ["AUDOUT_VOLUME {volume}"]
}
```

## Adding a profile

1. Create a `.json` profile file in `runtime/data/sims/profiles/` (`<userDir>/sims/profiles/`, or set `DEVICE_SIM_PROFILE_DIR` to override the directory).
2. Restart the container (`runtime/nr restart`) so the plugin loads it.
3. If a user profile uses the same `id` as a built-in profile, the user profile replaces the built-in one.
4. On load, the engine checks that `id` matches `^[a-z0-9-]+$`, `port` is `1`–`65535`, and every rule's `match` regex compiles. Invalid profiles are skipped with a warning naming the file and reason.

## Limits

- Simulators model documented command replies and selected field quirks, not real hardware timing; they accept command pacing that real WyreStorm devices reject. Follow the style guide rule: any pacing or timing change still requires testing on real hardware before it counts as done.
- Simulators bind only to container-local loopback addresses (`127.0.0.0/8`) and are reachable only from flows running inside the Node-RED container.
- Templates in `reply`, `broadcast` and `unknownReply` treat any `{...}` as a state lookup, so a reply cannot contain literal braces.
- State arrays are read-only: a `set` or `add` through an array index replaces the array with an object.
- Incoming lines longer than 64 KiB close the connection; log entries are cut at 2000 characters.
- `nr sim send` and broadcasts reach only clients that have finished the login prompt (when the profile has one).
- User-profile regexes run as written; avoid patterns with catastrophic backtracking.
- After updating this workspace, run `runtime/nr build`, then `runtime/nr stop` and `runtime/nr start`, so the container picks up the new plugin; `nr sim` prints this hint if the plugin is missing.
