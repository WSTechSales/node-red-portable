# Vendor skills are read by path, never installed

The WyreStorm plugin is a dual Claude Code and Codex plugin. Installing it in any agent would load its SessionStart hook and its flow-generation rules, which conflict with [0001](0001-no-javascript-on-tabs.md) and [0002](0002-one-tcp-request-per-device.md), and each agent installs plugins differently. So `runtime/nr vendor` unpacks the plugin and this host's `touch-ctl-cli` into `vendor/unpacked/`, and `AGENTS.md` tells every agent to read five named plugin skills by path with `WYRESTORM_PLUGIN_ROOT` set. One route works the same for all three agents and the hook never loads. The cost is that the agent, not the host, decides when to read a skill, so `AGENTS.md` names them.

## Considered Options

- Loading the plugin per session with `claude --plugin-dir`: dropped, because it only works in Claude Code, and a headless Claude Code session that lacked the flag refused `.wtp` work.
- Installing the plugin per agent (`claude plugin install`, `agy plugin install`): rejected, because the hook would load in every session of the workspace.
