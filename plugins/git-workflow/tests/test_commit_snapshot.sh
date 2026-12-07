#!/usr/bin/env bash
# Behavioural tests for the snapshot contract of the commit flow:
#
#   Only the content that was staged when collect-staged.sh ran is committed.
#   Unstaged edits and anything another session stages later stay out of the
#   commit, and the rest of the index is left as it was.
#
# Every case runs in its own throwaway repository under $TMPDIR (or the system
# temp directory) and removes it afterwards.
set -uo pipefail

VC="$(cd "$(dirname "$0")/../scripts" && pwd)"
FAILURES=0
REPOS=()

check() {
  local label="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS  $label: $actual"
  else
    echo "FAIL  $label: $actual (expected $expected)"
    FAILURES=$((FAILURES + 1))
  fi
}

# new_repo [--no-commit] -- cd into a fresh repository with one base commit.
new_repo() {
  REPO="$(mktemp -d)"
  REPOS+=("$REPO")
  cd "$REPO"
  git init -q
  git config user.email t@example.com
  git config user.name Tester
  git config core.autocrlf false
  if [ "${1:-}" != "--no-commit" ]; then
    echo base > base.txt
    git add base.txt
    git commit -qm base
  fi
}

# snapshot -- run collect-staged.sh and print the snapshot path.
snapshot() {
  bash "$VC/collect-staged.sh" "$REPO" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-
}

commit_with() {
  local paths_file="$1" message="$2"
  printf '%s\n' "$message" | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$paths_file" >/dev/null 2>&1
}

cleanup() {
  cd /
  for DIR in "${REPOS[@]}"; do rm -rf "$DIR"; done
}
trap cleanup EXIT

echo "--- staged content, not working-tree content ---"
new_repo
echo A > f.txt && git add f.txt && git commit -qm A
echo B > f.txt && git add f.txt
echo C > f.txt
SNAP="$(snapshot)"
commit_with "$SNAP" "feat: B"
check "exit code" "$?" "0"
check "committed content is the staged B" "$(git show HEAD:f.txt)" "B"
check "working tree keeps C" "$(cat f.txt)" "C"
check "C remains an unstaged change" "$(git diff --name-only)" "f.txt"
check "nothing remains staged" "$(git diff --cached --name-only)" ""

echo "--- hunk-level partial staging is preserved ---"
new_repo
printf 'one\ntwo\nthree\n' > p.txt && git add p.txt && git commit -qm p
printf 'ONE\ntwo\nTHREE\n' > p.txt
# Stage only the first hunk's change.
printf 'ONE\ntwo\nthree\n' | git update-index --add --cacheinfo "100644,$(git hash-object -w --stdin),p.txt"
SNAP="$(snapshot)"
commit_with "$SNAP" "fix: first line only"
check "commit carries only the staged hunk" "$(git show HEAD:p.txt | tr '\n' ' ')" "ONE two three "
check "the other hunk stays unstaged" "$(git diff | grep -c '^+THREE')" "1"

echo "--- another session stages a different file afterwards ---"
new_repo
echo mine > mine.txt && git add mine.txt
SNAP="$(snapshot)"
echo theirs > theirs.txt && git add theirs.txt
commit_with "$SNAP" "feat: mine"
check "exit code" "$?" "0"
check "commit holds only mine.txt" "$(git show --name-only --format= HEAD)" "mine.txt"
check "theirs.txt is still staged" "$(git diff --cached --name-only)" "theirs.txt"

echo "--- the same file is re-staged after the snapshot ---"
new_repo
echo first > same.txt && git add same.txt
SNAP="$(snapshot)"
echo second > same.txt && git add same.txt
INDEX_BEFORE="$(git ls-files -s same.txt)"
HEAD_BEFORE="$(git rev-parse HEAD)"
commit_with "$SNAP" "feat: first"
check "refused with the conflict exit code" "$?" "3"
check "HEAD did not move" "$(git rev-parse HEAD)" "$HEAD_BEFORE"
check "the re-staged content is untouched" "$(git ls-files -s same.txt)" "$INDEX_BEFORE"

