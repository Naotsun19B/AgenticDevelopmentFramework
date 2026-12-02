#!/usr/bin/env bash
# detect-forge.sh -- resolve which hosting forge (and which repository slug)
# an issue-related operation should target.
#
# Usage:
#   detect-forge.sh [path-or-slug]   (defaults to CWD)
#
#   The argument is either a local working-copy path or an "owner/name" slug.
#   A slug is passed through as-is; a path is resolved through its git remote.
#
# Output (stdout, key: value):
#   forge: github | unsupported | none
#   repo:  owner/name              (forge: github only)
#   root:  absolute working-tree root (path input only)
#   auth:  ok | missing            (forge: github only)
#
# Exit codes:
#   0 = a GitHub repository was resolved
#   1 = the path does not exist / is not a git repository
#   2 = a remote exists but is not GitHub (forge: unsupported)
#   3 = GitHub resolved but `gh` is unavailable or unauthenticated
set -euo pipefail

TARGET="${1:-.}"

emit_auth() {
  if ! command -v gh >/dev/null 2>&1; then
    echo "auth: missing"
    echo "ERROR: gh CLI is not installed" >&2
    return 3
  fi
  if ! gh auth status >/dev/null 2>&1; then
    echo "auth: missing"
    echo "ERROR: gh CLI is not authenticated (run: gh auth login)" >&2
    return 3
  fi
  echo "auth: ok"
  return 0
}

# An "owner/name" slug: a single slash, no other path separators.
if [[ "$TARGET" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] && [ ! -d "$TARGET" ]; then
  echo "forge: github"
  echo "repo: $TARGET"
  emit_auth
  exit $?
fi

if [ ! -d "$TARGET" ]; then
  echo "ERROR: path does not exist and is not an owner/name slug: $TARGET" >&2
  exit 1
fi

cd "$TARGET"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "forge: none"
  echo "ERROR: not a git repository: $TARGET" >&2
  exit 1
fi

ROOT="$(git rev-parse --show-toplevel)"

REMOTE_URL=""
for REMOTE in origin upstream; do
  if REMOTE_URL="$(git remote get-url "$REMOTE" 2>/dev/null)"; then
    break
  fi
  REMOTE_URL=""
done

if [ -z "$REMOTE_URL" ]; then
  echo "forge: none"
  echo "root: $ROOT"
  echo "ERROR: no origin/upstream remote configured" >&2
  exit 1
fi

case "$REMOTE_URL" in
  *github.com*) ;;
  *)
    echo "forge: unsupported"
    echo "root: $ROOT"
    echo "ERROR: remote is not on github.com: $REMOTE_URL" >&2
    exit 2
    ;;
esac

# Normalize both https://github.com/owner/name(.git) and git@github.com:owner/name(.git).
SLUG="${REMOTE_URL#*github.com}"
SLUG="${SLUG#:}"
SLUG="${SLUG#/}"
SLUG="${SLUG%.git}"
SLUG="${SLUG%/}"

echo "forge: github"
echo "repo: $SLUG"
echo "root: $ROOT"
emit_auth
exit $?
