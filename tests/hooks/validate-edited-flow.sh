#!/usr/bin/env bash
# Claude Code PostToolUse hook: validate an edited flow or component JSON.
set -euo pipefail

if ! command -v python3 >/dev/null 2>&1; then
  echo "validate-edited-flow requires python3 on PATH" >&2
  exit 2
fi

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)"

file="$(python3 -c 'import json, sys; print(json.load(sys.stdin).get("tool_input", {}).get("file_path", ""))' 2>/dev/null || true)"
rel="${file#"$REPO_ROOT"/}"

panel=""
case "$rel" in
  components/package.json|components/package-lock.json|components/node_modules/*) exit 0 ;;
  sites/*/flows/*.json)
    site="${rel#sites/}"
    site="${site%%/*}"
    candidate="$REPO_ROOT/sites/$site/panels/$(basename "$rel")"
    [[ -f "$candidate" ]] && panel="$candidate"
    ;;
  components/examples/*.json)
    [[ "$rel" == *.panel.json || -f "$REPO_ROOT/${rel%.json}.panel.json" ]] && exit 0
    candidate="$REPO_ROOT/${rel%-example.json}.json"
    [[ "$candidate" != "$REPO_ROOT/$rel" && -f "$candidate" ]] && panel="$candidate"
    ;;
  components/*.json) ;;
  *) exit 0 ;;
esac

[[ -f "$REPO_ROOT/$rel" ]] || exit 0

args=("$REPO_ROOT/$rel")
[[ -n "$panel" ]] && args+=(--panel "$panel")

if ! out="$(python3 "$REPO_ROOT/tools/validate_flow.py" "${args[@]+"${args[@]}"}" 2>&1)"; then
  printf 'validate_flow.py failed for %s:\n%s\n' "$rel" "$out" >&2
  exit 2
fi
