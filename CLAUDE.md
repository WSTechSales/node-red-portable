@AGENTS.md

Claude Code notes:
- The flow build/edit skill lives at `skills/node-red-flows/SKILL.md` (in packaged copies, also `.claude/skills/`).
- Never install the WyreStorm plugin (`vendor/wyrestorm-syn-ctl-1.9.3.zip`) globally or enable its SessionStart hook in this workspace.
- Only load the plugin per session with `claude --plugin-dir <unzipped>/wyrestorm-syn-ctl` when doing touch panel design or SYN-CTL deploy tasks.
