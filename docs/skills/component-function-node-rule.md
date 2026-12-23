# Component Function-Node Rule and Spec Check

Lessons from amending the component `function` node rule for stateful UI components (`docs/adr/0021-single-function-node-for-stateful-ui-components.md`).

## Validator scope for `component-missing-spec`

`tools/validate_flow.py` sets `LARGE_COMPONENT_FUNCTION_LINES = 150` (smaller helper components sit at 62 to 125 lines; `nhd-matrix-ui` is 303 lines and `nhd-videowall-ui` is 477 lines).

The `component-missing-spec` error runs only when `validate_flow.py` validates a file whose resolved parent directory matches `components_dir` (for example `components/nhd-matrix-ui.json`). Site flows and temporary copies outside `components/` skip it so they do not fail when validated with a minimal `--components` directory that has no `test/` folder.

## Duplicated helpers in NHD UI components

Between `nhd-matrix-ui` and `nhd-videowall-ui`, five helpers are byte-identical (`readPosInt`, `readMs`, `displayLabel`, `sortedNumericKeys`, `parseRouteInput`). `clearAllHolds` differs only in signature: `nhd-matrix-ui` defines `clearAllHolds(state)`, while `nhd-videowall-ui` defines `clearAllHolds()` and closes over `state`.

## Skill copies are maintained separately

`skill-package/wyrestorm-node-red-flows/SKILL.md` is not generated from `skills/node-red-flows/SKILL.md`; `scripts/package-skill.sh` bundles it directly as `SKILL.md` alongside `docs/style-guide.md`. When rule wording changes, edit both SKILL.md files.

`scripts/package-skill.sh` fails if `skill-package/wyrestorm-node-red-flows/SKILL.md` contains any backticked `reference/...`, `components/...`, or `tools/...` path that is not copied into the bundle (for example `` `components/test/` ``). Leave unpackaged workspace paths unbackticked there, and run `bash scripts/package-skill.sh` after editing that file (remove the generated `dist/` zip afterwards if untracked).

`drivers/README.md`, `skills/node-red-flows/SKILL.md`, and `skill-package/wyrestorm-node-red-flows/SKILL.md` now carry the same wording as `docs/style-guide.md`, `docs/agents/flow-work.md`, and `components/README.md` (Q19).
