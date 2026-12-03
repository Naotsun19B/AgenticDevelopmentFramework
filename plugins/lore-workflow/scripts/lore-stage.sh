#!/usr/bin/env bash
# lore-stage.sh -- stage files in a Lore working copy.
#
# Usage:
#   lore-stage.sh [path] --all              stage every dirty entry `lore status` lists
#   lore-stage.sh [path] -- <file>...       stage these files (relative to the repository root)
#
# Lore stages the content on disk at this moment. Files changed outside the
# editor are only listed after `lore-status.sh --scan` (or `lore dirty`).
#
# Output: lore output, then the staged entries (=== STAGED FILES ===)
# Exit codes: 0 = success, 1 = error, 2 = nothing to stage
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

TARGET="."
ALL=false
FILES=()
while [ $# -gt 0 ]; do
  case "$1" in
    --all) ALL=true; shift ;;
    --) shift; FILES=("$@"); break ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"

if [ "$ALL" = true ]; then
  while IFS= read -r ENTRY; do
    [ -n "$ENTRY" ] && FILES+=("${ENTRY#? }")
  done < <(lw_lore status 2>/dev/null | lw_parse_status unstaged)
fi
if [ "${#FILES[@]}" -eq 0 ]; then
  echo "NOTHING_TO_STAGE"
  exit 2
fi

if ! OUT="$(lw_lore stage "${FILES[@]}" 2>&1)"; then
  printf '%s\n' "$OUT" | tr -d '\r' >&2
  exit 1
fi
printf '%s\n' "$OUT" | tr -d '\r'
echo "=== STAGED FILES ==="
lw_lore status 2>/dev/null | lw_parse_status staged
