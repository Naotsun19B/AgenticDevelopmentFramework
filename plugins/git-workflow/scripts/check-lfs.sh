#!/usr/bin/env bash
# check-lfs.sh -- verify that the paths of a commit snapshot are staged the way
# their Git LFS attributes say they should be.
#
# A path whose attributes say `filter=lfs` must be staged as an LFS pointer. When
# git-lfs is not installed (or `git lfs install` was never run) the clean filter
# does not run, and `git add` silently stores the whole binary as a regular blob;
# once pushed, that blob stays in history for good. This check catches it before
# the commit is made.
#
# Only the snapshot's own paths are looked at, and only their sizes are read; blob
# content is read solely for small blobs (an LFS pointer is ~130 bytes). Nothing of
# a blob's content is printed.
#
# Usage:
#   check-lfs.sh <repo-path> <snapshot-file>
#
# <repo-path> may be any directory inside the repository. Paths are printed
# relative to the repository root, as the snapshot holds them.
#
# Output (stdout):
#   LFS_MISMATCH: <path> (...)   one line per path that breaks the rule
#   LFS_WARNING: <path> (...)    suspicious but not blocking
#   lfs: not-used | ok | mismatch
#
# Exit codes:
#   0 = nothing blocking (warnings may have been printed)
#   1 = error (not a repository, unreadable snapshot)
#   4 = at least one LFS_MISMATCH; do not commit
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=staged-snapshot-lib.sh
. "$SCRIPT_DIR/staged-snapshot-lib.sh"

# An LFS pointer is a short text file; anything bigger cannot be one.
LFS_POINTER_MAX_BYTES=1024
LFS_POINTER_PREFIX="version https://git-lfs.github.com/spec/v1"

# Blobs at least this large that are not under LFS get a warning in a repository
# that uses LFS (override with GIT_WORKFLOW_LARGE_BLOB_BYTES).
LARGE_BLOB_BYTES="${GIT_WORKFLOW_LARGE_BLOB_BYTES:-5242880}"

if [ $# -ne 2 ]; then
  echo "ERROR: usage: check-lfs.sh <repo-path> <snapshot-file>" >&2
  exit 1
fi

REPO_DIR="$1"
SNAPSHOT_FILE="$2"
case "$SNAPSHOT_FILE" in
  /*|[A-Za-z]:*) ;;
  *) SNAPSHOT_FILE="$(pwd)/$SNAPSHOT_FILE" ;;
esac

cd "$REPO_DIR"
if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "ERROR: not a git repository: ${REPO_DIR}" >&2
  exit 1
fi

# `git check-attr` reads the paths it is given relative to the current directory,
# while the snapshot's are relative to the repository root. In a subdirectory a
# rule anchored to a directory ('/Content/*.uasset') would not match its own
# files, and a regular blob staged for an LFS path would pass unnoticed.
gw_enter_repo_root || exit 1

gw_validate_records "$SNAPSHOT_FILE" || exit 1

# Regular files only: deletions, symlinks (120000) and submodules (160000) have
# no content that LFS could manage.
declare -A OID_OF=()
BLOB_PATHS=()
while IFS= read -r -d '' RECORD; do
  MODE="${RECORD%% *}"
  REST="${RECORD#* }"
  case "$MODE" in
    100644|100755) ;;
    *) continue ;;
  esac
  OID_OF["${REST#*$'\t'}"]="${REST%%$'\t'*}"
  BLOB_PATHS+=("${REST#*$'\t'}")
done < "$SNAPSHOT_FILE"

if [ "${#BLOB_PATHS[@]}" -eq 0 ]; then
  echo "lfs: not-used"
  exit 0
fi

# Attributes come from the working tree's .gitattributes files: that is what the
# clean filter consulted when the paths were staged.
declare -A IS_LFS=()
LFS_COUNT=0
while IFS= read -r -d '' ATTR_PATH && IFS= read -r -d '' _ && IFS= read -r -d '' ATTR_VALUE; do
  if [ "$ATTR_VALUE" = "lfs" ]; then
    IS_LFS["$ATTR_PATH"]=1
    LFS_COUNT=$((LFS_COUNT + 1))
  fi
done < <(printf '%s\0' "${BLOB_PATHS[@]}" | git check-attr -z --stdin filter)

# Whether this repository uses LFS at all, for the large-blob warning. Without
# this, every repository that never asked for LFS would get warnings about it.
USES_LFS=false
if [ "$LFS_COUNT" -gt 0 ] || { [ -f .gitattributes ] && grep -q 'filter=lfs' .gitattributes; }; then
  USES_LFS=true
fi

# One cat-file process for every size, rather than one per path.
declare -A SIZE_OF=()
while read -r OID SIZE; do
  SIZE_OF["$OID"]="$SIZE"
done < <(for P in "${BLOB_PATHS[@]}"; do printf '%s\n' "${OID_OF[$P]}"; done \
          | git cat-file --batch-check='%(objectname) %(objectsize)')

is_lfs_pointer() {
  local oid="$1"
  [ "${SIZE_OF[$oid]}" -lt "$LFS_POINTER_MAX_BYTES" ] || return 1
  [ "$(git cat-file blob "$oid" | head -c "${#LFS_POINTER_PREFIX}")" = "$LFS_POINTER_PREFIX" ]
}

MISMATCHES=()
for P in "${BLOB_PATHS[@]}"; do
  OID="${OID_OF[$P]}"
  SIZE="${SIZE_OF[$OID]:-0}"
  if [ -n "${IS_LFS[$P]+set}" ]; then
    if ! is_lfs_pointer "$OID"; then
      echo "LFS_MISMATCH: ${P} (.gitattributes says filter=lfs, but it is staged as a regular ${SIZE}-byte blob)"
      MISMATCHES+=("$P")
    fi
  elif [ "$SIZE" -ge 100 ] && [ "$SIZE" -le 250 ] && is_lfs_pointer "$OID"; then
    # Pointer-sized blobs only: reading every small file would make this cost
    # grow with the commit's size for no benefit.
    echo "LFS_WARNING: ${P} (staged content is an LFS pointer, but the path has no filter=lfs attribute)"
  elif [ "$USES_LFS" = true ] && [ "$SIZE" -ge "$LARGE_BLOB_BYTES" ]; then
    echo "LFS_WARNING: ${P} (${SIZE}-byte blob not under LFS; add a .gitattributes rule if it should be)"
  fi
done

if [ "${#MISMATCHES[@]}" -eq 0 ]; then
  if [ "$USES_LFS" = true ]; then echo "lfs: ok"; else echo "lfs: not-used"; fi
  exit 0
fi

echo "lfs: mismatch"
echo ""
echo "Nothing was committed. To fix (not done automatically):"
if ! git lfs version >/dev/null 2>&1; then
  echo "  1. Install Git LFS (https://git-lfs.com) and run: git lfs install"
else
  echo "  1. Make sure the LFS filter is active for this user: git lfs install"
fi
echo "  2. Re-stage the files so the clean filter runs, e.g. (from the repository root):"
for P in "${MISMATCHES[@]}"; do
  printf '       git add --renormalize -- %q\n' "$P"
done
echo "  3. Collect the snapshot again (collect-staged.sh) and commit."
echo "  Files that are already in pushed history need 'git lfs migrate', which rewrites"
echo "  history and needs a force push: that is a separate decision, never automatic."
exit "$GW_EXIT_LFS_MISMATCH"
