@AGENTS.md

Claude Code notes:
- When workspace tooling (runtime/nr, tests, validators, setup) fails in a way you cannot fix within the user’s request, run `runtime/nr report "<what failed>"` and tell the user.
- The flow build/edit skill lives at `skills/node-red-flows/SKILL.md` (also `.claude/skills/node-red-flows`, so `/node-red-flows` works).
- For `.wtp` panel design, follow "Panel design (.wtp)" in AGENTS.md. Never install the WyreStorm plugin or use `--plugin-dir`.
