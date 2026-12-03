#!/usr/bin/env bash
# lore-status.sh -- show where a Lore working copy stands.
#
# Usage:
#   lore-status.sh [--scan] [path]     (path defaults to CWD; any directory inside the repository)
#
# --scan walks the file system and refreshes Lore's dirty flags so files changed
# outside the editor (VS Code, scripts, Claude) show up. It writes Lore's local
# state (no file content changes), so it is opt-in.
#
# Output sections:
#   === REPOSITORY ===   root / lore executable and version / repository id / editor
#   === STATUS ===       raw `lore status` output
#   === SUMMARY ===      staged_count / unstaged_count / remote / pending_merge
#
# Exit codes: 0 = success, 1 = error
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

SCAN=false
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    --scan) SCAN=true; shift ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"

if [ "$SCAN" = true ]; then
  STATUS="$(lw_lore status --scan 2>&1)" || { printf '%s\n' "$STATUS" >&2; exit 1; }
else
  STATUS="$(lw_lore status 2>&1)" || { printf '%s\n' "$STATUS" >&2; exit 1; }
fi
STATUS="$(printf '%s\n' "$STATUS" | tr -d '\r')"

echo "=== REPOSITORY ==="
echo "root: $REPO_ROOT"
echo "lore: $LORE ($("$LORE" --version 2>/dev/null | tr -d '\r'); from $LORE_SOURCE)"
echo "repository_id: $(printf '%s\n' "$STATUS" | awk '$1 == "Repository" { print $2; exit }')"
if lw_editor_running; then echo "editor: running"; else echo "editor: not-running"; fi
echo "scan: $SCAN"
echo ""
echo "=== STATUS ==="
printf '%s\n' "$STATUS"
echo ""
echo "=== SUMMARY ==="
echo "staged_count: $(printf '%s\n' "$STATUS" | lw_parse_status staged | grep -c . || true)"
echo "unstaged_count: $(printf '%s\n' "$STATUS" | lw_parse_status unstaged | grep -c . || true)"
REMOTE_LINE="$(printf '%s\n' "$STATUS" | grep -E '^Local branch ' | head -n 1 || true)"
echo "remote: ${REMOTE_LINE:-unknown}"
if printf '%s\n' "$STATUS" | grep -q '^Pending merge'; then
  echo "pending_merge: yes"
else
  echo "pending_merge: no"
fi
