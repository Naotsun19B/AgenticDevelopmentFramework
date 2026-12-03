#!/usr/bin/env bash
# write-paths-file.sh -- write a subset snapshot for one commit of a split.
#
# Used when a task is being split into several commits: collect-staged.sh records
# every staged path (with its staged blob id) in one snapshot, and each split
# commit needs its own subset of those records. The subset is a snapshot in the
# same format, so commit-staged.sh's interface is identical in both cases.
#
# Usage:
#   write-paths-file.sh --from <snapshot> <repo-path> <name> <path> [<path> ...]
#   write-paths-file.sh <repo-path> <name> <path> [<path> ...]
#
#   --from  the STAGED_PATHS_FILE printed by collect-staged.sh. The subset is cut
#           from it, so every split commit carries the content staged when the
#           snapshot was taken. Always pass it from the commit flow.
#           Without it, the records are taken from the index as it is now, in a
#           fresh run directory of their own (kept for direct use by hand).
#   <name>  short identifier for this subset (e.g. 'part1'); it becomes part of the
#           file name so that several subsets of one snapshot can exist at once.
#   <repo-path>  any directory inside the repository.
#   <path>  a path of the snapshot, written either relative to the repository root
#           (as collect-staged.sh reports it) or relative to <repo-path>. If one
#           argument names two different snapshot paths that way, it is refused;
#           pass the repository root as <repo-path> to leave only one reading.
#
# Prints the absolute path of the file it wrote.
#
# Exit codes:
#   0 = written
#   1 = usage error / not a repository / a named path is not in the snapshot
#       (or, without --from, not staged) / a named path is ambiguous
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=staged-snapshot-lib.sh
. "$SCRIPT_DIR/staged-snapshot-lib.sh"

SOURCE_SNAPSHOT=""
if [ "${1:-}" = "--from" ]; then
  SOURCE_SNAPSHOT="${2:-}"
  if [ -z "$SOURCE_SNAPSHOT" ]; then
    echo "ERROR: --from requires a snapshot file" >&2
    exit 1
  fi
  shift 2
  case "$SOURCE_SNAPSHOT" in
    /*|[A-Za-z]:*) ;;
    *) SOURCE_SNAPSHOT="$(pwd)/$SOURCE_SNAPSHOT" ;;
  esac
fi

if [ $# -lt 3 ]; then
  echo "ERROR: usage: write-paths-file.sh [--from <snapshot>] <repo-path> <name> <path> [<path> ...]" >&2
  exit 1
fi

REPO_DIR="$1"
NAME="$2"
shift 2

if ! [[ "$NAME" =~ ^[A-Za-z0-9._-]+$ ]]; then
  echo "ERROR: <name> may contain only letters, digits, '.', '_' and '-': ${NAME}" >&2
  exit 1
fi

cd "$REPO_DIR"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "ERROR: not a git repository: ${REPO_DIR}" >&2
  exit 1
fi

# GW_CWD_PREFIX keeps where <repo-path> was inside the repository; it is what
# turns a path written relative to <repo-path> into the snapshot's spelling.
gw_enter_repo_root || exit 1

if [ -n "$SOURCE_SNAPSHOT" ]; then
  gw_validate_records "$SOURCE_SNAPSHOT" || exit 1
  OUT_FILE="$(dirname "$SOURCE_SNAPSHOT")/subset-${NAME}"
else
  # Hand use: snapshot the index now, in a run directory nobody else writes to.
  RUN_DIR="$(gw_new_run_dir)"
  SOURCE_SNAPSHOT="${RUN_DIR}/staged"
  gw_write_staged_records "$SOURCE_SNAPSHOT"
  OUT_FILE="${RUN_DIR}/subset-${NAME}"
fi

declare -A RECORD_OF=()
while IFS= read -r -d '' RECORD; do
  RECORD_OF["${RECORD#*$'\t'}"]="$RECORD"
done < "$SOURCE_SNAPSHOT"

TMP_OUT="$(mktemp "${OUT_FILE}.XXXXXX")"
trap 'rm -f "$TMP_OUT"' EXIT

declare -A SEEN=()
for path in "$@"; do
  # Two spellings are accepted: relative to the repository root, which is how the
  # snapshot and collect-staged.sh's report spell a path, and relative to
  # <repo-path>, which is how a caller standing in a subdirectory spells it.
  FROM_ROOT=""
  FROM_CWD=""
  if [ -n "${RECORD_OF[$path]+set}" ]; then
    FROM_ROOT="$path"
  fi
  if [ -n "$GW_CWD_PREFIX" ] && [ -n "${RECORD_OF[${GW_CWD_PREFIX}${path}]+set}" ]; then
    FROM_CWD="${GW_CWD_PREFIX}${path}"
  fi

  # Guessing between two staged files would put the wrong one in the commit.
  if [ -n "$FROM_ROOT" ] && [ -n "$FROM_CWD" ]; then
    echo "ERROR: ambiguous path: ${path}" >&2
    echo "       it names both ${FROM_ROOT} (relative to the repository root) and" >&2
    echo "       ${FROM_CWD} (relative to <repo-path>) in the snapshot." >&2
    echo "       Pass the repository root as <repo-path> and spell the path from there." >&2
    exit 1
  fi

  # Refuse paths outside the snapshot. A typo here would otherwise produce a commit
  # that silently omits a file, and the omission is only noticed much later.
  RESOLVED="${FROM_ROOT:-$FROM_CWD}"
  if [ -z "$RESOLVED" ]; then
    echo "ERROR: not staged in the snapshot: ${path}" >&2
    if [ -n "$GW_CWD_PREFIX" ]; then
      echo "       (also not as ${GW_CWD_PREFIX}${path}, relative to <repo-path>)" >&2
    fi
    exit 1
  fi

  if [ -n "${SEEN[$RESOLVED]+set}" ]; then
    continue
  fi
  SEEN["$RESOLVED"]=1
  printf '%s\0' "${RECORD_OF[$RESOLVED]}" >> "$TMP_OUT"
done

mv -f "$TMP_OUT" "$OUT_FILE"
trap - EXIT
echo "$OUT_FILE"
