#!/usr/bin/env bash
# Behavioural tests for the lore-workflow scripts, run against a fake lore
# (tests/fake_lore.py). Every case uses throwaway directories that are removed afterwards.
set -uo pipefail

TESTS_DIR="$(cd "$(dirname "$0")" && pwd)"
SCRIPTS="$(cd "$TESTS_DIR/../scripts" && pwd)"
FAILURES=0
DIRS=()

export LORE_EXE="$TESTS_DIR/fake_lore.py"
export LORE_WORKFLOW_NO_SCAN=1
export LORE_WORKFLOW_EDITOR_RUNNING=0

check() {
  local label="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS  $label: $actual"
  else
    echo "FAIL  $label: $actual (expected $expected)"
    FAILURES=$((FAILURES + 1))
  fi
}

value() {
  printf '%s\n' "$2" | grep "^$1: " | head -n 1 | cut -d' ' -f2-
}

cleanup() {
  cd /
  for D in "${DIRS[@]}"; do rm -rf "$D"; done
}
trap cleanup EXIT

# The command that starts Python: the one tests/run_all.py runs on, else python.
PY="${ADF_TEST_PYTHON:-python}"

# fake_lore.py stands in for the lore executable, which the scripts start directly, so its first line
# names "python". Where no "python" command exists, one that runs $PY is put first on PATH for it.
if [ "$PY" != "python" ] && ! command -v python >/dev/null 2>&1; then
  PYTHON_SHIM_DIR="$(mktemp -d)"
  DIRS+=("$PYTHON_SHIM_DIR")
  if command -v cygpath >/dev/null 2>&1; then
    PY_PROGRAM="$(cygpath -u "$PY")"
  else
    PY_PROGRAM="$(command -v "$PY")"
  fi
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$PY_PROGRAM" > "$PYTHON_SHIM_DIR/python"
  chmod +x "$PYTHON_SHIM_DIR/python"
  export PATH="$PYTHON_SHIM_DIR:$PATH"
fi

# new_repo -- a fake Lore working copy in $REPO with its state in $FAKE_LORE_STATE.
new_repo() {
  REPO="$(mktemp -d)"
  FAKE_LORE_STATE="$(mktemp -d)"
  LORE_WORKFLOW_HOME="$(mktemp -d)"
  DIRS+=("$REPO" "$FAKE_LORE_STATE" "$LORE_WORKFLOW_HOME")
  export FAKE_LORE_STATE LORE_WORKFLOW_HOME
  mkdir -p "$REPO/.lore" "$REPO/Content" "$FAKE_LORE_STATE/blobs"
  cat > "$FAKE_LORE_STATE/status.txt" <<'EOF'
Repository repo0001
On branch main-abc revision 5 -> sig5
Remote revision 5 -> sig5
Local branch in sync with remote
EOF
}

set_status_changes() {
  # $1 = staged entries (lines), $2 = unstaged entries (lines)
  {
    printf 'Repository repo0001\nOn branch main-abc revision 5 -> sig5\nRemote revision 5 -> sig5\nLocal branch in sync with remote\n'
    [ -n "$1" ] && printf 'Changes staged for commit:\n%s\n' "$1"
    [ -n "$2" ] && printf 'Changes not staged for commit:\n%s\n' "$2"
  } > "$FAKE_LORE_STATE/status.txt"
}

echo "--- lore cannot be found ---"
new_repo
OUT="$(LORE_EXE= bash "$SCRIPTS/lore-status.sh" "$REPO" 2>&1)"
check "error mentions lore" "$(printf '%s' "$OUT" | grep -c 'lore executable not found')" "1"

