#!/usr/bin/env bash
# Fast, container-free checks. Usage: tests/check.sh [--staged | --list]
set -euo pipefail

REPO_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# name|space-separated path prefixes (globs allowed) that trigger the row|command
CHECKS=(
  "flows|sites/ drivers/ components/ tools/validate_flow.py tests/fixtures/|check_flows"
  "validator-tests|tools/|run_pytest tools/test_validate_flow.py tools/test_panel_source.py tools/test_synctl.py tools/test_nhd_panel_layout.py"
  "nhd-generate-tests|drivers/networkhd/nhd-ctl/generate.py drivers/networkhd/nhd-ctl/test_generate.py drivers/networkhd/nhd-ctl/nhd-ctl.json|run_pytest drivers/networkhd/nhd-ctl/test_generate.py"
  "generated-tabs|sites/ drivers/networkhd/nhd-ctl/|python3 drivers/networkhd/nhd-ctl/test_site_tabs.py"
  "lock-demo-layout|sites/lock-demo/panel-base.json sites/lock-demo/panels/lock-demo.panel.json tools/nhd_panel_layout.py assets/panel-icons/ assets/panel-backgrounds/wyrestorm-dark.jpg|check_lock_demo_layout"
  "panel-sources|sites/ tools/panel_source.py|python3 tools/panel_source.py check"
  "components-npm|components/|run_npm components"
  "device-sim-npm|palette/node-red-device-sim/|run_npm palette/node-red-device-sim"
  "panel-standin-npm|palette/node-red-panel-standin/|run_npm palette/node-red-panel-standin"
  "setup-wizard-npm|palette/node-red-setup-wizard/ drivers/networkhd/nhd-ctl/nhd-ctl.json|npm --prefix palette/node-red-setup-wizard test --silent"
  "report|runtime/nr tests/report-selftest.sh tests/verify.sh|bash tests/report-selftest.sh"
  "site-new|runtime/nr sites/_template/ tests/site-new-selftest.sh|bash tests/site-new-selftest.sh"
  "portability-lint|runtime/nr scripts/ tests/ sites/*/test.sh drivers/*/*/test.sh|run_portability_lint"
  "setup-macos|Brewfile runtime/nr vendor/assets.tsv tests/setup-macos-selftest.sh|bash tests/setup-macos-selftest.sh"
  "check-update|runtime/nr .claude/settings.json tests/check-update-selftest.sh|bash tests/check-update-selftest.sh"
  "expect-confirm-formal|components/expect-confirm.json .claude/skills/verify-expect-confirm-formal/|node .claude/skills/verify-expect-confirm-formal/scripts/verify_expect_confirm.mjs"
  "lock-screen-formal|components/lock-screen.json .claude/skills/verify-lock-screen-formal/|node .claude/skills/verify-lock-screen-formal/scripts/verify_lock_screen.mjs"
  "videowall-ui-formal|components/nhd-videowall-ui.json .claude/skills/verify-nhd-videowall-ui-formal/|node .claude/skills/verify-nhd-videowall-ui-formal/scripts/verify_nhd_videowall_ui.mjs"
  "zones-ui-formal|components/nhd-zones-ui.json .claude/skills/verify-nhd-zones-ui-formal/|node .claude/skills/verify-nhd-zones-ui-formal/scripts/verify_nhd_zones_ui.mjs"
  "service-ui-formal|components/nhd-service-ui.json .claude/skills/verify-nhd-service-ui-formal/|node .claude/skills/verify-nhd-service-ui-formal/scripts/verify_nhd_service_ui.mjs"
  "home-ui-formal|components/nhd-home-ui.json .claude/skills/verify-nhd-home-ui-formal/|node .claude/skills/verify-nhd-home-ui-formal/scripts/verify_nhd_home_ui.mjs"
)
ALWAYS_ALL_PREFIXES="tests/check.sh .githooks/"

