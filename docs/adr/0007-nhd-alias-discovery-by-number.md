# NetworkHD endpoints are discovered at runtime and addressed by number

Room tabs send only endpoint numbers (`IN<n>`, `OUT<n>`, `USB<n>`). The NHD tab learns each **alias** at runtime with `config get name` and the naming convention, because aliases change in the field. The trade-off: endpoints must be renamed to the convention in NetworkHD Console, and a number with no matching alias sends nothing (it is reported in `NHD problems`).

## Considered Options

- Aliases in room-tab env vars: tried first on E4 Boston and replaced, because every field rename meant editing the flow.