echo "--- status: counts, nested path, not a repository ---"
new_repo
mkdir -p "$REPO/Content/Deep"
set_status_changes "A Content/new file.verse (A)" "M Content/a.uasset
D Content/b.uasset"
OUT="$(bash "$SCRIPTS/lore-status.sh" "$REPO/Content/Deep")"
check "root found from a subdirectory" "$(value root "$OUT")" "$REPO"
check "staged count" "$(value staged_count "$OUT")" "1"
check "unstaged count" "$(value unstaged_count "$OUT")" "2"
check "remote line" "$(value remote "$OUT")" "Local branch in sync with remote"
NOT_REPO="$(mktemp -d)"; DIRS+=("$NOT_REPO")
bash "$SCRIPTS/lore-status.sh" "$NOT_REPO" >/dev/null 2>&1
check "outside a Lore repository fails" "$?" "1"

echo "--- language is stored per repository id ---"
new_repo
check "unset at first" "$(bash "$SCRIPTS/lore-language.sh" "$REPO")" "commit_language: unset"
bash "$SCRIPTS/lore-language.sh" --set en "$REPO" >/dev/null
check "stored" "$(bash "$SCRIPTS/lore-language.sh" "$REPO")" "commit_language: en"
check "keyed by repository id" "$(cut -f1 "$LORE_WORKFLOW_HOME/commit-language.tsv")" "repo0001"
bash "$SCRIPTS/lore-language.sh" --set ja "$REPO" >/dev/null
check "overwritten, not duplicated" "$(wc -l < "$LORE_WORKFLOW_HOME/commit-language.tsv" | tr -d ' ')" "1"
check "nothing written into .lore" "$(find "$REPO/.lore" -type f | wc -l | tr -d ' ')" "0"

echo "--- collect: nothing staged ---"
new_repo
set_status_changes "" "M Content/a.verse"
OUT="$(bash "$SCRIPTS/collect-staged.sh" "$REPO")"
check "exit code" "$?" "2"
check "unstaged listed" "$(printf '%s\n' "$OUT" | sed -n '/=== UNSTAGED FILES ===/,$p' | grep -c '^M Content/a.verse$')" "1"

echo "--- collect + commit ---"
new_repo
printf 'x' > "$REPO/Content/a.verse"
set_status_changes "M Content/a.verse (M)
A Content/b.uasset (A)" "M Content/untouched.verse"
bash "$SCRIPTS/lore-language.sh" --set en "$REPO" >/dev/null
OUT="$(bash "$SCRIPTS/collect-staged.sh" "$REPO")"
check "exit code" "$?" "0"
SNAP="$(printf '%s\n' "$OUT" | sed -n 's/^STAGED_SNAPSHOT=//p')"
check "language reported" "$(printf '%s\n' "$OUT" | grep -c '^COMMIT_LANGUAGE=en$')" "1"
check "text file diffed" "$(grep -c '^diff Content/a.verse' "$FAKE_LORE_STATE/calls.log")" "1"
check "binary not diffed" "$(grep -c 'diff.*b.uasset' "$FAKE_LORE_STATE/calls.log")" "0"
OUT="$(printf 'feat: add things\n\n- one\n' | bash "$SCRIPTS/commit-staged.sh" "$REPO" --snapshot "$SNAP")"
check "commit exit code" "$?" "0"
check "message passed to lore" "$(head -n 1 "$FAKE_LORE_STATE/commits.log")" "feat: add things"
check "new revision reported" "$(value committed "$OUT")" "r6 sig5"
check "unstaged left alone" "$(grep -c 'untouched.verse' "$FAKE_LORE_STATE/status.txt")" "1"

