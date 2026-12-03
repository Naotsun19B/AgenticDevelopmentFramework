#!/usr/bin/env bash
# staged-snapshot-lib.sh -- shared helpers for the snapshot-based commit flow.
# Sourced by collect-staged.sh, write-paths-file.sh, commit-staged.sh and
# check-lfs.sh; not meant to be run on its own.
#
# A snapshot records *what* was staged, not only *where*: one record per staged
# path, holding the mode and blob id that the index had for it at collection time.
#
#   <mode> SP <object id> TAB <path> NUL
#
# A deletion is recorded with mode 000000 and an all-zero id. This is exactly the
# input format of `git update-index -z --index-info`, so a snapshot can be applied
# to an index without any conversion.
#
# Every collection gets its own run directory under
#   <git-dir>/git-workflow/runs/<random>/
# so two sessions (or two runs of one session) never share a snapshot file. The
# directory lives inside .git/, which is never itself version-controlled, so a
# snapshot cannot end up in a commit by accident.

# Exit codes shared by the scripts that source this file.
GW_EXIT_CONFLICT=3      # the index no longer holds what the snapshot recorded
GW_EXIT_LFS_MISMATCH=4  # a path configured for LFS is staged as a regular blob

GW_ZERO_OID_SHA1="0000000000000000000000000000000000000000"

# Run directories older than this are removed when a new run starts. A commit
# flow takes minutes; a day is far beyond any run that could still be in use.
GW_RUN_MAX_AGE_MINUTES=1440

# Snapshots are compared as literal paths: a staged file named `a[1].txt` must not
# be read as a glob that matches `a1.txt`.
export GIT_LITERAL_PATHSPECS=1

# Runs git commit without the literal-pathspec mode above. The commit hooks
# inherit this environment, and a repository's hook that passes pathspec magic or
# globs (':(exclude)*.uasset') would otherwise match nothing and fail, or worse,
# pass while having looked at nothing. git commit here takes no pathspecs, so the
# mode protects nothing in this call.
gw_git_commit() {
  env -u GIT_LITERAL_PATHSPECS git commit "$@"
}

gw_absolute_git_dir() {
  git rev-parse --absolute-git-dir
}

# gw_enter_repo_root
# Moves to the top of the working tree and records in GW_CWD_PREFIX where the
# caller stood relative to it: "" at the top itself, otherwise a path ending in
# "/" (e.g. "Project/Source/").
#
# Every path in a snapshot is relative to the top of the working tree, because
# that is what `git diff --cached --raw` prints wherever it is run. The commands
# those paths are handed to afterwards (`git ls-files`, `git check-attr`) resolve
# them against the current directory instead. Run from a subdirectory they would
# look for "sub/sub/file", find nothing, and report every snapshot path as gone.
# Standing at the top makes the two readings the same.
#
# Call this right after `cd <repo-path>`. A file argument that is relative to
# where the caller stood has to be made absolute before that cd.
GW_CWD_PREFIX=""
gw_enter_repo_root() {
  local toplevel
  if ! toplevel="$(git rev-parse --show-toplevel 2>/dev/null)" || [ -z "$toplevel" ]; then
    echo "ERROR: no working tree here (a bare repository, or inside the .git directory)" >&2
    return 1
  fi
  GW_CWD_PREFIX="$(git rev-parse --show-prefix)"
  cd "$toplevel"
}

# Prints the path of a fresh, empty run directory and prunes stale ones.
gw_new_run_dir() {
  local runs_dir
  runs_dir="$(gw_absolute_git_dir)/git-workflow/runs"
  mkdir -p "$runs_dir"
  find "$runs_dir" -mindepth 1 -maxdepth 1 -type d -mmin +"$GW_RUN_MAX_AGE_MINUTES" \
    -exec rm -rf {} + 2>/dev/null || true
  mktemp -d "$runs_dir/XXXXXXXX"
}

# gw_ensure_zero_oid -- sets GW_ZERO_OID to the all-zero object id matching this
# repository's hash length. Called once before a loop rather than through $(...)
# inside it, so the git call is made once and the value survives the loop.
GW_ZERO_OID=""
gw_ensure_zero_oid() {
  if [ -z "$GW_ZERO_OID" ]; then
    if [ "$(git rev-parse --show-object-format 2>/dev/null || echo sha1)" = "sha256" ]; then
      GW_ZERO_OID="$(printf '%064d' 0)"
    else
      GW_ZERO_OID="$GW_ZERO_OID_SHA1"
    fi
  fi
}

