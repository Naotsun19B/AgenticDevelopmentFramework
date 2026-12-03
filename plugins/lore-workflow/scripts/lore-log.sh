#!/usr/bin/env bash
# lore-log.sh -- list Lore revisions, optionally with the files each one changed.
#
# Usage:
#   lore-log.sh [-n N] [--files] [--no-auto] [path]
#
#   -n N        number of revisions (default 20)
#   --files     also list the changed paths of each revision (A/M/D lines from
#               `lore revision diff <parent> --target <revision>`)
#   --no-auto   hide editor "[Automatic Backup]" revisions
#
# Output: one block per revision, newest first
#   --- r<number> <short signature> <date> <creator>
#       <message lines>
#       <code> <path>          (with --files)
#
# Exit codes: 0 = success, 1 = error
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

COUNT=20
FILES=false
NO_AUTO=false
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    -n)
      [[ "${2:-}" =~ ^[0-9]+$ ]] || { echo "ERROR: -n requires a number" >&2; exit 1; }
      COUNT="$2"; shift 2 ;;
    --files) FILES=true; shift ;;
    --no-auto) NO_AUTO=true; shift ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"

HISTORY="$(lw_lore history "$COUNT" 2>&1 | tr -d '\r')" || { printf '%s\n' "$HISTORY" >&2; exit 1; }

# Flatten each revision block to: number \t signature \t date \t creator \t message (lines joined by \x1f)
RECORDS="$(printf '%s\n' "$HISTORY" | awk -f "$SCRIPT_DIR/parse-history.awk")"

while IFS=$'\t' read -r NUM SIG DATE CREATOR MSG; do
  [ -n "$NUM" ] || continue
  if [ "$NO_AUTO" = true ] && [[ "$MSG" == "[Automatic Backup]"* ]]; then
    continue
  fi
  echo "--- r$NUM ${SIG:0:12} $DATE $CREATOR"
  printf '%s\n' "$MSG" | tr '\037' '\n' | sed 's/^/    /'
  if [ "$FILES" = true ]; then
    PARENT="$(lw_lore revision info "$SIG" 2>/dev/null | tr -d '\r' | awk -F' *: *' '$1 == "Parent" { print $2; exit }')"
    if [ -z "$PARENT" ]; then
      echo "    (initial revision)"
    else
      lw_lore revision diff "$PARENT" --target "$SIG" 2>&1 | tr -d '\r' | sed 's/^/    /'
    fi
  fi
done <<< "$RECORDS"
