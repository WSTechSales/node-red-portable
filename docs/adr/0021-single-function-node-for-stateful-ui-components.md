# Stateful UI components may use one structured function node

Decision (Ryan, 2026-12-21, option B over splitting): amend the component rule rather than split `nhd-matrix-ui` and `nhd-videowall-ui` into separate `function` nodes.

Each `function` node inside a component must be named for what it does, have a non-empty Description (`info`), and stay small and single-purpose. A stateful UI component may use one `function` node instead when all three conditions hold:

1. It is built from named functions.
2. It keeps all state in one node-context object (`context.get("state")`).
3. It has a spec per behaviour in `components/test/<name>_spec.js`.

Reason: splitting one state machine across several `function` nodes threads shared state through `msg` because flow context is forbidden for component state and each Node-RED `function` node has private node context.

Current examples:

- `nhd-matrix-ui` (`1.3.0`): 303 lines, 13 named functions, context key `state`, `components/test/nhd-matrix-ui_spec.js`.
- `nhd-videowall-ui` (`2.0.1`): 477 lines, 18 named functions, context key `state`, `components/test/nhd-videowall-ui_spec.js`.

Other component `function` nodes stay small and single-purpose (`watchdog` 62 lines, `lock-screen` 83, `expect-confirm` 108, `hold-press` 125).

## Duplicated helpers

Six helpers are duplicated between `nhd-matrix-ui` and `nhd-videowall-ui`: `readPosInt`, `readMs`, `displayLabel`, `sortedNumericKeys`, `parseRouteInput`, and `clearAllHolds`. Five are identical; `clearAllHolds` differs only in signature (`clearAllHolds(state)` in `nhd-matrix-ui` vs closing over `state` in `nhd-videowall-ui`). Sharing them waits for a third NHD UI component.

## Enforcement

When `tools/validate_flow.py` validates a component file directly inside `components/`, it fails (`component-missing-spec`) if a `function` node longer than 150 lines has no matching `components/test/<name>_spec.js`. Named-function structure and single-object node context remain review checks.

## Considered Options

- **Option A (split `nhd-matrix-ui` and `nhd-videowall-ui` into paging, routing, and feedback nodes):** rejected. Without flow context, splitting threads one state machine through `msg` across nodes and makes it harder to read and maintain.
- **Extract the six helpers now:** rejected. Site flows embed standalone subflows with no build step ([0008](0008-components-embedded-per-site.md)), so sharing code between two components is not worth a new abstraction before a third NHD UI component exists.
