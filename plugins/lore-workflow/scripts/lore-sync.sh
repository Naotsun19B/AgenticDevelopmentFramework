#!/usr/bin/env bash
# lore-sync.sh -- bring the working copy to a remote state (`lore sync`), with a dry run.
#
# Usage:
#   lore-sync.sh [--dry-run] [--allow-editor] [path] [revision]
#
#   --dry-run       report what would change; touches nothing
#   --allow-editor  sync even though the UEFN editor is running (files would change
#                   under the open editor; normally refused)
#   revision        any `lore sync` target (`@LATEST`, `@12`, a signature, ...);
#                   default: the latest revision of the current branch
#
# Never passes --reset or --force: local modifications are never thrown away here.
#
# Output: the lore output, then
#   mode: dry-run | applied
#   editor: running | not-running
# Exit codes: 0 = success, 1 = error, 6 = refused because the editor is running
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

DRY_RUN=false
ALLOW_EDITOR=false
POSITIONAL=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=true; shift ;;
    --allow-editor) ALLOW_EDITOR=true; shift ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) POSITIONAL+=("$1"); shift ;;
  esac
done
TARGET="${POSITIONAL[0]:-.}"
REVISION="${POSITIONAL[1]:-}"

lw_resolve_lore
lw_repo_root "$TARGET"

EDITOR_STATE="not-running"
if lw_editor_running; then EDITOR_STATE="running"; fi
if [ "$DRY_RUN" != true ] && [ "$EDITOR_STATE" = running ] && [ "$ALLOW_EDITOR" != true ]; then
  echo "REFUSED: the UEFN editor is running; close it (or pass --allow-editor) before syncing"
  echo "editor: running"
  exit 6
fi

ARGS=(sync)
[ "$DRY_RUN" = true ] && ARGS+=(--dry-run)
[ -n "$REVISION" ] && ARGS+=("$REVISION")

if ! OUT="$(lw_lore "${ARGS[@]}" 2>&1)"; then
  printf '%s\n' "$OUT" | tr -d '\r' >&2
  exit 1
fi
printf '%s\n' "$OUT" | tr -d '\r'
if [ "$DRY_RUN" = true ]; then echo "mode: dry-run"; else echo "mode: applied"; fi
echo "editor: $EDITOR_STATE"
