#!/usr/bin/env bash
# lore-push.sh -- push local Lore commits of the current branch (`lore push`), with a dry run.
#
# Usage:
#   lore-push.sh [--dry-run] [path]
#
# The outgoing revisions (local revisions newer than the remote one) are listed
# first, so the caller can show the user what leaves the machine. Never passes
# --force or --fast-forward-merge.
#
# Output:
#   === OUTGOING ===   "r<number> <message first line>" per local-only revision
#   === LORE ===       lore output
#   mode: dry-run | applied
# Exit codes: 0 = success (also when there is nothing to push), 1 = error
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

DRY_RUN=false
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"

STATUS="$(lw_lore status --revision-only 2>&1 | tr -d '\r')" || { printf '%s\n' "$STATUS" >&2; exit 1; }
LOCAL_NUM="$(printf '%s\n' "$STATUS" | sed -n 's/^On branch .* revision \([0-9][0-9]*\) -> .*/\1/p' | head -n 1)"
REMOTE_NUM="$(printf '%s\n' "$STATUS" | sed -n 's/^Remote revision \([0-9][0-9]*\) -> .*/\1/p' | head -n 1)"

echo "=== OUTGOING ==="
if [[ "$LOCAL_NUM" =~ ^[0-9]+$ ]] && [[ "$REMOTE_NUM" =~ ^[0-9]+$ ]] && [ "$LOCAL_NUM" -gt "$REMOTE_NUM" ]; then
  lw_lore history --oneline "$((LOCAL_NUM - REMOTE_NUM))" 2>&1 | tr -d '\r' | sed 's/^/r/'
elif [ -z "$REMOTE_NUM" ]; then
  echo "(remote revision unknown; see lore output)"
else
  echo "(none)"
fi
echo ""

ARGS=(push)
[ "$DRY_RUN" = true ] && ARGS+=(--dry-run)
echo "=== LORE ==="
if ! OUT="$(lw_lore "${ARGS[@]}" 2>&1)"; then
  printf '%s\n' "$OUT" | tr -d '\r' >&2
  exit 1
fi
printf '%s\n' "$OUT" | tr -d '\r'
if [ "$DRY_RUN" = true ]; then echo "mode: dry-run"; else echo "mode: applied"; fi
