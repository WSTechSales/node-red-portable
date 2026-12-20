# Verify checks in a fresh worktree

Git worktrees start without gitignored `node_modules` directories. Run `just check` before `runtime/nr setup` or any manual npm install to exercise first-run behavior. A passing run ends with `CHECK PASS` and creates `node_modules` in `components/`, `palette/node-red-device-sim/`, and `palette/node-red-panel-standin/`. The setup wizard uses `node --test` and has no dependencies to install.

Keep first-run installs in `tests/check.sh`. Both the pre-commit hook and `just check` call it, and factory ship can run the latter from a temporary worktree. Use `npm ci` with the package lockfile for a missing directory and reuse existing installations. Run `npm_config_offline=true just check` afterward to confirm the check works with npm offline.

Before a self-test creates a scratch Git repository, unset the variables listed by `git rev-parse --local-env-vars` in the self-test process. Hooks can export Git variables that override `git -C` and direct fixture commands back to the worktree being committed.
