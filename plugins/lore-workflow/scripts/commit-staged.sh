#!/usr/bin/env bash
# commit-staged.sh -- commit the staged Lore revision, but only if it is still
# exactly what collect-staged.sh recorded. Never pushes.
#
# Usage: commit-staged.sh [path] --snapshot FILE   (commit message on stdin)
#
# Before committing, `lore status` is read again and compared with the snapshot:
# the revision line (the editor's Automatic Backup may have committed in between)
# and the sorted staged entries (someone may have staged or unstaged files).
#
# Output on success:
#   committed: r<number> <signature>
#   remote: <"Local branch ..." line>   (commits stay local until lore push)
#
# Exit codes:
#   0 = committed
#   1 = error (lore refused, empty message, ...); nothing committed
#   3 = the staged state or revision changed since the snapshot; nothing committed
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

TARGET="."
SNAPSHOT=""
while [ $# -gt 0 ]; do
  case "$1" in
    --snapshot)
      [ -n "${2:-}" ] || { echo "ERROR: --snapshot requires a file" >&2; exit 1; }
      SNAPSHOT="$2"; shift 2 ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done
if [ -z "$SNAPSHOT" ] || [ ! -f "$SNAPSHOT" ]; then
  echo "ERROR: --snapshot FILE (from collect-staged.sh) is required" >&2
  exit 1
fi

MESSAGE="$(cat | tr -d '\r')"
# Trim trailing blank lines.
MESSAGE="$(printf '%s' "$MESSAGE" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}')"
if [ -z "$(printf '%s' "$MESSAGE" | tr -d '[:space:]')" ]; then
  echo "ERROR: empty commit message" >&2
  exit 1
fi

lw_resolve_lore
lw_repo_root "$TARGET"

SNAP_ROOT="$(tr -d '\r' < "$SNAPSHOT" | awk -F= '$1 == "root" { sub(/^root=/, ""); print; exit }')"
if [ "$SNAP_ROOT" != "$REPO_ROOT" ]; then
  echo "ERROR: snapshot was taken for $SNAP_ROOT, not $REPO_ROOT" >&2
  exit 1
fi

STATUS="$(lw_lore status 2>&1 | tr -d '\r')" || { printf '%s\n' "$STATUS" >&2; exit 1; }
NOW="$(mktemp)"
trap 'rm -f "$NOW"' EXIT
{
  echo "root=$REPO_ROOT"
  echo "revision=$(printf '%s\n' "$STATUS" | grep -E '^On branch ' | head -n 1 || true)"
  # An empty staged state (e.g. the editor's Automatic Backup took it) is a valid
  # comparison result, so grep finding nothing must not end the script.
  printf '%s\n' "$STATUS" | lw_parse_status staged | { grep . || true; } | sort
} > "$NOW"

if ! diff -q "$SNAPSHOT" "$NOW" >/dev/null; then
  echo "CONFLICT: the staged state changed after it was collected; nothing was committed"
  diff "$SNAPSHOT" "$NOW" | grep -E '^[<>]' | sed -e 's/^</  was:/' -e 's/^>/  now:/' || true
  exit 3
fi

if ! OUT="$(lw_lore commit "$MESSAGE" 2>&1)"; then
  printf '%s\n' "$OUT" | tr -d '\r' >&2
  exit 1
fi
printf '%s\n' "$OUT" | tr -d '\r'

AFTER="$(lw_lore status --revision-only 2>&1 | tr -d '\r' || true)"
REV="$(printf '%s\n' "$AFTER" | sed -n 's/^On branch .* revision \([0-9][0-9]*\) -> \([^ ]*\).*/r\1 \2/p' | head -n 1)"
echo "committed: ${REV:-unknown}"
echo "remote: $(printf '%s\n' "$AFTER" | grep -E '^Local branch ' | head -n 1 || echo unknown)"
