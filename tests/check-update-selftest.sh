#!/usr/bin/env bash
# Offline self-test for runtime/nr check-update using a local bare git remote.
set -euo pipefail

# A pre-commit hook can export Git variables that redirect git -C to the caller's repository.
while IFS= read -r git_var; do
  unset "$git_var"
done < <(git rev-parse --local-env-vars)

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d "${TMPDIR:-/tmp}/nr-check-update.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

git init --bare -b main "$TMP/origin.git" >/dev/null 2>&1
git clone "$TMP/origin.git" "$TMP/work" >/dev/null 2>&1
git -C "$TMP/work" config user.name "Test"
git -C "$TMP/work" config user.email "test@example.com"
mkdir -p "$TMP/work/runtime"
cp "$REPO_ROOT/runtime/nr" "$TMP/work/runtime/nr"
chmod +x "$TMP/work/runtime/nr"
git -C "$TMP/work" add runtime/nr
git -C "$TMP/work" commit -m "initial" >/dev/null
git -C "$TMP/work" push -u origin main >/dev/null 2>&1

run_check() {
  (unset CI NR_NO_UPDATE_CHECK; "$@" "$TMP/work/runtime/nr" check-update)
}

# 1. Up to date -> silent.
out="$(run_check env)"
[[ -z "$out" ]] || { echo "expected silent when up to date, got: $out" >&2; exit 1; }

# 2. Local main ahead of origin/main -> silent.
echo "local" > "$TMP/work/local.txt"
git -C "$TMP/work" add local.txt
git -C "$TMP/work" commit -m "local ahead" >/dev/null
out="$(run_check env)"
[[ -z "$out" ]] || { echo "expected silent when local is ahead, got: $out" >&2; exit 1; }
git -C "$TMP/work" reset --hard HEAD~1 >/dev/null

# 3. origin/main ahead -> prints update notice.
git clone "$TMP/origin.git" "$TMP/other" >/dev/null 2>&1
git -C "$TMP/other" config user.name "Test"
git -C "$TMP/other" config user.email "test@example.com"
echo "upstream" > "$TMP/other/upstream.txt"
git -C "$TMP/other" add upstream.txt
git -C "$TMP/other" commit -m "upstream commit" >/dev/null
git -C "$TMP/other" push origin main >/dev/null 2>&1

out="$(run_check env)"
case "$out" in
  "Update available for node-red-portable "*"Run 'runtime/nr update' to update.") ;;
  *) echo "expected update notice, got: '$out'" >&2; exit 1 ;;
esac

# 4. NR_NO_UPDATE_CHECK=1 -> silent.
out="$(run_check env NR_NO_UPDATE_CHECK=1)"
[[ -z "$out" ]] || { echo "expected silent with NR_NO_UPDATE_CHECK=1, got: $out" >&2; exit 1; }

# 5. Non-main branch -> silent.
git -C "$TMP/work" checkout -b feature >/dev/null 2>&1
out="$(run_check env)"
[[ -z "$out" ]] || { echo "expected silent on feature branch, got: $out" >&2; exit 1; }
git -C "$TMP/work" checkout main >/dev/null 2>&1

# 6. Unreachable remote -> silent (exit 0).
git -C "$TMP/work" remote set-url origin "$TMP/does-not-exist.git"
out="$(run_check env)"
[[ -z "$out" ]] || { echo "expected silent on unreachable remote, got: $out" >&2; exit 1; }

echo "PASS check-update-selftest"
