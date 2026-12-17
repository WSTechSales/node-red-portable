# No JavaScript on flow tabs; function nodes only inside components

Flows are read and maintained by dealer and integrator techs who know Node-RED but do not write JavaScript, so tabs use core nodes only. Any logic that needs code lives in a small, versioned **component** subflow in `components/` (with a Description), and `tools/validate_flow.py` rejects `function` nodes anywhere else. The touch panel `ui command` / `ui feedback` nodes are the only non-core nodes allowed on tabs.

## Considered Options

- Function nodes for reply parsing, as the vendor SYN-CTL plugin generates: rejected, because the flow becomes unreadable to its audience.
- Style guide v3's exception for a volume-slider function node: dropped; slider local echo waits for a future component instead.