echo "--- a snapshot path is unstaged after the snapshot ---"
new_repo
echo gone > gone.txt && git add gone.txt
SNAP="$(snapshot)"
git reset -q -- gone.txt
commit_with "$SNAP" "feat: gone"
check "refused with the conflict exit code" "$?" "3"

echo "--- two concurrent snapshots do not overwrite each other ---"
new_repo
echo one > one.txt && git add one.txt
SNAP_ONE="$(snapshot)"
echo two > two.txt && git add two.txt
SNAP_TWO="$(snapshot)"
check "each run has its own snapshot file" "$([ "$SNAP_ONE" != "$SNAP_TWO" ] && echo distinct || echo shared)" "distinct"
check "the first snapshot still holds one path" "$(tr -cd '\0' < "$SNAP_ONE" | wc -c | tr -d ' ')" "1"
commit_with "$SNAP_ONE" "feat: one"
check "first run committed only one.txt" "$(git show --name-only --format= HEAD)" "one.txt"
check "two.txt is still staged" "$(git diff --cached --name-only)" "two.txt"

echo "--- split commits keep snapshot content ---"
new_repo
echo a1 > a.txt; echo b1 > b.txt
git add a.txt b.txt
SNAP="$(snapshot)"
PART1="$(bash "$VC/write-paths-file.sh" --from "$SNAP" "$REPO" part1 a.txt)"
PART2="$(bash "$VC/write-paths-file.sh" --from "$SNAP" "$REPO" part2 b.txt)"
echo b2 > b.txt  # edited in the working tree between the two commits
commit_with "$PART1" "feat: a"
check "part 1 holds a.txt" "$(git show --name-only --format= HEAD)" "a.txt"
check "b.txt is still staged after part 1" "$(git diff --cached --name-only)" "b.txt"
commit_with "$PART2" "feat: b"
check "part 2 holds b.txt" "$(git show --name-only --format= HEAD)" "b.txt"
check "part 2 committed the staged b1" "$(git show HEAD:b.txt)" "b1"
bash "$VC/write-paths-file.sh" --from "$SNAP" "$REPO" bogus nosuch.txt >/dev/null 2>&1
check "a path outside the snapshot is refused" "$?" "1"

echo "--- rename, deletion, spaces and Japanese in paths ---"
new_repo
echo r > old-name.txt; echo d > doomed.txt
git add old-name.txt doomed.txt && git commit -qm setup
git mv old-name.txt new-name.txt
git rm -q doomed.txt
mkdir -p "日本語 フォルダ"
echo j > "日本語 フォルダ/ファイル 1.txt"
git add "日本語 フォルダ/ファイル 1.txt"
SNAP="$(snapshot)"
commit_with "$SNAP" "refactor: move things"
check "exit code" "$?" "0"
check "rename is committed as a rename" "$(git show --format= --name-status -M HEAD | grep -c '^R')" "1"
check "deletion is committed" "$(git cat-file -e HEAD:doomed.txt 2>/dev/null && echo present || echo absent)" "absent"
check "Japanese path with spaces is committed" "$(git show 'HEAD:日本語 フォルダ/ファイル 1.txt')" "j"
check "nothing remains staged" "$(git diff --cached --name-only)" ""

echo "--- first commit of a repository ---"
new_repo --no-commit
echo first > first.txt && git add first.txt
SNAP="$(snapshot)"
echo later > later.txt && git add later.txt
commit_with "$SNAP" "feat: initial"
check "exit code" "$?" "0"
check "root commit holds only first.txt" "$(git show --name-only --format= HEAD)" "first.txt"
check "later.txt is still staged" "$(git diff --cached --name-only)" "later.txt"

echo "--- nothing new to commit ---"
new_repo
echo x > x.txt && git add x.txt
SNAP="$(snapshot)"
git commit -qm "someone else committed it"
HEAD_BEFORE="$(git rev-parse HEAD)"
commit_with "$SNAP" "feat: x"
check "refused as an error" "$?" "1"
check "no empty commit was made" "$(git rev-parse HEAD)" "$HEAD_BEFORE"