echo "--- commit refuses when the staged state moved ---"
new_repo
set_status_changes "M Content/a.verse (M)" ""
OUT="$(bash "$SCRIPTS/collect-staged.sh" "$REPO")"
SNAP="$(printf '%s\n' "$OUT" | sed -n 's/^STAGED_SNAPSHOT=//p')"
set_status_changes "M Content/a.verse (M)
A Content/other.verse (A)" ""
OUT="$(printf 'fix: x\n' | bash "$SCRIPTS/commit-staged.sh" "$REPO" --snapshot "$SNAP")"
check "conflict exit code" "$?" "3"
check "nothing committed" "$([ -e "$FAKE_LORE_STATE/commits.log" ] && echo committed || echo none)" "none"
check "added path shown" "$(printf '%s\n' "$OUT" | grep -c "now: A Content/other.verse")" "1"
# An Automatic Backup by the editor empties the staged state and moves the revision.
set_status_changes "" ""
sed -i 's/revision 5 -> sig5/revision 6 -> sig6/' "$FAKE_LORE_STATE/status.txt"
printf 'fix: x\n' | bash "$SCRIPTS/commit-staged.sh" "$REPO" --snapshot "$SNAP" >/dev/null
check "auto backup in between is a conflict" "$?" "3"

echo "--- commit: lore failure and empty message ---"
new_repo
set_status_changes "M Content/a.verse (M)" ""
SNAP="$(bash "$SCRIPTS/collect-staged.sh" "$REPO" | sed -n 's/^STAGED_SNAPSHOT=//p')"
printf '\n\n' | bash "$SCRIPTS/commit-staged.sh" "$REPO" --snapshot "$SNAP" >/dev/null 2>&1
check "empty message refused" "$?" "1"
touch "$FAKE_LORE_STATE/commit-fail"
printf 'fix: x\n' | bash "$SCRIPTS/commit-staged.sh" "$REPO" --snapshot "$SNAP" >/dev/null 2>&1
check "lore failure exit code" "$?" "1"

echo "--- collect: pending merge stops ---"
new_repo
set_status_changes "M Content/a.verse (M)" ""
printf 'Pending merge, incoming revision abc\n' >> "$FAKE_LORE_STATE/status.txt"
bash "$SCRIPTS/collect-staged.sh" "$REPO" >/dev/null 2>&1
check "exit code" "$?" "1"

echo "--- stage --all ---"
new_repo
set_status_changes "" "M Content/a.verse
A Content/b.verse"
printf 'Untracked files:\nA Content/c.verse\n' >> "$FAKE_LORE_STATE/status.txt"
OUT="$(bash "$SCRIPTS/lore-status.sh" "$REPO")"
check "untracked counts as unstaged" "$(value unstaged_count "$OUT")" "3"
sed -i '/^Untracked files:/,$d' "$FAKE_LORE_STATE/status.txt"
OUT="$(bash "$SCRIPTS/lore-stage.sh" "$REPO" --all)"
check "both staged" "$(printf '%s\n' "$OUT" | sed -n '/=== STAGED FILES ===/,$p' | grep -c 'Content/')" "2"
bash "$SCRIPTS/lore-stage.sh" "$REPO" --all >/dev/null
check "nothing left to stage" "$?" "2"

echo "--- init: create, append (CRLF kept), idempotent, tracked_ignored ---"
new_repo
printf 'Resources/ id 1 parent 0 sibling 0 mode 00 size 0 flags 0 child 2\n.claude/ id 3 parent 0 sibling 1 mode 00 size 5 flags 0 child 4\n.claude/log/x.jsonl id 4 parent 3 sibling 0 mode 00 size 5 flags 1 addr aa\nContent/a.verse id 5 parent 0 sibling 3 mode 00 size 1 flags 1 addr bb\n' \
  > "$FAKE_LORE_STATE/dump-current.txt"
