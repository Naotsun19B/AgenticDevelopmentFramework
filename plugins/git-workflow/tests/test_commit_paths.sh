#!/usr/bin/env bash
# Behavioural test for the path-explicit commit flow, including the exact accident
# it exists to prevent: a second session staging during the message-writing window.
set -uo pipefail

VC="$(cd "$(dirname "$0")/../scripts" && pwd)"
FAILURES=0

check() {
  local label="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS  $label: $actual"
  else
    echo "FAIL  $label: $actual (expected $expected)"
    FAILURES=$((FAILURES + 1))
  fi
}

REPO="$(mktemp -d)"
cd "$REPO"
git init -q
git config user.email t@example.com
git config user.name Tester
echo base > base.txt
git add base.txt
git commit -qm "base"

# --- session A stages its work ---------------------------------------------
echo mine > mine.txt
mkdir -p "dir with space"
echo spaced > "dir with space/spaced file.txt"
git add mine.txt "dir with space/spaced file.txt"

OUT="$(bash "$VC/collect-staged.sh" "$REPO")"
PATHS_FILE="$(printf '%s\n' "$OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
check "collect printed a paths file" "$([ -f "$PATHS_FILE" ] && echo yes || echo no)" "yes"
check "snapshot holds 2 paths" "$(tr -cd '\0' < "$PATHS_FILE" | wc -c | tr -d ' ')" "2"

# --- session B stages something else while A is writing its message ---------
echo theirs > theirs.txt
git add theirs.txt

printf 'feat: only my own files\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$PATHS_FILE" >/dev/null 2>&1
check "commit excluded the other session's file" \
  "$(git show --name-only --format= HEAD | grep -c theirs.txt)" "0"
check "commit included both of mine" \
  "$(git show --name-only --format= HEAD | grep -c -e '^mine.txt$' -e 'spaced file.txt$')" "2"
check "the other session's file is still staged" \
  "$(git diff --cached --name-only | tr -d ' ')" "theirs.txt"

# --- split commits via subset files -----------------------------------------
git reset -q
echo a > a.txt; echo b > b.txt
git add a.txt b.txt
OUT="$(bash "$VC/collect-staged.sh" "$REPO")"
PATHS_FILE="$(printf '%s
' "$OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
SUB="$(bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" "$REPO" part1 a.txt)"
check "subset file written" "$([ -f "$SUB" ] && echo yes || echo no)" "yes"
printf 'feat: part one\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$SUB" >/dev/null 2>&1
check "split commit took only a.txt" "$(git show --name-only --format= HEAD | tr -d '\n')" "a.txt"
check "b.txt remains staged" "$(git diff --cached --name-only | tr -d ' \n')" "b.txt"

bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" "$REPO" bogus nosuch.txt >/dev/null 2>&1
check "unstaged path is refused" "$?" "1"

# --- the old behaviour still works ------------------------------------------
printf 'chore: whatever is staged\n' | bash "$VC/commit-staged.sh" "$REPO" >/dev/null 2>&1
check "no --paths-from still commits the index" "$(git show --name-only --format= HEAD | tr -d '\n')" "b.txt"

# --- a path list longer than one command line -------------------------------
# Handing the paths to git as arguments lets xargs split them into several git
# commit runs once they outgrow its buffer (about 22 KB on Git for Windows): the
# first commit then carries only part of the list and the next one gets no message.
# 300 paths of ~120 characters is well past that.
LONG_DIR="a-directory-name-long-enough-to-push-the-path-list-past-one-command-line/and-one-more-level-of-nesting"
mkdir -p "$LONG_DIR"
for INDEX in $(seq 1 300); do
  echo "$INDEX" > "$LONG_DIR/file-number-$INDEX.txt"
done
git add "$LONG_DIR"
BEFORE="$(git rev-parse HEAD)"
OUT="$(bash "$VC/collect-staged.sh" "$REPO")"
PATHS_FILE="$(printf '%s\n' "$OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
check "snapshot holds 300 long paths" "$(tr -cd '\0' < "$PATHS_FILE" | wc -c | tr -d ' ')" "300"
check "the path list is longer than one command line" \
  "$([ "$(wc -c < "$PATHS_FILE")" -gt 32768 ] && echo yes || echo no)" "yes"