echo "--- hooks run and see only the snapshot ---"
new_repo
cat > .git/hooks/pre-commit <<'HOOK'
#!/bin/sh
git diff --cached --name-only > "$(git rev-parse --git-dir)/hook-saw"
HOOK
chmod +x .git/hooks/pre-commit
cat > .git/hooks/commit-msg <<'HOOK'
#!/bin/sh
echo "Hook-Trailer: yes" >> "$1"
HOOK
chmod +x .git/hooks/commit-msg
echo mine > mine.txt && git add mine.txt
SNAP="$(snapshot)"
echo theirs > theirs.txt && git add theirs.txt
commit_with "$SNAP" "feat: hooked"
check "exit code" "$?" "0"
check "pre-commit saw only the snapshot" "$(cat .git/hook-saw)" "mine.txt"
check "commit-msg ran" "$(git log -1 --format=%B | grep -c 'Hook-Trailer: yes')" "1"

echo "--- a failing hook leaves everything as it was ---"
new_repo
printf '#!/bin/sh\nexit 1\n' > .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit
echo mine > mine.txt && git add mine.txt
SNAP="$(snapshot)"
HEAD_BEFORE="$(git rev-parse HEAD)"
INDEX_BEFORE="$(git ls-files -s)"
commit_with "$SNAP" "feat: rejected"
check "reported as a failure" "$?" "1"
check "HEAD did not move" "$(git rev-parse HEAD)" "$HEAD_BEFORE"
check "index is unchanged" "$(git ls-files -s)" "$INDEX_BEFORE"
check "mine.txt is still staged" "$(git diff --cached --name-only)" "mine.txt"
check "no temporary index is left behind" "$(find .git/git-workflow -name 'commit.*' | wc -l | tr -d ' ')" "0"
check "no index.lock is left behind" "$([ -e .git/index.lock ] && echo yes || echo no)" "no"

echo "--- a hook that rewrites a staged file ---"
new_repo
cat > .git/hooks/pre-commit <<'HOOK'
#!/bin/sh
# A formatter: upper-cases fmt.txt and re-stages it.
tr a-z A-Z < fmt.txt > fmt.tmp && mv fmt.tmp fmt.txt && git add fmt.txt
HOOK
chmod +x .git/hooks/pre-commit
echo lower > fmt.txt && git add fmt.txt
SNAP="$(snapshot)"
commit_with "$SNAP" "style: formatted"
check "exit code" "$?" "0"
check "commit carries the hook's rewrite" "$(git show HEAD:fmt.txt)" "LOWER"
check "the index follows the committed content" "$(git diff --cached --name-only)" ""

# --- running from a subdirectory of the repository -------------------------------
# The snapshot's paths are relative to the repository root. The scripts must behave
# the same when the caller stands (or points <repo-path>) below that root.

# new_repo_with_subdir -- a fresh repository with proj/src/a.txt, proj/src/b.txt
# and root.txt staged; leaves the caller in the repository root.
new_repo_with_subdir() {
  new_repo
  mkdir -p proj/src
  echo a1 > proj/src/a.txt
  echo b1 > proj/src/b.txt
  echo r1 > root.txt
  git add proj root.txt
}

# snapshot_paths <snapshot> -- the snapshot's paths on one line, '|'-terminated.
snapshot_paths() {
  tr '\0' '\n' < "$1" | cut -f2 | tr '\n' '|'
}

# conflict_paths <commit-staged output> -- the paths listed under CONFLICT.
conflict_paths() {
  printf '%s\n' "$1" | grep '^  ' | sed 's/^  //' | tr '\n' '|'
}

echo "--- from a subdirectory: collect, split by both spellings, commit ---"
new_repo_with_subdir
cd "$REPO/proj"
SNAP="$(bash "$VC/collect-staged.sh" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
check "snapshot paths are relative to the repository root" "$(snapshot_paths "$SNAP")" \
  "proj/src/a.txt|proj/src/b.txt|root.txt|"