OUT="$(bash "$SCRIPTS/init-lore.sh" --commit-lang ja "$REPO")"
check "created" "$(value loreignore "$OUT")" "created"
check "default template kept" "$(grep -c '^Intermediate$' "$REPO/.loreignore")" "1"
check ".claude excluded" "$(grep -c '^\.claude$' "$REPO/.loreignore")" "1"
check ".agents excluded" "$(grep -c '^\.agents$' "$REPO/.loreignore")" "1"
check "tracked .claude file reported" "$(value tracked_ignored "$OUT")" ".claude/log/x.jsonl"
check "language stored" "$(value commit_language "$OUT")" "ja"
new_repo
printf 'Saved\r\n.git\r\n' > "$REPO/.loreignore"
: > "$FAKE_LORE_STATE/dump-current.txt"
OUT="$(bash "$SCRIPTS/init-lore.sh" "$REPO")"
check "appended" "$(value loreignore "$OUT")" "appended"
check "existing .git line not repeated" "$(grep -c '^\.git' "$REPO/.loreignore")" "1"
check "CRLF kept on every line" "$(grep -vc $'\r$' "$REPO/.loreignore")" "0"
OUT="$(bash "$SCRIPTS/init-lore.sh" "$REPO")"
check "second run unchanged" "$(value loreignore "$OUT")" "unchanged"

echo "--- sync / push ---"
new_repo
OUT="$(bash "$SCRIPTS/lore-sync.sh" --dry-run "$REPO")"
check "dry-run mode" "$(value mode "$OUT")" "dry-run"
LORE_WORKFLOW_EDITOR_RUNNING=1 bash "$SCRIPTS/lore-sync.sh" "$REPO" >/dev/null
check "refused while the editor runs" "$?" "6"
check "lore sync not called" "$(grep -c '^sync$' "$FAKE_LORE_STATE/calls.log")" "0"
OUT="$(LORE_WORKFLOW_EDITOR_RUNNING=1 bash "$SCRIPTS/lore-sync.sh" --allow-editor "$REPO")"
check "allowed explicitly" "$(value mode "$OUT")" "applied"
sed -i 's/^On branch main-abc revision 5 -> sig5/On branch main-abc revision 7 -> sig7/' "$FAKE_LORE_STATE/status.txt"
cat > "$FAKE_LORE_STATE/history.txt" <<'EOF'
Revision  : 7
Signature : sig7
Date      : Thu, 12 Nov 2026 01:00:00 +0000
    feat: seven
Creator   : Tester

Revision  : 6
Signature : sig6
Date      : Thu, 12 Nov 2026 00:00:00 +0000
    feat: six
Creator   : Tester
EOF
OUT="$(bash "$SCRIPTS/lore-push.sh" --dry-run "$REPO")"
check "outgoing revisions listed" "$(printf '%s\n' "$OUT" | sed -n '/=== OUTGOING ===/,/^$/p' | grep -c '^r')" "2"
check "push dry-run" "$(value mode "$OUT")" "dry-run"

echo "--- export to Git: create, exclude, delete, resume ---"
new_repo
cat > "$FAKE_LORE_STATE/history.txt" <<'EOF'
Revision  : 3
Signature : s3
Date      : Thu, 12 Nov 2026 03:00:00 +0000
    [Automatic Backup] 1 change
Creator   : Tester

Revision  : 2
Signature : s2
Date      : Thu, 12 Nov 2026 02:00:00 +0000
    feat: second
    - detail line
Creator   : Tester

Revision  : 1
Signature : s1
Date      : Sun, 8 Nov 2026 05:01:56 +0000
    Initial revision
