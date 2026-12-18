# The Lock screen gates pages from the flow

A **Lock screen** protects a **Page** only because the flow is the sole way to reach it: the component is the only thing that sends the protected page ID, as a **Page change** in `LOCK<n>_PIN` **Panel feedback**, and the panel design has no **Local page flip** into that page. Back and Lock may flip locally, but only to the page the component sends anyway. The PIN lives in a tab env var (`LOCK<n>_PIN`), so it travels with the **Site flow** on `Import > Replace` and anyone holding the flow file can read it. It is a convenience access control for a shared room panel, not a security boundary. One Local page flip into a protected page added in Synergy Designer silently bypasses the PIN, so the panel/flow checks must reject that (follow-up to this ADR).

## Considered Options

- **The touch panel's own password protection:** rejected, because a password stored in the panel design cannot be restored by `runtime/nr panel build`, and `check` and `import` refuse it ([0011](0011-panel-source-is-truth.md)); the PIN would also sit outside the flow, where Node-RED cannot count strikes, run a **Lockout** or report `unlocked`/`wrong` to the room.
- **The PIN in a process env var or credentials:** rejected, because `runtime/nr` cannot pass process env through and a SYN-CTL `Import > Replace` would lose it.