printf 'feat: many paths\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$PATHS_FILE" >/dev/null 2>&1
check "commit-staged.sh succeeded on a long list" "$?" "0"
check "exactly one commit was created" "$(git rev-list --count "$BEFORE"..HEAD)" "1"
check "that commit carries all 300 paths" "$(git show --name-only --format= HEAD | grep -c 'file-number-')" "300"
check "that commit carries the message" "$(git log -1 --format=%s)" "feat: many paths"
check "nothing is left staged" "$(git diff --cached --name-only | wc -l | tr -d ' ')" "0"

# --- the whole flow from a subdirectory of the repository ----------------------
# A session whose working directory is below the repository root runs every script
# there. The snapshot's paths stay relative to the root, and split commits may name
# their paths either that way or relative to the subdirectory.
mkdir -p "sub dir/inner"
echo c > "sub dir/inner/c.txt"
echo d > "sub dir/d.txt"
echo e > "sub dir/e.txt"
echo top > top.txt
git add "sub dir" top.txt
cd "$REPO/sub dir"

OUT="$(bash "$VC/collect-staged.sh" .)"
check "collect succeeds from a subdirectory" "$?" "0"
PATHS_FILE="$(printf '%s\n' "$OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
check "snapshot paths are relative to the repository root" \
  "$(tr '\0' '\n' < "$PATHS_FILE" | cut -f2 | tr '\n' '|')" \
  "sub dir/d.txt|sub dir/e.txt|sub dir/inner/c.txt|top.txt|"

SUB_CWD="$(bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" . cwdrel inner/c.txt d.txt)"
check "paths relative to the subdirectory are accepted" "$?" "0"
check "they are recorded by their root-relative paths" \
  "$(tr '\0' '\n' < "$SUB_CWD" | cut -f2 | tr '\n' '|')" "sub dir/inner/c.txt|sub dir/d.txt|"
SUB_ROOT="$(bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" . rootrel "sub dir/e.txt" top.txt)"
check "paths relative to the repository root are accepted" "$?" "0"
SUB_MIXED="$(bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" . mixed e.txt "sub dir/e.txt" top.txt)"
check "both spellings of one file yield one record" \
  "$(tr '\0' '\n' < "$SUB_MIXED" | cut -f2 | tr '\n' '|')" "sub dir/e.txt|top.txt|"
bash "$VC/write-paths-file.sh" --from "$PATHS_FILE" . bogus inner/nosuch.txt >/dev/null 2>&1
check "a path in neither spelling is refused" "$?" "1"

COMMIT_OUT="$(printf 'feat: c and d\n'| bash "$VC/commit-staged.sh" . --paths-from "$SUB_CWD" 2>&1)"
check "commit succeeds from a subdirectory" "$?" "0"
check "no conflict is reported for an untouched index" "$(printf '%s\n' "$COMMIT_OUT" | grep -c 'CONFLICT')" "0"
check "that commit carries c.txt and d.txt" \
  "$(git show --name-only --format= HEAD | tr '\n' '|')" "sub dir/d.txt|sub dir/inner/c.txt|"

# Now one of the remaining files really is re-staged with other content.
echo e2 > e.txt
git add e.txt
BEFORE="$(git rev-parse HEAD)"
COMMIT_OUT="$(printf 'feat: e and top\n' | bash "$VC/commit-staged.sh" . --paths-from "$SUB_ROOT" 2>&1)"
check "a real re-stage is refused with the conflict exit code" "$?" "3"
check "only the re-staged path is listed" \
  "$(printf '%s\n' "$COMMIT_OUT" | grep '^  ' | sed 's/^  //' | tr '\n' '|')" "sub dir/e.txt|"
check "nothing was committed" "$(git rev-parse HEAD)" "$BEFORE"

cd /
rm -rf "$REPO"
echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