PART1="$(bash "$VC/write-paths-file.sh" --from "$SNAP" . part1 src/a.txt)"
check "a path relative to the subdirectory is accepted" "$?" "0"
check "it is recorded by its root-relative path" "$(snapshot_paths "$PART1")" "proj/src/a.txt|"
PART2="$(bash "$VC/write-paths-file.sh" --from "$SNAP" . part2 proj/src/b.txt root.txt)"
check "a path relative to the repository root is accepted" "$?" "0"
check "both root-relative paths are recorded" "$(snapshot_paths "$PART2")" "proj/src/b.txt|root.txt|"
bash "$VC/write-paths-file.sh" --from "$SNAP" . bogus src/nosuch.txt >/dev/null 2>&1
check "a path in neither spelling is refused" "$?" "1"
OUT="$(printf 'feat: a\n' | bash "$VC/commit-staged.sh" --paths-from "$PART1" 2>&1)"
check "part 1 exit code" "$?" "0"
check "no conflict is reported for an untouched index" "$(printf '%s\n' "$OUT" | grep -c 'CONFLICT')" "0"
check "part 1 holds a.txt" "$(git show --name-only --format= HEAD)" "proj/src/a.txt"
check "the rest is still staged after part 1" "$(git diff --cached --name-only | tr '\n' '|')" \
  "proj/src/b.txt|root.txt|"
printf 'feat: b and root\n' | bash "$VC/commit-staged.sh" . --paths-from "$PART2" >/dev/null 2>&1
check "part 2 exit code" "$?" "0"
check "part 2 holds b.txt and root.txt" "$(git show --name-only --format= HEAD | tr '\n' '|')" \
  "proj/src/b.txt|root.txt|"
check "nothing remains staged" "$(git diff --cached --name-only)" ""

echo "--- from a subdirectory: only a real re-stage is a conflict ---"
new_repo_with_subdir
cd "$REPO/proj"
SNAP="$(bash "$VC/collect-staged.sh" . | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
echo a2 > src/a.txt && git add src/a.txt
HEAD_BEFORE="$(git rev-parse HEAD)"
INDEX_BEFORE="$(git ls-files -s)"
OUT="$(printf 'feat: all three\n' | bash "$VC/commit-staged.sh" . --paths-from "$SNAP" 2>&1)"
check "refused with the conflict exit code" "$?" "3"
check "only the re-staged path is listed" "$(conflict_paths "$OUT")" "proj/src/a.txt|"
check "HEAD did not move" "$(git rev-parse HEAD)" "$HEAD_BEFORE"
check "the index is untouched" "$(git ls-files -s)" "$INDEX_BEFORE"

echo "--- from a subdirectory: a path unstaged after the snapshot is a conflict ---"
new_repo_with_subdir
cd "$REPO/proj/src"
SNAP="$(bash "$VC/collect-staged.sh" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
git reset -q -- b.txt
OUT="$(printf 'feat: all three\n' | bash "$VC/commit-staged.sh" --paths-from "$SNAP" 2>&1)"
check "refused with the conflict exit code" "$?" "3"
check "only the unstaged path is listed" "$(conflict_paths "$OUT")" "proj/src/b.txt|"

echo "--- a subdirectory given as the repository path, caller elsewhere ---"
new_repo_with_subdir
cd /
SNAP="$(bash "$VC/collect-staged.sh" "$REPO/proj" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
PART1="$(bash "$VC/write-paths-file.sh" --from "$SNAP" "$REPO/proj" part1 src/a.txt src/b.txt)"
check "paths relative to the given subdirectory are accepted" "$(snapshot_paths "$PART1")" \
  "proj/src/a.txt|proj/src/b.txt|"
printf 'feat: a and b\n' | bash "$VC/commit-staged.sh" "$REPO/proj" --paths-from "$PART1" >/dev/null 2>&1
check "exit code" "$?" "0"
cd "$REPO"
check "commit holds a.txt and b.txt" "$(git show --name-only --format= HEAD | tr '\n' '|')" \
  "proj/src/a.txt|proj/src/b.txt|"
check "root.txt is still staged" "$(git diff --cached --name-only)" "root.txt"