# gw_write_staged_records <out-file>
# Writes one record per path whose index entry differs from HEAD (or from the
# empty tree before the first commit), using the index named by GIT_INDEX_FILE
# when it is set. Renames are recorded as a deletion plus an addition, so both
# halves are always carried together. Fails when the index has unmerged entries.
gw_write_staged_records() {
  local out_file="$1" header path dst_mode dst_oid status
  if [ -n "$(git ls-files --unmerged | head -n 1)" ]; then
    echo "ERROR: the index has unmerged entries; resolve the merge before committing" >&2
    return 1
  fi

  gw_ensure_zero_oid
  : > "$out_file"
  # --raw -z alternates ":<src mode> <dst mode> <src id> <dst id> <status>" and "<path>".
  while IFS= read -r -d '' header && IFS= read -r -d '' path; do
    read -r _ dst_mode _ dst_oid status <<< "${header#:}"
    case "$status" in
      D) dst_mode="000000"; dst_oid="$GW_ZERO_OID" ;;
    esac
    printf '%s %s\t%s\0' "$dst_mode" "$dst_oid" "$path" >> "$out_file"
  done < <(git diff --cached --raw -z --no-renames --no-abbrev)
}

# gw_validate_records <file> -- fails unless every record has the snapshot shape.
gw_validate_records() {
  local file="$1" record count=0
  if [ ! -s "$file" ]; then
    echo "ERROR: snapshot is empty or missing: ${file}" >&2
    return 1
  fi

  while IFS= read -r -d '' record; do
    if ! [[ "$record" =~ ^[0-7]{6}\ ([0-9a-f]{40}|[0-9a-f]{64})$'\t'.+ ]]; then
      echo "ERROR: ${file} is not a snapshot written by collect-staged.sh or write-paths-file.sh" >&2
      echo "       (a plain path list is no longer accepted: it cannot tell staged content from working-tree content)" >&2
      return 1
    fi
    count=$((count + 1))
  done < "$file"

  if [ "$count" -eq 0 ]; then
    echo "ERROR: snapshot holds no records: ${file}" >&2
    return 1
  fi
}

# gw_record_paths <file> -- the paths of a snapshot, NUL-separated, on stdout.
gw_record_paths() {
  local record
  while IFS= read -r -d '' record; do
    printf '%s\0' "${record#*$'\t'}"
  done < "$1"
}

# gw_current_records <records-file> <out-file>
# For every path in <records-file>, writes the record the index (GIT_INDEX_FILE
# when set) holds for it now; an absent path is written as a deletion record.
# Only these paths are read, so the cost does not grow with repository size.
# Must run at the top of the working tree (see gw_enter_repo_root).
gw_current_records() {
  local records_file="$1" out_file="$2" line meta path mode oid stage
  local -A present=()

  # The snapshot's root-relative paths are used as pathspecs below, and a pathspec
  # is resolved against the current directory. In a subdirectory none would match,
  # and every path would be written as a deletion, which the caller could only
  # read as "all of them were re-staged". Refuse instead of producing that.
  if [ -n "$(git rev-parse --show-prefix 2>/dev/null)" ]; then
    echo "ERROR: gw_current_records must run at the top of the working tree (call gw_enter_repo_root first)" >&2
    return 1
  fi

  gw_ensure_zero_oid
  : > "$out_file"

  # ls-files -s prints "<mode> <id> <stage>\t<path>". A deleted path prints nothing.
  while IFS= read -r -d '' line; do
    meta="${line%%$'\t'*}"
    path="${line#*$'\t'}"
    read -r mode oid stage <<< "$meta"
    if [ "$stage" != "0" ]; then
      echo "ERROR: ${path} is unmerged in the index" >&2
      return 1
    fi
    present["$path"]="$mode $oid"
  done < <(gw_record_paths "$records_file" | xargs -0 -r git ls-files -s -z --)

  while IFS= read -r -d '' path; do
    if [ -n "${present[$path]+set}" ]; then
      printf '%s\t%s\0' "${present[$path]}" "$path" >> "$out_file"
    else
      printf '000000 %s\t%s\0' "$GW_ZERO_OID" "$path" >> "$out_file"
    fi
  done < <(gw_record_paths "$records_file")
}

# gw_diff_records <expected-file> <actual-file>
# Prints (one per line) every path whose record differs between the two files.
# Both files must hold the same paths in the same order, as gw_current_records
# produces from <expected-file>.
gw_diff_records() {
  local expected actual
  exec 7< "$2"
  while IFS= read -r -d '' expected; do
    IFS= read -r -d '' actual <&7 || actual=""
    if [ "$expected" != "$actual" ]; then
      printf '%s\n' "${expected#*$'\t'}"
    fi
  done < "$1"
  exec 7<&-
}
