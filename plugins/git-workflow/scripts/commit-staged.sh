#!/usr/bin/env bash
# commit-staged.sh -- commit exactly the staged content recorded in a snapshot,
# with the message read from stdin (multiline-safe; no shell-quoting pitfalls).
#
# Usage:
#   commit-staged.sh [repo-path] [--paths-from SNAPSHOT] <<'EOF'
#   feat: summary line
#
#   - detail
#   EOF
#
# [repo-path] may be any directory inside the repository; the commit is prepared
# at the repository root either way, where the snapshot's paths are valid as they
# are written.
#
# --paths-from SNAPSHOT
#   A snapshot written by collect-staged.sh (or a subset from write-paths-file.sh):
#   one record per path with the mode and blob id that was staged for it. The
#   commit carries exactly those blobs and nothing else:
#
#   - not the working tree: `git commit -- <paths>` would commit each path's
#     current working-tree content, so a file staged as B and edited on to C would
#     be committed as C. Here B is committed and C stays as an unstaged change;
#     hunk-level partial staging is preserved for the same reason.
#   - not other sessions' staging: the index is shared between every session in
#     the repository, and anything staged after the snapshot stays out of the
#     commit and stays staged.
#   - not a re-stage of the same path: if any snapshot path is staged with different
#     content (or unstaged) after the snapshot, nothing is committed and the paths
#     are listed (exit 3). Committing the newer content silently would commit
#     something nobody wrote a message for.
#
#   How: the real index is copied (index writes are atomic renames, so the copy is
#   consistent), the copy is checked against the snapshot, every staged change that
#   is not in the snapshot is reverted to HEAD in the copy, and `git commit` runs
#   with GIT_INDEX_FILE pointing at the copy. That is the same mechanism git itself
#   uses for `git commit -- <paths>`, so pre-commit / commit-msg / post-commit hooks
#   run as usual and see the index being committed. The real index is not written,
#   except to follow a hook that rewrote one of the snapshot's own files (it then
#   receives the committed content for that path, and only if it still holds the
#   snapshot's content there).
#
#   Without --paths-from the index is committed as-is (fallback only: it sweeps in
#   whatever other sessions have staged).
#
# Exit codes:
#   0 = commit created
#   1 = error (not a repo, empty message, bad snapshot, nothing to commit, HEAD
#       moved during preparation, or git commit failed / a hook rejected it)
#   3 = a snapshot path was re-staged or unstaged after the snapshot; not committed
#   4 = an LFS-configured path is staged as a regular blob; not committed
#   5 = committed, but HEAD moved while the commit was being made (inspect it)
#
# On every non-zero exit except 5, HEAD and the real index are exactly as before.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=staged-snapshot-lib.sh
. "$SCRIPT_DIR/staged-snapshot-lib.sh"

REPO_DIR="."
PATHS_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --paths-from)
      PATHS_FILE="${2:-}"
      if [ -z "$PATHS_FILE" ]; then
        echo "ERROR: --paths-from requires a file argument" >&2
        exit 1
      fi
      shift 2
      ;;
    *)
      REPO_DIR="$1"
      shift
      ;;
  esac
done

