#!/usr/bin/env bash
# lore-language.sh -- read or store the language Lore commit messages are written in.
#
# Lore has no per-clone config like git's .git/config, and the .lore/ directory
# belongs to Lore, so the value is kept per repository id in
# config/lore-workflow/commit-language.tsv of the user data area ($ADF_HOME or
# ~/.adf). Every working copy of the same
# Lore repository on this machine shares it.
#
# Usage:
#   lore-language.sh [path]                 print the stored value
#   lore-language.sh --set <en|ja> [path]   store a value
#
# Output: commit_language: en | ja | unset | unset (invalid value: <value>)
# Exit codes: 0 = success, 1 = error (not a Lore repository, lore missing, ...)
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"

SET_VALUE=""
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    --set)
      case "${2:-}" in
        en|ja) SET_VALUE="$2"; shift 2 ;;
        *) echo "ERROR: --set requires en or ja (got: ${2:-<none>})" >&2; exit 1 ;;
      esac
      ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"
REPO_ID="$(lw_repo_id)"
if [ -z "$REPO_ID" ]; then
  echo "ERROR: could not read the repository id (lore status failed)" >&2
  exit 1
fi

if [ -n "$SET_VALUE" ]; then
  lw_set_language "$REPO_ID" "$SET_VALUE"
  echo "commit_language: $SET_VALUE"
  exit 0
fi

CURRENT="$(lw_get_language "$REPO_ID")"
case "$CURRENT" in
  en|ja) echo "commit_language: $CURRENT" ;;
  "") echo "commit_language: unset" ;;
  *) echo "commit_language: unset (invalid value: $CURRENT)" ;;
esac