# One row per site that ships a check_features.py (the shipped package keeps only _template).
for f in sites/*/check_features.py; do
  [[ -e "$f" ]] || continue
  site="${f#sites/}"
  site="${site%%/*}"
  CHECKS+=("$site-features|sites/$site/|python3 $f")
done

validate() {
  local out
  if ! out="$(python3 tools/validate_flow.py "$@" 2>&1)"; then
    printf '%s\n%s\n' "$1" "$out"
    return 1
  fi
}

check_lock_demo_layout() {
  python3 tools/nhd_panel_layout.py --check --base sites/lock-demo/panel-base.json \
    --background assets/panel-backgrounds/wyrestorm-dark.jpg \
    --out sites/lock-demo/panels/lock-demo.panel.json
}

check_flows() {
  local f site panel status=0
  for f in sites/*/flows/*.json; do
    [[ -e "$f" ]] || continue
    site="${f#sites/}"
    site="${site%%/*}"
    panel="sites/$site/panels/$(basename "$f")"
    if [[ -f "$panel" ]]; then
      validate "$f" --panel "$panel" || status=1
    else
      validate "$f" || status=1
    fi
  done
  for f in drivers/*/*/*.json; do
    [[ -e "$f" ]] || continue
    validate "$f" --driver || status=1
  done
  for f in components/*.json tests/fixtures/verify-flow.json; do
    case "$f" in components/package.json|components/package-lock.json) continue ;; esac
    validate "$f" || status=1
  done
  for f in components/examples/*.json; do
    # A panel source and its generated manifest sit beside the example flow.
    [[ "$f" == *.panel.json || -f "${f%.json}.panel.json" ]] && continue
    panel="${f%-example.json}.json"
    if [[ "$panel" != "$f" && -f "$panel" ]]; then
      validate "$f" --panel "$panel" || status=1
    else
      validate "$f" || status=1
    fi
  done
  python3 -c '
from pathlib import Path
from tools.panel_source import check_panels_dir
errors = check_panels_dir(Path("components/examples"))
if errors:
    raise SystemExit("\n".join(errors))
' || status=1
  return "$status"
}

run_pytest() {
  if python3 -c 'import pytest' >/dev/null 2>&1; then
    python3 -m pytest -q "$@"
  elif command -v uvx >/dev/null 2>&1; then
    uvx pytest -q "$@"
  else
    echo "pytest not found. run: python3 -m pip install pytest  (or install uv for uvx)"
    return 1
  fi
}

run_npm() {
  local pkg="$1"
  if [[ ! -d "$pkg/node_modules" ]]; then
    echo "Installing test dependencies in $pkg..."
    npm --prefix "$pkg" ci --include=dev --prefer-offline --no-audit --no-fund || return 1
  fi
  (cd "$pkg" && npm test --silent)
}

run_portability_lint() {
  bash tests/portability-lint.sh && bash tests/portability-lint-selftest.sh
}

matches() {
  local path="$1" prefixes="$2" p
  for p in $prefixes; do
    case "$path" in $p*) return 0 ;; esac
  done
  return 1
}

list_checks() {
  local row name prefixes cmd
  for row in "${CHECKS[@]+"${CHECKS[@]}"}"; do
    IFS='|' read -r name prefixes cmd <<<"$row"
    printf '%-22s %-60s %s\n' "$name" "$prefixes" "$cmd"
  done
  echo
  echo "Changes to $ALWAYS_ALL_PREFIXES trigger every row."
  echo "Slow tier (CI, not run here): tests/verify.sh, just driver-test-all, just test-lock"
}

mode="all"
case "${1:-}" in
  "") ;;
  --staged) mode="staged" ;;
  --list) list_checks; exit 0 ;;
  *) echo "usage: tests/check.sh [--staged | --list]" >&2; exit 2 ;;
esac

changed=""
if [[ "$mode" == "staged" ]]; then
  changed="$(git diff --cached --name-only)"
  while IFS= read -r path; do
    [[ -n "$path" ]] || continue
    if matches "$path" "$ALWAYS_ALL_PREFIXES"; then
      mode="all"
      break
    fi
  done <<<"$changed"
fi

log="$(mktemp "${TMPDIR:-/tmp}/check.XXXXXX")"
trap 'rm -f "$log"' EXIT

failed=0
for row in "${CHECKS[@]+"${CHECKS[@]}"}"; do
  IFS='|' read -r name prefixes cmd <<<"$row"
  if [[ "$mode" == "staged" ]]; then
    hit=0
    while IFS= read -r path; do
      [[ -n "$path" ]] || continue
      if matches "$path" "$prefixes"; then
        hit=1
        break
      fi
    done <<<"$changed"
    [[ "$hit" -eq 1 ]] || continue
  fi
  if (eval "$cmd") >"$log" 2>&1; then
    echo "PASS $name"
  else
    echo "FAIL $name"
    sed 's/^/  /' "$log"
    failed=1
  fi
done

if [[ "$failed" -eq 0 ]]; then
  echo "CHECK PASS"
else
  echo "CHECK FAIL"
  exit 1
fi
