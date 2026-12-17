#!/usr/bin/env bash
set -euo pipefail

for cmd in git zip; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "Error: required command '$cmd' is not on PATH." >&2
    exit 1
  fi
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(git describe --tags --always 2>/dev/null || echo "dev")"
if [[ -z "$VERSION" ]]; then
  VERSION="dev"
fi

DIST_DIR="$REPO_ROOT/dist"
STAGE_NAME="node-red-portable-${VERSION}"
STAGE_DIR="$DIST_DIR/$STAGE_NAME"
ZIP_NAME="${STAGE_NAME}.zip"
ZIP_PATH="$DIST_DIR/$ZIP_NAME"

case "$STAGE_DIR" in
  "$DIST_DIR/"?*) ;;
  *)
    echo "Error: invalid staging directory: $STAGE_DIR" >&2
    exit 1
    ;;
esac

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR"

git archive HEAD | tar -x -C "$STAGE_DIR"

offending=()
while IFS= read -r path; do
  offending+=("$path")
done < <(
  {
    if [[ -d "$STAGE_DIR/sites" ]]; then
      find "$STAGE_DIR/sites" -mindepth 1 -maxdepth 1 -type d ! -name "_template"
    fi
    for rdir in "$STAGE_DIR/runtime/data" "$STAGE_DIR/runtime/exports"; do
      if [[ -e "$rdir" || -L "$rdir" ]]; then
        find "$rdir"
      fi
    done
    find "$STAGE_DIR" -name "sample-design"
    find "$STAGE_DIR" -name "*.wtp"
    find "$STAGE_DIR" \( -type f -o -type l \) \( -name "*_cred.json" -o -name ".env*" -o -name "*.tgz" \)
  } | sort -u
)

if [[ ${#offending[@]} -gt 0 ]]; then
  echo "Error: staged tree contains forbidden paths:" >&2
  printf '  %s\n' "${offending[@]+"${offending[@]}"}" >&2
  case "$STAGE_DIR" in
    "$DIST_DIR/"?*)
      rm -rf "$STAGE_DIR"
      ;;
  esac
  exit 1
fi

shopt -s nullglob
vendor_zips=("$REPO_ROOT/vendor"/*.zip)
vendor_pdfs=("$REPO_ROOT/vendor"/*.pdf)
shopt -u nullglob
if [[ ${#vendor_zips[@]} -gt 0 ]]; then
  mkdir -p "$STAGE_DIR/vendor"
  cp -f "${vendor_zips[@]+"${vendor_zips[@]}"}" "$STAGE_DIR/vendor/"
else
  echo "Warning: no vendor/*.zip files found in working tree" >&2
fi

if [[ ${#vendor_pdfs[@]} -gt 0 ]]; then
  mkdir -p "$STAGE_DIR/vendor"
  cp -f "${vendor_pdfs[@]+"${vendor_pdfs[@]}"}" "$STAGE_DIR/vendor/"
else
  echo "Warning: no vendor/*.pdf files found in working tree" >&2
fi

if [[ -d "$STAGE_DIR/skills" ]]; then
  shopt -s nullglob
  skill_dirs=("$STAGE_DIR/skills"/*/)
  shopt -u nullglob
  if [[ ${#skill_dirs[@]} -gt 0 ]]; then
    mkdir -p "$STAGE_DIR/.claude/skills" "$STAGE_DIR/.agents/skills"
    for skill_dir in "${skill_dirs[@]+"${skill_dirs[@]}"}"; do
      skill_name="$(basename "${skill_dir%/}")"
      rm -rf "$STAGE_DIR/.claude/skills/$skill_name" "$STAGE_DIR/.agents/skills/$skill_name"
      cp -R "${skill_dir%/}" "$STAGE_DIR/.claude/skills/$skill_name"
      cp -R "${skill_dir%/}" "$STAGE_DIR/.agents/skills/$skill_name"
    done
  fi
fi

if [[ -f "$STAGE_DIR/runtime/nr" ]]; then
  chmod +x "$STAGE_DIR/runtime/nr"
fi

shopt -s nullglob
stage_scripts=("$STAGE_DIR/scripts"/*.sh "$STAGE_DIR/drivers"/*/*/test.sh)
shopt -u nullglob
if [[ ${#stage_scripts[@]} -gt 0 ]]; then
  chmod +x "${stage_scripts[@]+"${stage_scripts[@]}"}"
fi

rm -f "$ZIP_PATH"
(
  cd "$DIST_DIR"
  zip -qr "$ZIP_NAME" "$STAGE_NAME"
)

case "$STAGE_DIR" in
  "$DIST_DIR/"?*)
    rm -rf "$STAGE_DIR"
    ;;
  *)
    echo "Error: refusing to remove staging dir outside dist/: $STAGE_DIR" >&2
    exit 1
    ;;
esac

ZIP_SIZE="$(du -h "$ZIP_PATH" | cut -f1)"
echo "dist/${ZIP_NAME} (${ZIP_SIZE})"
