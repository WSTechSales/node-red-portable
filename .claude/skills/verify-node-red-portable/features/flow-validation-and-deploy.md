# Flow Validation & Deploy

## Sub-features
- Static flow + panel validation (`tools/validate_flow.py`)
- Embedded component version & integrity check (`components/*.json`)
- Local container deployment (`runtime/nr deploy`) and export (`runtime/nr export`)

## How to get to it (user POV)
A flow author edits `sites/<site>/flows/<name>.json`, validates it against `sites/<site>/panels/<panel>.json`, deploys it to local Node-RED, and opens `http://127.0.0.1:${NR_PORT}` to inspect the flow.

## Driving it with runtime/nr & validate_flow.py
```bash
python3 tools/validate_flow.py sites/<site>/flows/<name>.json --panel sites/<site>/panels/<panel>.json
./runtime/nr deploy sites/<site>/flows/<name>.json
./runtime/nr export "$EVIDENCE_DIR/exported-flow.json"
```
Observable end state: `validate_flow.py` exits `0`, `runtime/nr deploy` reports success, and `exported-flow.json` matches the deployed tabs.

## Gotchas
- `validate_flow.py` flags bare `function` nodes on tabs and component version drift; see `components/README.md` if updating embedded subflows.
- `runtime/nr deploy` performs a full deploy (replaces all flows in the target container).
