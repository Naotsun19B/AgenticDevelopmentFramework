#!/usr/bin/env bash
# export-git.sh -- replay a Lore working copy's history into a Git repository
# (wrapper for export-git.py: resolves lore, the repository root and the paths).
#
# Usage:
#   export-git.sh --dest DIR [options] [path]
#
# Options (passed through to export-git.py):
#   --author "Name <email>"   one identity for every commit (e.g. the GitHub account)
#   --email NAME=EMAIL        e-mail for one Lore creator name (repeatable)
#   --exclude PATTERN         also leave PATTERN out (repeatable; name, **/name, **/*.ext)
#   --no-default-excludes     keep .claude, .mcp.json, ... if Lore tracked them
#   --squash-auto             fold each run of [Automatic Backup] revisions into one commit
#   --lfs                     store *.uasset / *.umap with Git LFS (new exports only)
#   --limit N                 write at most N commits this run
#   --jobs N                  parallel file writes (default 4)
#   --dry-run                 only report what would be exported
#
# The destination must be outside the Lore working copy. Nothing is pushed.
# Exit codes: 0 = success, 1 = error
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

PASS=()
DEST=""
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    --dest) DEST="${2:-}"; shift 2 ;;
    --author|--email|--exclude|--limit|--jobs) PASS+=("$1" "${2:-}"); shift 2 ;;
    --no-default-excludes|--squash-auto|--lfs|--dry-run) PASS+=("$1"); shift ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done
[ -n "$DEST" ] || { echo "ERROR: --dest DIR is required" >&2; exit 1; }

lw_resolve_lore
lw_repo_root "$TARGET"

to_native() {
  if command -v cygpath >/dev/null 2>&1; then cygpath -m "$1"; else printf '%s\n' "$1"; fi
}
mkdir -p "$(dirname "$DEST")"
DEST_ABS="$(cd "$(dirname "$DEST")" && pwd)/$(basename "$DEST")"

# The launcher passes the command the deploy chose to run Python; started without it, python
# is used where there is one, else python3.
PY="${ADF_PYTHON:-}"
if [ -z "$PY" ]; then
  PY="python"
  command -v python >/dev/null 2>&1 || PY="python3"
fi
exec "$PY" -I "$SCRIPT_DIR/export-git.py" \
  --repo "$(to_native "$REPO_ROOT")" \
  --dest "$(to_native "$DEST_ABS")" \
  --lore "$(to_native "$LORE")" \
  "${PASS[@]+"${PASS[@]}"}"
