@AGENTS.md

Claude Code notes:
- When workspace tooling (runtime/nr, tests, validators, setup) fails in a way you cannot fix within the user’s request, run `runtime/nr report "<what failed>"` and tell the user.
- The flow build/edit skill lives at `skills/node-red-flows/SKILL.md` (also `.claude/skills/node-red-flows`, so `/node-red-flows` works).
- For `.wtp` panel design, follow "Panel design (.wtp)" in AGENTS.md. Never install the WyreStorm plugin or use `--plugin-dir`.
- When the user first asks to work with a real SYN-CTL or panel and no site has env.json, ask the user to run `runtime/nr site new <name>` in their own Terminal window. It prompts for the password and the Bench controller answer. Never pass `--bench`, `--password-stdin` or credentials yourself.
- If the `SessionStart` hook prints `Update available for node-red-portable ...`, tell the user on your first reply and offer to run `runtime/nr update`.
