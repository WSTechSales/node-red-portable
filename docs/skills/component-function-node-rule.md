# Component Function-Node Rule and Spec Check

Lessons from amending the component `function` node rule for stateful UI components (`docs/adr/0021-single-function-node-for-stateful-ui-components.md`).

## Validator scope for `component-missing-spec`

`tools/validate_flow.py` sets `LARGE_COMPONENT_FUNCTION_LINES = 150` (smaller helper components sit at 62 to 125 lines; `nhd-matrix-ui` is 303 lines and `nhd-videowall-ui` is 477 lines).

The `component-missing-spec` error runs only when `validate_flow.py` validates a file whose resolved parent directory matches `components_dir` (for example `components/nhd-matrix-ui.json`). Site flows and temporary copies outside `components/` skip it so they do not fail when validated with a minimal `--components` directory that has no `test/` folder.

## Duplicated helpers in NHD UI components

Between `nhd-matrix-ui` and `nhd-videowall-ui`, five helpers are byte-identical (`readPosInt`, `readMs`, `displayLabel`, `sortedNumericKeys`, `parseRouteInput`). `clearAllHolds` differs only in signature: `nhd-matrix-ui` defines `clearAllHolds(state)`, while `nhd-videowall-ui` defines `clearAllHolds()` and closes over `state`.

## Remaining places repeating the old wording

Because Q14 avoided `drivers/` and `sites/` while Q13 ran in parallel, these files still state the shorter "small and single-purpose" wording and should be aligned in a follow-up:

- `drivers/README.md` (Reference Driver Checklist)
- `skills/node-red-flows/SKILL.md`
- `skill-package/wyrestorm-node-red-flows/SKILL.md`
