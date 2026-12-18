#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/.." && pwd)"
LINT="$SCRIPT_DIR/portability-lint.sh"

if [[ ! -f "$LINT" ]]; then
  echo "Error: Lint script not found: $LINT" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${REPO_ROOT}/tests/.portability-lint-selftest.XXXXXX")"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

failures=0
bad_count=0

check_bad() {
  local name="$1"
  local content="$2"
  local file="${WORK_DIR}/bad_${bad_count}.sh"
  bad_count=$((bad_count + 1))

  printf '#!/usr/bin/env bash\n%s\n' "$content" >"$file"
  if bash "$LINT" "$file" >/dev/null 2>&1; then
    printf 'FAIL: missed bad snippet [%s]: %s\n' "$name" "$content" >&2
    failures=$((failures + 1))
  fi
}

check_bad "mapfile" 'mapfile -t lines <input.txt'
check_bad "readarray-parens" '$(readarray -t lines <input.txt)'
check_bad "declare-A" 'declare -A cache=()'
check_bad "case-mod" 'lower="${x,,}"'
check_bad "redir-and-gt" 'echo hi &>>out.log'
check_bad "pipe-and" 'echo hi |& cat'
check_bad "neg-array-idx" 'echo "${arr[-1]}"'
check_bad "empty-array" 'printf "%s\n" "${arr[@]}"'
check_bad "printf-v-array" 'printf -v "arr[0]" "%s" val'
check_bad "wait-n-semicolon" 'wait -n;'
check_bad "sed-i-nosuffix" "sed -i 's/a/b/' file.txt"
check_bad "sed-i-e" "sed -i -e 's/a/b/' file.txt"
check_bad "sed-Ei" "sed -Ei 's/a/b/' file.txt"
check_bad "date-d" "date -d 'yesterday'"
check_bad "stat-c" "stat -c '%s' file.txt"
check_bad "grep-Po" "grep -Po '[0-9]+' file.txt"
check_bad "readlink-f" 'readlink -f "$0"'
check_bad "realpath-parens" 'dir="$(realpath x)"'
check_bad "realpath-bare-parens" 'dir="$(realpath)"'
check_bad "realpath-semicolon" 'realpath;'
check_bad "timeout" 'timeout 5 sleep 1'
check_bad "find-printf" "find . -printf '%p\n'"
check_bad "sort-Vr" 'sort -Vr versions.txt'
check_bad "base64-w0" 'base64 -w0 file.bin'
check_bad "mktemp-parens" 'tmp="$(mktemp)"'
check_bad "mktemp-semicolon" 'mktemp;'
check_bad "mktemp-suffix" 'tmp="$(mktemp "/tmp/selftest.XXXXXX.json")"'

good_file="${WORK_DIR}/good.sh"
cat >"$good_file" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail

# Comments mentioning $(mktemp) sed -Ei grep -Po sort -Vr base64 -w0 mapfile declare -A ${x,,} must be ignored.
tmp_file="$(mktemp "${TMPDIR:-/tmp}/selftest.XXXXXX")"
sed -i.bak 's/foo/bar/' "$tmp_file"
sed -i '' 's/bar/baz/' "$tmp_file"
grep -En '^[0-9]+$' "$tmp_file" || true
LC_ALL=C sort -u "$tmp_file" >/dev/null
base64 <"$tmp_file" >/dev/null
lower="$(printf '%s' "$tmp_file" | tr '[:upper:]' '[:lower:]')"
echo "$lower" >>"$tmp_file" 2>&1
echo "ok" 2>&1 | cat >/dev/null
arr=()
printf '%s\n' "${arr[@]+"${arr[@]}"}"
while IFS= read -r line; do
  : "$line"
done <"$tmp_file"
mapfile -t waived <"$tmp_file" # portable: waiver-test
EOF

if ! good_out="$(bash "$LINT" "$good_file" 2>&1)"; then
  printf 'FAIL: good file rejected:\n%s\n' "$good_out" >&2
  failures=$((failures + 1))
fi

if [[ "$failures" -gt 0 ]]; then
  echo "SELFTEST FAIL ($failures failure(s))" >&2
  exit 1
fi

echo "SELFTEST PASS ($bad_count bad snippets caught, 1 good file passed)"
