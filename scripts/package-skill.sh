#!/usr/bin/env bash
set -euo pipefail

for cmd in git python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' is not on PATH." >&2
    exit 1
  fi
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

GIT_SHA="$(git rev-parse --short HEAD)"
DIST_DIR="$REPO_ROOT/dist"
PKG_NAME="wyrestorm-node-red-flows"
ZIP_REL="dist/${PKG_NAME}-skill-${GIT_SHA}.zip"
ZIP_PATH="$REPO_ROOT/$ZIP_REL"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/${PKG_NAME}.XXXXXX")"
trap 'rm -rf "$TMP_DIR"' EXIT

STAGE_ROOT="$TMP_DIR/$PKG_NAME"
mkdir -p "$STAGE_ROOT/reference" "$STAGE_ROOT/components" "$STAGE_ROOT/tools"

copy_required() {
  src="$1"
  dst="$2"
  if [ ! -f "$src" ]; then
    echo "Error: missing source file: $src" >&2
    exit 1
  fi
  cp -f "$src" "$dst"
}

copy_required "skill-package/${PKG_NAME}/SKILL.md" "$STAGE_ROOT/SKILL.md"
copy_required "docs/style-guide.md" "$STAGE_ROOT/reference/style-guide.md"
copy_required "components/hold-press.json" "$STAGE_ROOT/components/hold-press.json"
copy_required "components/expect-confirm.json" "$STAGE_ROOT/components/expect-confirm.json"
copy_required "components/watchdog.json" "$STAGE_ROOT/components/watchdog.json"
copy_required "components/README.md" "$STAGE_ROOT/components/README.md"
copy_required "tools/validate_flow.py" "$STAGE_ROOT/tools/validate_flow.py"

mkdir -p "$DIST_DIR"

python3 - "$STAGE_ROOT" "$ZIP_PATH" "$PKG_NAME" "$ZIP_REL" <<'PY'
import re
import sys
import zipfile
from pathlib import Path

stage_root = Path(sys.argv[1])
zip_path = Path(sys.argv[2])
pkg_name = sys.argv[3]
zip_rel = sys.argv[4]

skill_text = (stage_root / "SKILL.md").read_text(encoding="utf-8")
refs = sorted(set(re.findall(r"`((?:reference|components|tools)/[^`\s)]*)`", skill_text)))
missing = [ref for ref in refs if not (stage_root / ref).exists()]
if missing:
    sys.stderr.write(f"Error: SKILL.md references missing packaged path(s): {', '.join(missing)}\n")
    sys.exit(1)

files = sorted(p for p in stage_root.rglob("*") if p.is_file())
with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for path in files:
        arcname = f"{pkg_name}/{path.relative_to(stage_root).as_posix()}"
        zf.write(path, arcname)

print(zip_rel)
with zipfile.ZipFile(zip_path, "r") as zf:
    for name in zf.namelist():
        print(f"  {name}")
PY
