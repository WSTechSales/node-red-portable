@AGENTS.md

Claude Code notes:
- The flow build/edit skill lives at `skills/node-red-flows/SKILL.md` (also `.claude/skills/node-red-flows`, so `/node-red-flows` works).
- For `.wtp` panel design, follow "Panel design (.wtp)" in AGENTS.md. Never install the WyreStorm plugin or use `--plugin-dir`.
- When the user first asks to work with a real SYN-CTL or panel and no site has env.json, run `runtime/nr site new <name>` and let the user enter credentials and decide Bench controller access.
