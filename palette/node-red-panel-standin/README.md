# node-red-panel-standin

Back to [README](../../README.md). See also [Runtime CLI reference](../../runtime/README.md) and [Device simulator](../node-red-device-sim/README.md).

A lightweight Node-RED palette (`>= 4.0.0`, Node `>= 18`, no runtime dependencies) that stands in for a touch panel vendor's proprietary nodes so flows can be deployed and tested on stock Node-RED 4.0.9 without a physical touch panel attached.

**This is a stand-in, not the vendor palette.** It contains no vendor code and makes no network calls or filesystem writes. It registers the exact same node type names (`ui command` and `ui feedback`) and config fields so flows can be moved to the real controller unchanged.

Both the editor's node button and the control page at `/panel-standin/` trigger presses.

## Nodes

### `ui command`

Category: `panel stand-in` | Inputs: `0` | Outputs: `1` or `2`

Emits touch panel command messages when triggered via the editor's node button, the control page at `/panel-standin/`, or the HTTP API.

**Fields:**
- `name` (string): Optional node label (`name || path`).
- `tpId` (string): Touch panel ID.
- `path` (string): Button or control path on the panel.
- `buttonType` (`"Button"` | `"Slider"`, default `"Button"`): Any other value logs a warning, sets a red ring status, and never emits.
- `eventType` (`""` | `"push_release"`, default `""`):
  - `Button` + `"push_release"`: `2` outputs (`Push` -> output 1, `Release` -> output 2).
  - `Button` + `""`: `1` output (`Push` -> output 1, `Release` dropped).
  - `Slider`: `1` output; any event (default `"Slide"`) is routed to output 1.
- `outputs` (number): `2` when `buttonType` is `"Button"` and `eventType` is `"push_release"`, otherwise `1`.
- `minValue`, `maxValue` (strings): Shown in the editor only for `Slider`.

### `ui feedback`

Category: `panel stand-in` | Inputs: `1` | Outputs: `0`

Records feedback sent to a touch panel control in memory and updates the node's status (`<status>|<text1>|<value>`).

**Fields:**
- `name` (string): Optional node label.
- `tpId` (string): Touch panel ID.
- `path` (string): Button or control path on the panel.

**Payload handling:**
- **Plain object `msg.payload`** (replace semantics): Replaces the stored button state using only the fields present among `status`, `text1`, `text2`, `value`, and `page` (omitted fields are removed). If `page` is set and non-empty, `panels[tpId].lastPage` is updated. If a loaded manifest defines `statuses` for the button and `String(status)` is not in the list, a warning is logged and the previous `status` is kept.
- **Non-object / missing `msg.payload`** (value-only update): Sets `value = msg.value ?? msg.payload ?? "ON"`, keeps previous `status` and text fields, and logs a warning once per node.

## Emitted `msg` Shape (`ui command`)

~~~json
{
  "payload": "{\"path\":\"BTN1\",\"event\":\"Push\",\"type\":\"Button\",\"value\":\"\"}",
  "topic": "1",
  "path": "BTN1",
  "buttonType": "Button",
  "websocket": {
    "tpID": "1",
    "tpidWssCount": 1,
    "userInfo": {},
    "originalData": {
      "path": "BTN1",
      "event": "Push",
      "type": "Button",
      "value": ""
    }
  },
  "_standin": true
}
~~~

`value` is `""` when `undefined`, otherwise `String(value)`.

Read the press from `msg.path` and `msg.websocket.originalData` (`event`, `value`), as on the SYN-CTL. The real node fills `msg.payload` with raw WebSocket data, not these fields, so the stand-in sends `payload` as a JSON string to make a flow that reads `msg.payload.path` or `msg.payload.event` fail here too.

## HTTP API

All endpoints are mounted on `RED.httpAdmin` and use `panel-standin.read` / `panel-standin.write` permissions. A browser control page is served at `GET /panel-standin/`.

From the workspace root, `runtime/nr` wraps these endpoints (`press`, `event`, `state`, `reset`, `panels`; on Windows PowerShell use `.\runtime\nr.cmd`). The `curl` examples below are for bash/macOS; on Windows use the `nr` commands instead.

### `POST /panel-standin/event`
Deliver an event (`{ tpId, path, event, value? }`) to all matching `ui command` nodes. Returns `200 { "delivered": n }` or `404 { "error": ... }`.

~~~bash
curl -X POST http://127.0.0.1:1880/panel-standin/event \
  -H 'Content-Type: application/json' \
  -d '{"tpId":"1","path":"BTN1","event":"Push"}'

curl -X POST http://127.0.0.1:1880/panel-standin/event \
  -H 'Content-Type: application/json' \
  -d '{"tpId":"1","path":"VOL","event":"Slide","value":65}'
~~~

### `POST /panel-standin/press`
Send `Push` immediately and `Release` after `holdMs` (default `100`, max `15000`) to matching Button nodes. Slider nodes are skipped; if every match is a Slider it returns `400` (use `event` with `Slide`). Returns `200 { "delivered": n }` or `404`.

~~~bash
curl -X POST http://127.0.0.1:1880/panel-standin/press \
  -H 'Content-Type: application/json' \
  -d '{"tpId":"1","path":"BTN1","holdMs":250}'
~~~

### `GET /panel-standin/state`
Return current panel feedback state, registered `commandNodes`, `feedbackNodes`, and loaded `manifests`.

~~~bash
curl http://127.0.0.1:1880/panel-standin/state
~~~

### `DELETE /panel-standin/state`
Clear all recorded panel feedback state (`204 No Content`). Do this after a redeploy: old feedback stays recorded until cleared.

~~~bash
curl -X DELETE http://127.0.0.1:1880/panel-standin/state
~~~

### `GET /panel-standin/reload`
Reload `*.json` manifest files from `STANDIN_PANEL_DIR` (default `/data/panels`). Returns `200 { "manifests": n }`.

~~~bash
curl http://127.0.0.1:1880/panel-standin/reload
~~~

### `GET /panel-standin/`
Serve the built-in HTML control page (`panel.html`).

~~~bash
curl http://127.0.0.1:1880/panel-standin/
~~~

## Panel Manifests (Optional)

On module load and on `GET /panel-standin/reload`, `standin.js` reads every `*.json` file in `STANDIN_PANEL_DIR` (defaults to `/data/panels`; a missing directory is ignored, and invalid files log a warning and are skipped).

Example manifest:

~~~json
{
  "tpId": "1",
  "buttons": {
    "BTN1-1": { "type": "Button", "statuses": [1, 2] },
    "VOL": { "type": "Slider", "statuses": [1] }
  }
}
~~~

Manifest `statuses` are compared as strings against `msg.payload.status` in `ui feedback`.

## Running the tests

~~~bash
npm install
npm test
~~~

## Limits

- **No real panel connection**: Does not connect to any physical or remote touch panel.
- **No WebSocket server**: The `websocket` object on emitted messages is synthetic.
- **Page navigation only recorded**: `page` updates from `ui feedback` only update `panels[tpId].lastPage` in memory; no panel UI navigation occurs.
- **In-memory state only**: Feedback state is cleared on restart or `DELETE /panel-standin/state` and is never written to disk.
