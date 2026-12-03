#!/usr/bin/env bash
# collect-staged.sh -- gather what is staged in a Lore working copy, for the committer.
#
# Usage: collect-staged.sh [path]
#
# Output sections:
#   === REPOSITORY ===        root / repository id / editor running or not
#   === STATUS ===            raw `lore status`
#   === STAGED FILES ===      "<code> <path>" per staged entry (paths relative to the root)
#   === UNSTAGED FILES ===    "<code> <path>" per dirty-but-unstaged entry (never committed)
#   === DIFF ===              `lore diff` of staged text files (current revision -> file on disk)
#   === COMMIT LANGUAGE ===   COMMIT_LANGUAGE=en|ja|unset
#   STAGED_SNAPSHOT=<file>    what commit-staged.sh compares against before committing
#
# Lore keeps a single staged state per working copy and the UEFN editor can
# commit it on its own ("[Automatic Backup]"), so the snapshot records the
# revision and the staged entries; commit-staged.sh refuses when either moved.
#
# Exit codes:
#   0 = something is staged
#   1 = error, or a pending merge (commit that from the editor)
#   2 = nothing staged
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

TARGET="${1:-.}"
lw_resolve_lore
lw_repo_root "$TARGET"

STATUS="$(lw_lore status 2>&1 | tr -d '\r')" || { printf '%s\n' "$STATUS" >&2; exit 1; }
STAGED="$(printf '%s\n' "$STATUS" | lw_parse_status staged)"
UNSTAGED="$(printf '%s\n' "$STATUS" | lw_parse_status unstaged)"
REPO_ID="$(printf '%s\n' "$STATUS" | awk '$1 == "Repository" { print $2; exit }')"
REVISION_LINE="$(printf '%s\n' "$STATUS" | grep -E '^On branch ' | head -n 1 || true)"

echo "=== REPOSITORY ==="
echo "root: $REPO_ROOT"
echo "repository_id: $REPO_ID"
if lw_editor_running; then
  echo "editor: running (it may commit the staged state itself as an Automatic Backup)"
else
  echo "editor: not-running"
fi
echo ""
echo "=== STATUS ==="
printf '%s\n' "$STATUS"
echo ""

if printf '%s\n' "$STATUS" | grep -q '^Pending merge'; then
  echo "ERROR: a merge is pending; finish it from the UEFN editor (or lore) first" >&2
  exit 1
fi

echo "=== STAGED FILES ==="
printf '%s\n' "$STAGED" | grep . || true
echo ""
echo "=== UNSTAGED FILES ==="
printf '%s\n' "$UNSTAGED" | grep . || true
echo ""

if [ -z "$(printf '%s' "$STAGED" | tr -d '[:space:]')" ]; then
  echo "NOTHING_STAGED"
  exit 2
fi

# --- diff of staged text files ---
TEXT_EXT='verse|md|txt|json|ini|py|js|ts|html|css|csv|ya?ml|toml|xml|uefnproject|uplugin|loreignore|gitignore|urcignore'
DIFF_PATHS=()
while IFS= read -r ENTRY; do
  P="${ENTRY#? }"
  CODE="${ENTRY%% *}"
  [ "$CODE" = "D" ] && continue
  if [[ "${P,,}" =~ \.(${TEXT_EXT})$ ]] || [[ "${P,,}" =~ (^|/)\.(loreignore|gitignore|urcignore)$ ]]; then
    [ -f "$REPO_ROOT/$P" ] && DIFF_PATHS+=("$P")
  fi
done <<< "$STAGED"

echo "=== DIFF ==="
echo "(current revision -> file on disk; a file edited again after staging shows the newer content)"
if [ "${#DIFF_PATHS[@]}" -gt 0 ]; then
  # A failing diff only costs the committer detail; the staged list is still accurate.
  { lw_lore diff "${DIFF_PATHS[@]}" 2>&1 || echo "(lore diff failed)"; } | tr -d '\r' | head -n 4000 || true
else
  echo "(no staged text files; binary assets are listed above only)"
fi
echo ""

# --- language ---
LANG_VALUE="$(lw_get_language "$REPO_ID")"
case "$LANG_VALUE" in en|ja) ;; *) LANG_VALUE="unset" ;; esac
echo "=== COMMIT LANGUAGE ==="
echo "COMMIT_LANGUAGE=$LANG_VALUE"
echo ""

# --- snapshot ---
SNAP_DIR="${TMPDIR:-/tmp}/lore-workflow"
mkdir -p "$SNAP_DIR"
SNAPSHOT="$(mktemp "$SNAP_DIR/staged.XXXXXX")"
{
  echo "root=$REPO_ROOT"
  echo "revision=$REVISION_LINE"
  printf '%s\n' "$STAGED" | grep . | sort
} > "$SNAPSHOT"
echo "STAGED_SNAPSHOT=$SNAPSHOT"