# Resolved before cd, because a relative --paths-from is relative to where the
# caller stood, not to the repository.
if [ -n "$PATHS_FILE" ]; then
  case "$PATHS_FILE" in
    /*|[A-Za-z]:*) ;;
    *) PATHS_FILE="$(pwd)/$PATHS_FILE" ;;
  esac
fi

cd "$REPO_DIR"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "ERROR: not a git repository: ${REPO_DIR}" >&2
  exit 1
fi

# The snapshot's paths are relative to the repository root and are used as
# pathspecs below. Left in a subdirectory, none of them would match the index and
# an untouched snapshot would be reported as a conflict on every path.
gw_enter_repo_root || exit 1

MESSAGE="$(cat)"
if [ -z "$MESSAGE" ]; then
  echo "ERROR: empty commit message on stdin" >&2
  exit 1
fi

# Best-effort: hand the index lease back as soon as the commit lands, rather than
# waiting for its TTL. A failure here is not a commit failure - the lease expires
# on its own - so it must not change this script's exit code. Not called on a
# failed commit: the session keeps the lease while it fixes things and retries.
release_index_lease() {
  # The lease belongs to the session-coordination pack, which may not be installed. It is reached
  # through the launcher that started this script, so this pack never needs to know where it is.
  # The launcher also passes the command that runs Python here (python3 where there is no python).
  if [ -n "${ADF_LAUNCHER:-}" ]; then
    "${ADF_PYTHON:-python}" "$ADF_LAUNCHER" session-coordination scripts/coord.py release index >/dev/null 2>&1 || true
  else
    echo "NOTE: not started through the launcher; index lease not released (it will expire)." >&2
  fi
}

if [ -z "$PATHS_FILE" ]; then
  # Commit the index as-is: no -a, no add, no --amend.
  printf '%s\n' "$MESSAGE" | gw_git_commit -F -
  release_index_lease
  echo "=== COMMIT RESULT ==="
  git log --oneline -1
  exit 0
fi

if [ ! -f "$PATHS_FILE" ]; then
  echo "ERROR: snapshot not found: ${PATHS_FILE}" >&2
  exit 1
fi
gw_validate_records "$PATHS_FILE" || exit 1

PATH_COUNT=$(tr -cd '\0' < "$PATHS_FILE" | wc -c | tr -d ' ')
echo "Committing ${PATH_COUNT} path(s) with the content recorded in the snapshot."

# --- LFS gate -----------------------------------------------------------------
LFS_EXIT=0
LFS_OUTPUT="$(bash "$SCRIPT_DIR/check-lfs.sh" . "$PATHS_FILE")" || LFS_EXIT=$?
if [ "$LFS_EXIT" -eq "$GW_EXIT_LFS_MISMATCH" ]; then
  printf '%s\n' "$LFS_OUTPUT"
  exit "$GW_EXIT_LFS_MISMATCH"
elif [ "$LFS_EXIT" -ne 0 ]; then
  echo "ERROR: LFS check failed (exit ${LFS_EXIT}); nothing was committed" >&2
  exit 1
fi
printf '%s\n' "$LFS_OUTPUT" | grep '^LFS_WARNING:' || true

# --- private copy of the index ------------------------------------------------
GIT_DIR_ABS="$(gw_absolute_git_dir)"
mkdir -p "$GIT_DIR_ABS/git-workflow"
WORK_DIR="$(mktemp -d "$GIT_DIR_ABS/git-workflow/commit.XXXXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT
TMP_INDEX="$WORK_DIR/index"
REAL_INDEX="$(git rev-parse --git-path index)"

HEAD_BEFORE="$(git rev-parse -q --verify HEAD || true)"
if [ -f "$REAL_INDEX" ]; then
  cp "$REAL_INDEX" "$TMP_INDEX"
fi

# --- the snapshot must still be what the index holds ----------------------------
( export GIT_INDEX_FILE="$TMP_INDEX"; gw_current_records "$PATHS_FILE" "$WORK_DIR/current" )
CONFLICTS="$(gw_diff_records "$PATHS_FILE" "$WORK_DIR/current")"
if [ -n "$CONFLICTS" ]; then
  echo "CONFLICT: these paths were re-staged or unstaged after the snapshot was taken:" >&2
  while IFS= read -r CONFLICT_PATH; do echo "  ${CONFLICT_PATH}"; done <<< "$CONFLICTS" >&2
  echo "Nothing was committed and the index was not touched. If the newer staged content" >&2
  echo "is intended, run collect-staged.sh again and write the message for that content." >&2
  exit "$GW_EXIT_CONFLICT"
fi

# --- reduce the copy to HEAD + the snapshot --------------------------------------
declare -A IN_SNAPSHOT=()
while IFS= read -r -d '' RECORD; do
  IN_SNAPSHOT["${RECORD#*$'\t'}"]=1
done < "$PATHS_FILE"

: > "$WORK_DIR/revert"
# Every staged change that is not in the snapshot goes back to its HEAD entry
# (src side of the raw diff); a path that HEAD does not have is removed (mode 0).
while IFS= read -r -d '' HEADER && IFS= read -r -d '' DIFF_PATH; do
  if [ -n "${IN_SNAPSHOT[$DIFF_PATH]+set}" ]; then
    continue
  fi
  read -r SRC_MODE _ SRC_OID _ _ <<< "${HEADER#:}"
  printf '%s %s\t%s\0' "$SRC_MODE" "$SRC_OID" "$DIFF_PATH" >> "$WORK_DIR/revert"
done < <(GIT_INDEX_FILE="$TMP_INDEX" git diff --cached --raw -z --no-renames --no-abbrev)

if [ -s "$WORK_DIR/revert" ]; then
  GIT_INDEX_FILE="$TMP_INDEX" git update-index -z --index-info < "$WORK_DIR/revert"
fi

# The reverts above were computed against HEAD as it is now. If another commit
# landed after HEAD_BEFORE was read, they are relative to the wrong tree.
if [ "$(git rev-parse -q --verify HEAD || true)" != "$HEAD_BEFORE" ]; then
  echo "ERROR: HEAD moved while the commit was being prepared (another commit landed)." >&2
  echo "Nothing was committed; the snapshot is still valid, so simply run this again." >&2
  exit 1
fi

# --- commit, with hooks, against the private copy ------------------------------
COMMIT_EXIT=0
printf '%s\n' "$MESSAGE" | GIT_INDEX_FILE="$TMP_INDEX" gw_git_commit -F - || COMMIT_EXIT=$?
if [ "$COMMIT_EXIT" -ne 0 ]; then
  echo "ERROR: git commit failed (exit ${COMMIT_EXIT}): a hook rejected it, or the snapshot's" >&2
  echo "content is already in HEAD. HEAD and the index are unchanged." >&2
  exit 1
fi

HEAD_PARENT="$(git rev-parse -q --verify 'HEAD^' || true)"
if [ "$HEAD_PARENT" != "$HEAD_BEFORE" ]; then
  echo "WARNING: the new commit's parent is not the HEAD this commit was prepared on." >&2
  echo "Another commit landed in between; inspect 'git show --stat HEAD' before pushing." >&2
  exit 5
fi

# --- follow a hook that rewrote one of the snapshot's files ----------------------
( export GIT_INDEX_FILE="$TMP_INDEX"; gw_current_records "$PATHS_FILE" "$WORK_DIR/committed" )
REWRITTEN="$(gw_diff_records "$PATHS_FILE" "$WORK_DIR/committed")"
if [ -n "$REWRITTEN" ]; then
  gw_current_records "$PATHS_FILE" "$WORK_DIR/real-now"
  declare -A SNAPSHOT_RECORD=() COMMITTED_RECORD=() REAL_RECORD=()
  while IFS= read -r -d '' RECORD; do SNAPSHOT_RECORD["${RECORD#*$'\t'}"]="$RECORD"; done < "$PATHS_FILE"
  while IFS= read -r -d '' RECORD; do COMMITTED_RECORD["${RECORD#*$'\t'}"]="$RECORD"; done < "$WORK_DIR/committed"
  while IFS= read -r -d '' RECORD; do REAL_RECORD["${RECORD#*$'\t'}"]="$RECORD"; done < "$WORK_DIR/real-now"

  : > "$WORK_DIR/follow"
  while IFS= read -r REWRITTEN_PATH; do
    [ -n "$REWRITTEN_PATH" ] || continue
    # Only where the real index still holds what was snapshotted: anything else
    # there is somebody's newer staging and is left alone.
    if [ "${REAL_RECORD[$REWRITTEN_PATH]}" = "${SNAPSHOT_RECORD[$REWRITTEN_PATH]}" ]; then
      printf '%s\0' "${COMMITTED_RECORD[$REWRITTEN_PATH]}" >> "$WORK_DIR/follow"
    fi
  done <<< "$REWRITTEN"
  if [ -s "$WORK_DIR/follow" ]; then
    git update-index -z --index-info < "$WORK_DIR/follow"
    echo "NOTE: a hook rewrote $(tr -cd '\0' < "$WORK_DIR/follow" | wc -c | tr -d ' ') path(s); the index now holds the committed content for them."
  fi
fi

release_index_lease

echo "=== COMMIT RESULT ==="
git log --oneline -1
