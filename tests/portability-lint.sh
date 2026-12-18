#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"

targets=()
if [[ $# -gt 0 ]]; then
  targets=("$@")
else
  targets=("$REPO_ROOT/runtime/nr" "$REPO_ROOT/tests/verify.sh" "$REPO_ROOT/tests/check.sh" "$REPO_ROOT/.githooks/pre-commit")
  targets+=("$REPO_ROOT/justfile" "$REPO_ROOT/tests/hooks/validate-edited-flow.sh")
  for f in "$REPO_ROOT/sites/"*/test.sh "$REPO_ROOT/scripts/"*.sh; do
    if [[ -e "$f" ]]; then
      targets+=("$f")
    fi
  done
fi

hits=0

check_pattern() {
  local rule="$1"
  local pattern="$2"
  local file="$3"
  local match line_no line_text

  while IFS= read -r match; do
    [[ -n "$match" ]] || continue
    line_no="${match%%:*}"
    line_text="${match#*:}"

    case "$line_text" in
      *[!$' \t']*) ;;
      *) continue ;;
    esac
    if [[ "$line_text" =~ ^[[:space:]]*# ]]; then
      continue
    fi
    if [[ "$line_text" =~ \#[[:space:]]*portable:[[:space:]]+[^[:space:]] ]]; then
      continue
    fi

    printf '%s:%s: %s: %s\n' "$file" "$line_no" "$rule" "$line_text"
    hits=$((hits + 1))
  done < <(grep -En "$pattern" "$file" || true)
}

check_mktemp() {
  local template_end="XXX['\"]?([[:space:]);|&<>]|$)"
  local file="$1"
  local match line_no line_text

  while IFS= read -r match; do
    [[ -n "$match" ]] || continue
    line_no="${match%%:*}"
    line_text="${match#*:}"

    if [[ "$line_text" =~ ^[[:space:]]*# ]]; then
      continue
    fi
    if [[ "$line_text" =~ \#[[:space:]]*portable:[[:space:]]+[^[:space:]] ]]; then
      continue
    fi
    [[ "$line_text" =~ $template_end ]] && continue

    printf '%s:%s: %s: %s\n' "$file" "$line_no" "mktemp requires a template ending in XXX" "$line_text"
    hits=$((hits + 1))
  done < <(grep -En '(^|[^A-Za-z0-9_.-])mktemp([^A-Za-z0-9_.-]|$)' "$file" || true)
}

check_empty_array() {
  local file="$1"
  local match line_no line_text stripped

  while IFS= read -r match; do
    [[ -n "$match" ]] || continue
    line_no="${match%%:*}"
    line_text="${match#*:}"

    if [[ "$line_text" =~ ^[[:space:]]*# ]]; then
      continue
    fi
    if [[ "$line_text" =~ \#[[:space:]]*portable:[[:space:]]+[^[:space:]] ]]; then
      continue
    fi

    # Both justfile recipes seed args with a required argument.
    case "${file##*/}:$line_text" in
      justfile:*'{{nr}} sim start "${args[@]}"'|justfile:*'python3 drivers/networkhd/nhd-ctl/generate.py "${args[@]}"') continue ;;
    esac
    stripped="$(printf '%s' "$line_text" | sed -E 's/\$\{[A-Za-z_][A-Za-z0-9_]*\[[@*]\]\+"?\$\{[A-Za-z_][A-Za-z0-9_]*\[[@*]\]\}"?\}//g')"
    if [[ "$stripped" =~ \$\{[A-Za-z_][A-Za-z0-9_]*\[[@*]\]\} ]]; then
      printf '%s:%s: %s: %s\n' "$file" "$line_no" 'bash3.2 set -u empty-array hazard (${arr[@]} without + guard)' "$line_text"
      hits=$((hits + 1))
    fi
  done < <(grep -En '\$\{[A-Za-z_][A-Za-z0-9_]*\[[@*]\]\}' "$file" || true)
}

for target in "${targets[@]+"${targets[@]}"}"; do
  if [[ ! -f "$target" ]]; then
    echo "Error: Lint target not found: $target" >&2
    exit 1
  fi

  check_pattern "bash4+ mapfile/readarray" '(^|[^A-Za-z0-9_])(mapfile|readarray)([^A-Za-z0-9_]|$)' "$target"
  check_pattern "bash4+ associative array (declare/typeset -A)" '(^|[^A-Za-z0-9_])(declare|typeset)[[:space:]]+[^#]*-[[:alpha:]]*A' "$target"
  check_pattern "bash4+ case-modification expansion (\${x,,}/\${x^^})" '\$\{[A-Za-z_][A-Za-z0-9_]*(\^\^|,,)' "$target"
  check_pattern "bash4+ &>> redirect" '&>>' "$target"
  check_pattern "bash4+ |& pipe" '\|&' "$target"
  check_pattern "bash4.3+ negative array index" '\[-[0-9]+\]' "$target"
  check_empty_array "$target"
  check_pattern "bash4.3+ printf -v with array" '(^|[^A-Za-z0-9_])printf[[:space:]]+-v[[:space:]]+['\''"]?[A-Za-z_][A-Za-z0-9_]*\[' "$target"
  check_pattern "bash4.3+ wait -n" '(^|[^A-Za-z0-9_])wait[[:space:]]+-n([^A-Za-z0-9_]|$)' "$target"
  check_pattern "GNU sed -i without suffix arg" '(^|[^A-Za-z0-9_.-])sed[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*i([[:space:]]+([^'\''"[:space:]]|'\''[^'\'']|"[^"]|$)|[^A-Za-z0-9_.'\''"[:space:]-]|$)' "$target"
  check_pattern "GNU date -d" '(^|[^A-Za-z0-9_.-])date[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*d([^A-Za-z_-]|$)' "$target"
  check_pattern "GNU stat -c" '(^|[^A-Za-z0-9_.-])stat[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*c([^A-Za-z_-]|$)' "$target"
  check_pattern "GNU grep -P" '(^|[^A-Za-z0-9_.-])grep[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*P[A-Za-z]*([^A-Za-z0-9_-]|$)' "$target"
  check_pattern "GNU readlink -f" '(^|[^A-Za-z0-9_.-])readlink[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*f[A-Za-z]*([^A-Za-z0-9_-]|$)' "$target"
  check_pattern "GNU/non-stock realpath" '(^|[^A-Za-z0-9_./-])realpath([^A-Za-z0-9_.-]|$)' "$target"
  check_pattern "GNU timeout" '(^|[[:space:];|&()])timeout[[:space:]]+[0-9]' "$target"
  check_pattern "GNU find -printf" '(^|[^A-Za-z0-9_.-])find[[:space:]]+([^#]*[[:space:]])?-printf([^A-Za-z0-9_-]|$)' "$target"
  check_pattern "GNU sort -V" '(^|[^A-Za-z0-9_.-])sort[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*V[A-Za-z]*([^A-Za-z0-9_-]|$)' "$target"
  check_pattern "GNU base64 -w" '(^|[^A-Za-z0-9_.-])base64[[:space:]]+([^#]*[[:space:]])?-[A-Za-z]*w([0-9]+|[^A-Za-z_-]|$)' "$target"
  check_mktemp "$target"
done

if [[ "$hits" -gt 0 ]]; then
  exit 1
fi
