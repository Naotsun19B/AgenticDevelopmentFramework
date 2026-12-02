#!/usr/bin/env bash
# commit-language.sh -- read or store the language commit messages are written in.
#
# The value lives in the repository-local git config (.git/config) as
# git-workflow.commitLanguage. It is per clone and never adds a tracked file;
# linked worktrees of one repository share it.
#
# Usage:
#   commit-language.sh [repo-path]                 print the stored value
#   commit-language.sh --set <en|ja> [repo-path]   store a value
#   (repo-path defaults to CWD)
#
# Output (stdout):
#   commit_language: en | ja | unset | unset (invalid value: <value>)
#   A path that is not a git repository (yet) reads as unset.
#
# Exit codes:
#   0 = success
#   1 = error (message on stderr)
set -euo pipefail

CONFIG_KEY="git-workflow.commitLanguage"
SET_VALUE=""
REPO_DIR="."

while [ $# -gt 0 ]; do
  case "$1" in
    --set)
      case "${2:-}" in
        en|ja) SET_VALUE="$2"; shift 2 ;;
        *)
          echo "ERROR: --set requires en or ja (got: ${2:-<none>})" >&2
          exit 1
          ;;
      esac
      ;;
    -*)
      echo "ERROR: unknown option: $1" >&2
      exit 1
      ;;
    *) REPO_DIR="$1"; shift ;;
  esac
done

if [ ! -d "$REPO_DIR" ]; then
  echo "ERROR: path does not exist: $REPO_DIR" >&2
  exit 1
fi
cd "$REPO_DIR"

IS_REPO=false
if git rev-parse --git-dir >/dev/null 2>&1; then
  IS_REPO=true
fi

if [ -n "$SET_VALUE" ]; then
  if [ "$IS_REPO" != true ]; then
    echo "ERROR: not a git repository: $REPO_DIR" >&2
    exit 1
  fi
  git config --local "$CONFIG_KEY" "$SET_VALUE"
  echo "commit_language: $SET_VALUE"
  exit 0
fi

if [ "$IS_REPO" != true ]; then
  echo "commit_language: unset"
  exit 0
fi

CURRENT="$(git config --local --get "$CONFIG_KEY" || true)"
case "$CURRENT" in
  en|ja) echo "commit_language: $CURRENT" ;;
  "") echo "commit_language: unset" ;;
  # A hand-edited value is not guessed at; the caller asks again.
  *) echo "commit_language: unset (invalid value: $CURRENT)" ;;
esac
