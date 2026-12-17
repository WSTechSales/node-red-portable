# NetworkHD endpoints are discovered at runtime and addressed by number

Room tabs send only endpoint numbers (`IN<n>`, `OUT<n>`, `USB<n>`). The NHD tab learns each **alias** at runtime with `config get name` and the naming convention, because aliases change in the field. A TRX used as both encoder and decoder takes the combined form `IN<n>OUT<m>-<in-name>-<out-name>` and registers as both `IN<n>` and `OUT<m>`, the same convention as the Q-SYS NetworkHD plugin, so a dealer's existing naming works unchanged. An alias read only in part is reported in `NHD problems`, never dropped silently. The trade-off: endpoints must be renamed to the convention in NetworkHD Console, and a number with no matching alias sends nothing (it is reported in `NHD problems`).

## Considered Options

- Aliases in room-tab env vars: tried first on E4 Boston and replaced, because every field rename meant editing the flow.
