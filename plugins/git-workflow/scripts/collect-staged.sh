#!/usr/bin/env bash
# collect-staged.sh -- gather everything needed to write a commit message
# for the currently staged changes, in one call.
#
# Usage:
#   collect-staged.sh [repo-path]   (defaults to CWD)
#
# <repo-path> may be any directory inside the repository. Every path in the report
# and in the snapshot is relative to the repository root, whichever it is.
#
# Exit codes:
#   0 = staged changes exist (report printed to stdout; check the LFS CHECK section)
#   1 = not a git repository, or the index has unmerged entries
#   2 = nothing staged (status + unstaged summary printed for context)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=staged-snapshot-lib.sh
. "$SCRIPT_DIR/staged-snapshot-lib.sh"

REPO_DIR="${1:-.}"
cd "$REPO_DIR"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "ERROR: not a git repository: ${REPO_DIR}" >&2
  exit 1
fi

# From here on the report is produced at the repository root, so that the paths
# `git status` prints and the pathspecs used below agree with the snapshot's.
gw_enter_repo_root || exit 1

STAGED_COUNT=$(git diff --cached --name-only | wc -l)
if [ "$STAGED_COUNT" -eq 0 ]; then
  echo "=== STATUS ==="
  git status -sb
  echo ""
  echo "=== UNSTAGED CHANGES ==="
  git diff --stat
  echo ""
  echo "STAGED_EMPTY=true"
  exit 2
fi

# What is staged *right now*: for every path, the mode and blob id the index holds.
# Everything downstream commits these records rather than whatever the index (or
# the working tree) holds later. With more than one session in the repository,
# another one can stage its own work - or re-stage one of these very files - while
# a commit message is still being written; recording the blob ids is what lets
# commit-staged.sh commit exactly this content and notice such a re-stage.
#
# Each run gets its own directory, so concurrent runs never overwrite each other.
RUN_DIR="$(gw_new_run_dir)"
STAGED_PATHS_FILE="${RUN_DIR}/staged"
gw_write_staged_records "$STAGED_PATHS_FILE"

echo "=== STATUS ==="
git status -sb

echo ""
echo "=== STAGED PATHS SNAPSHOT ==="
echo "STAGED_PATHS_FILE=${STAGED_PATHS_FILE}"
echo "(pass this to commit-staged.sh with --paths-from: it commits exactly the content"
echo " staged at this moment, and refuses if any of these paths is re-staged before then)"
echo "(every path in this report and in the snapshot is relative to the repository root:"
echo " $(git rev-parse --show-toplevel))"

echo ""
echo "=== COMMIT LANGUAGE ==="
# Stored by git-workflow:init or the commit skill; "unset" means nobody chose yet.
bash "$SCRIPT_DIR/commit-language.sh" . | sed 's/^commit_language: /COMMIT_LANGUAGE=/'

echo ""
echo "=== LFS CHECK ==="
# Reported here so that a mismatch is known before a message is written;
# commit-staged.sh runs the same check again as the actual gate.
LFS_EXIT=0
bash "$SCRIPT_DIR/check-lfs.sh" . "$STAGED_PATHS_FILE" || LFS_EXIT=$?
if [ "$LFS_EXIT" -ne 0 ] && [ "$LFS_EXIT" -ne "$GW_EXIT_LFS_MISMATCH" ]; then
  echo "(LFS check could not run: exit ${LFS_EXIT})"
fi

echo ""
echo "=== STAGED FILES ==="
git diff --cached --stat

echo ""
echo "=== RECENT COMMITS ==="
# A repo with no commits yet makes `git log` fail; that is not an error here.
git log --oneline -5 2>/dev/null || echo "(no commits yet)"

echo ""
echo "=== STAGED DIFF ==="
DIFF_LINES=$(git diff --cached | wc -l)
if [ "$DIFF_LINES" -gt 10000 ]; then
  # Too large to dump whole; show only the most-changed files.
  echo "(diff is ${DIFF_LINES} lines; showing the 10 most-changed files only)"
  echo ""
  git diff --cached --stat | head -n 10 | awk '{print $1}' | while read -r file; do
    [ -n "$file" ] && git diff --cached -- "$file" 2>/dev/null
  done
else
  git diff --cached
fi