echo "--- a relative snapshot path is relative to where the caller stands ---"
new_repo_with_subdir
cd "$REPO/proj"
SNAP="$(bash "$VC/collect-staged.sh" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
# The snapshot lives under <root>/.git/, which is ../.git/ from proj/.
REL_SNAP="../.git/${SNAP#*/.git/}"
check "the relative spelling names the snapshot" "$([ -f "$REL_SNAP" ] && echo yes || echo no)" "yes"
PART1="$(bash "$VC/write-paths-file.sh" --from "$REL_SNAP" . part1 src/a.txt)"
check "write-paths-file.sh resolves a relative --from" "$(snapshot_paths "$PART1")" "proj/src/a.txt|"
printf 'feat: all three\n' | bash "$VC/commit-staged.sh" . --paths-from "$REL_SNAP" >/dev/null 2>&1
check "commit-staged.sh resolves a relative --paths-from" "$?" "0"
check "commit holds all three paths" "$(git show --name-only --format= HEAD | tr '\n' '|')" \
  "proj/src/a.txt|proj/src/b.txt|root.txt|"

echo "--- an ambiguous path is refused rather than guessed ---"
new_repo
mkdir -p proj
echo outer > same.txt
echo inner > proj/same.txt
git add same.txt proj/same.txt
cd "$REPO/proj"
SNAP="$(bash "$VC/collect-staged.sh" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
bash "$VC/write-paths-file.sh" --from "$SNAP" . part1 same.txt >/dev/null 2>&1
check "a name that fits both spellings is refused" "$?" "1"
PART1="$(bash "$VC/write-paths-file.sh" --from "$SNAP" "$REPO" part1 same.txt)"
check "from the repository root it names the root file" "$(snapshot_paths "$PART1")" "same.txt|"
PART2="$(bash "$VC/write-paths-file.sh" --from "$SNAP" . part2 proj/same.txt)"
check "the root-relative spelling of the inner file is unambiguous" "$(snapshot_paths "$PART2")" \
  "proj/same.txt|"

echo "--- comparing against the index never runs below the root ---"
# Below the root, the snapshot's paths match nothing as pathspecs: every path would
# come back as a deletion record and be mistaken for a re-stage of the whole set.
new_repo_with_subdir
SNAP="$(snapshot)"
cd "$REPO/proj"
CURRENT="$REPO/.git/current-records"
( . "$VC/staged-snapshot-lib.sh"; gw_current_records "$SNAP" "$CURRENT" ) >/dev/null 2>&1
check "the comparison helper refuses to run in a subdirectory" "$?" "1"
check "it wrote no deletion records" "$(tr '\0' '\n' < "$CURRENT" 2>/dev/null | grep -c '^000000 ')" "0"
( . "$VC/staged-snapshot-lib.sh"; gw_enter_repo_root && gw_current_records "$SNAP" "$CURRENT" ) >/dev/null 2>&1
check "after entering the root it runs" "$?" "0"
check "and reports exactly what the snapshot holds" "$(cmp -s "$SNAP" "$CURRENT" && echo same || echo different)" "same"

echo "--- the index lease is released with the Python command the launcher passes ---"
# A stand-in for the Python command records how it was started, so the case needs
# neither Python nor the session-coordination pack.
FAKE_DIR="$(mktemp -d)"
REPOS+=("$FAKE_DIR")
printf '#!/bin/sh\nprintf "%%s\\n" "$*" > "%s/started.txt"\n' "$FAKE_DIR" > "$FAKE_DIR/fake-python"
chmod +x "$FAKE_DIR/fake-python"
new_repo
echo L > lease.txt && git add lease.txt
SNAP="$(snapshot)"
printf 'feat: lease\n' | ADF_LAUNCHER="$FAKE_DIR/adf_launch.py" ADF_PYTHON="$FAKE_DIR/fake-python" \
  bash "$VC/commit-staged.sh" "$REPO" --paths-from "$SNAP" >/dev/null 2>&1
check "exit code" "$?" "0"
EXPECTED_START="$FAKE_DIR/adf_launch.py session-coordination scripts/coord.py release index"
check "the launcher was started with ADF_PYTHON" "$(cat "$FAKE_DIR/started.txt" 2>/dev/null)" "$EXPECTED_START"

echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