Creator   : Tester
EOF
sed -i 's/revision 5 -> sig5/revision 3 -> s3/' "$FAKE_LORE_STATE/status.txt"
printf 'one' > "$FAKE_LORE_STATE/blobs/a1"
printf 'two' > "$FAKE_LORE_STATE/blobs/a2"
printf 'keep' > "$FAKE_LORE_STATE/blobs/k1"
printf 'log' > "$FAKE_LORE_STATE/blobs/c1"
file_line() { printf '%s id 9 parent 0 sibling 0 mode 00 size %s flags 1 addr %s\n' "$1" "$2" "$3"; }
{ file_line "Content/a.verse" 3 a1; file_line "Content/keep me.txt" 4 k1; } > "$FAKE_LORE_STATE/dump-s1.txt"
{ file_line "Content/a.verse" 3 a2; file_line "Content/keep me.txt" 4 k1; file_line ".claude/log.jsonl" 3 c1; } \
  > "$FAKE_LORE_STATE/dump-s2.txt"
{ file_line "Content/keep me.txt" 4 k1; file_line ".claude/log.jsonl" 3 c1; } > "$FAKE_LORE_STATE/dump-s3.txt"
cp "$FAKE_LORE_STATE/dump-s3.txt" "$FAKE_LORE_STATE/dump-current.txt"
DEST_PARENT="$(mktemp -d)"; DIRS+=("$DEST_PARENT")
DEST="$DEST_PARENT/out"
OUT="$(bash "$SCRIPTS/export-git.sh" --dest "$DEST" --limit 2 "$REPO" 2>/dev/null)"
check "create mode" "$(value mode "$OUT")" "create"
check "two commits" "$(git -C "$DEST" rev-list --count HEAD)" "2"
check "content at r2" "$(cat "$DEST/Content/a.verse")" "two"
check ".claude left out" "$([ -e "$DEST/.claude" ] && echo present || echo absent)" "absent"
check "excluded path reported" "$(value excluded_path "$OUT")" ".claude/log.jsonl"
check "author date kept" "$(git -C "$DEST" log -1 --format=%at)" "$(date -u -d '2026-11-12T02:00:00Z' +%s)"
check "message body kept" "$(git -C "$DEST" log -1 --format=%B | sed -n 3p)" "- detail line"
check "trailer written" "$(git -C "$DEST" log -1 --format=%B | grep -c '^Lore-Revision: 2 s2$')" "1"
OUT="$(bash "$SCRIPTS/export-git.sh" --dest "$DEST" "$REPO" 2>/dev/null)"
check "resume mode" "$(value mode "$OUT")" "resume"
check "deleted file removed" "$([ -e "$DEST/Content/a.verse" ] && echo present || echo absent)" "absent"
check "empty Content dir kept for remaining file" "$(cat "$DEST/Content/keep me.txt")" "keep"
check "three commits" "$(git -C "$DEST" rev-list --count HEAD)" "3"
OUT="$(bash "$SCRIPTS/export-git.sh" --dest "$DEST" "$REPO" 2>/dev/null)"
check "up to date" "$(value mode "$OUT")" "up-to-date"
bash "$SCRIPTS/export-git.sh" --dest "$REPO/inside" "$REPO" >/dev/null 2>&1
check "destination inside the working copy refused" "$?" "1"
echo "stray" > "$DEST/stray.txt"
bash "$SCRIPTS/export-git.sh" --dest "$DEST" "$REPO" >/dev/null 2>&1
check "uncommitted changes refused" "$?" "1"

echo "--- export: squash automatic backups, author override ---"
DEST2="$DEST_PARENT/squashed"
sed -i 's/    feat: second/    [Automatic Backup] 2 changes/' "$FAKE_LORE_STATE/history.txt"
OUT="$(bash "$SCRIPTS/export-git.sh" --dest "$DEST2" --squash-auto --author "Pub <pub@example.com>" "$REPO" 2>/dev/null)"
check "folded into two commits" "$(git -C "$DEST2" rev-list --count HEAD)" "2"
check "squash summary" "$(git -C "$DEST2" log -1 --format=%s)" "[Automatic Backup] r2-r3 (2 revisions)"
check "author override" "$(git -C "$DEST2" log -1 --format='%an <%ae>')" "Pub <pub@example.com>"

