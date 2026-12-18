# Agents push a .wtp through Synergy Designer by file path

`runtime/nr panel push SITE` (`tools/panel_source.py`) does a **Panel push**: it sends a site's built `.wtp` to its **Touch panel** with `touch-ctl-cli push <file> --target-host <panel>`. The CLI passes the file path to **Synergy Designer**'s local HTTP API (`127.0.0.1:18700`), and Designer opens the file and sends it to the panel. Designer must be running. What it has open is left alone. Designer opens the path itself, and the CLI also checks the path on this machine first, so the file must sit at a path both can see. Under the Bottles flatpak, Designer sees only `~/.var/app/com.usebottles.bottles/`, so the push copies the `.wtp` to `~/.var/app/com.usebottles.bottles/data/node-red-portable/` first. `TOUCH_DESIGNER_DIR` names another folder. Elsewhere the built file is pushed where it is. The same **Bench controller** opt-in as flow deploys ([0016](0016-agents-deploy-to-a-syn-ctl-through-node-red.md)) lets an agent push without asking; every other site needs `--yes` on the user's request.

`touch-ctl-cli` comes from WyreStorm engineering and is never modified or patched here. Its behaviour is worked around in our own tools, and CLI bugs go to the user to raise with engineering.

Confirmed on a SYN-TP10-B on 2026-12-18: the panel received the file, copied it into its active config, reloaded, and logged in to the SYN-CTL named in the `.wtp`.

## Considered Options

- **`touch-ctl-cli load --content <base64>` then `push`:** built first and dropped. It works, but it replaces what Designer has open and leaves Designer marked as having unsaved changes, so every later push hit our unsaved-changes guard until someone discarded them in Designer.
- **`touch-ctl-cli push --direct` (UDP + TCP straight to the panel):** rejected. The vendor plugin's rules forbid it, and it skips the Designer route WyreStorm supports.
- **Patching `touch-ctl-cli` (for example to read the file itself or to map paths for Wine):** rejected. The tool is upstream.
- **Pushing over the panel's ADB:** rejected. It needs a WyreStorm service key that must not be stored in the repo, and it skips the panel app's own receive-and-reload path.