echo "--- verse style check (session-start hook) ---"
new_repo
VERSE_HOOK="$SCRIPTS/hook_session_start.py"
VERSE_CHECK="$SCRIPTS/verse_style_check.py"
REPO_FOR_JSON="$(cygpath -m "$REPO" 2>/dev/null || echo "$REPO")"
HOOK_INPUT="{\"cwd\": \"$REPO_FOR_JSON\", \"hook_event_name\": \"SessionStart\"}"
# The checker is a script of the code-style pack. In the repository it lies beside this pack;
# a copy of this pack alone has no checker to run, and only the cases that need none are run.
REPOSITORY_CHECKER="$TESTS_DIR/../../code-style/scripts/check_style.py"
unset ADF_LAUNCHER CODE_STYLE_CHECKER
OUT="$(printf '%s' "$HOOK_INPUT" | "$PY" "$VERSE_HOOK")"
check "silent without code-style" "$OUT" ""
mkdir -p "$REPO/.agents/code-style"
printf 'resolved-profiles:\n  - id: example/common\n  - id: example/verse\n' > "$REPO/.agents/code-style/cache-manifest.md"
printf 'bad_class := class():\n    X:int = 1\n' > "$REPO/Content/bad.verse"
printf 'good := class:\n    X:int = 1\n' > "$REPO/Content/good.verse"
OUT="$(printf '%s' "$HOOK_INPUT" | "$PY" "$VERSE_HOOK")"
check "hook exit code without a way to the checker" "$?" "0"
check "no launcher and no checker is said out loud" "$(printf '%s' "$OUT" | grep -c 'systemMessage')" "1"
OUT="$(printf '%s' "$HOOK_INPUT" | CODE_STYLE_CHECKER=/missing/check_style.py "$PY" "$VERSE_HOOK")"
check "missing checker is said out loud" "$(printf '%s' "$OUT" | grep -c 'systemMessage')" "1"
if [ -f "$REPOSITORY_CHECKER" ]; then
  export CODE_STYLE_CHECKER="$REPOSITORY_CHECKER"
  OUT="$(printf '%s' "$HOOK_INPUT" | "$PY" "$VERSE_HOOK")"
  check "hook exit code" "$?" "0"
  check "errors reported to the agent" "$(printf '%s' "$OUT" | "$PY" -c "import json,sys;print(json.load(sys.stdin)['hookSpecificOutput']['additionalContext'].count('VERSE-'))")" "2"
  check "the event name of the input is returned" "$(printf '%s' "$OUT" | "$PY" -c "import json,sys;print(json.load(sys.stdin)['hookSpecificOutput']['hookEventName'])")" "SessionStart"
  OUT="$(printf '%s' "$HOOK_INPUT" | "$PY" "$VERSE_HOOK")"
  check "unfixed file reported again" "$(printf '%s' "$OUT" | "$PY" -c "import json,sys;print('bad.verse' in json.load(sys.stdin)['hookSpecificOutput']['additionalContext'])")" "True"
  printf 'fixed := class:\n    X:int = 1\n' > "$REPO/Content/bad.verse"
  OUT="$(printf '%s' "$HOOK_INPUT" | "$PY" "$VERSE_HOOK")"
  check "silent once fixed" "$OUT" ""
  "$PY" "$VERSE_CHECK" "$REPO" >/dev/null
  check "manual run exit code when clean" "$?" "0"
  printf 'resolved-profiles:\n  - id: example/common\n' > "$REPO/.agents/code-style/cache-manifest.md"
  "$PY" "$VERSE_CHECK" "$REPO" >/dev/null 2>&1
  check "a project without a Verse profile is not checked" "$?" "2"
  rm -r "$REPO/.agents"
  mkdir -p "$REPO/.claude/code-style"
  printf 'resolved-profiles:\n  - id: example/common\n  - id: example/verse\n' > "$REPO/.claude/code-style/cache-manifest.md"
  "$PY" "$VERSE_CHECK" "$REPO" >/dev/null 2>&1
  check "a manifest still in the legacy folder is read" "$?" "0"
  unset CODE_STYLE_CHECKER
else
  echo "SKIP  the checks that need the code-style pack (not beside this pack)"
fi
check "nothing written into the working copy" "$(find "$REPO" -name '*.json' | wc -l | tr -d ' ')" "0"

echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
