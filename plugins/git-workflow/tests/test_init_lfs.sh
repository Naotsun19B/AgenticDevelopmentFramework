#!/usr/bin/env bash
# Behavioural tests for init-repo.sh: .gitignore presets and the opt-in Git LFS
# attributes. Every case runs in a throwaway directory under $TMPDIR (or the
# system temp directory) and removes it afterwards.
set -uo pipefail

VC="$(cd "$(dirname "$0")/../scripts" && pwd)"
REAL_GIT="$(command -v git)"
FAILURES=0
DIRS=()

check() {
  local label="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS  $label: $actual"
  else
    echo "FAIL  $label: $actual (expected $expected)"
    FAILURES=$((FAILURES + 1))
  fi
}

new_dir() {
  DIR="$(mktemp -d)"
  DIRS+=("$DIR")
  cd "$DIR"
}

# value <key> <output> -- the value of a "key: value" line.
value() {
  printf '%s\n' "$2" | grep "^$1: " | head -n 1 | cut -d' ' -f2-
}

lfs_line_count() {
  grep -c 'filter=lfs' .gitattributes 2>/dev/null || echo 0
}

cleanup() {
  cd /
  for D in "${DIRS[@]}"; do rm -rf "$D"; done
}
trap cleanup EXIT

echo "--- without --lfs nothing about LFS changes ---"
new_dir
touch Game.uproject
OUT="$(bash "$VC/init-repo.sh" .)"
check "preset" "$(value preset "$OUT")" "ue"
check "git init" "$(value git_init "$OUT")" "created"
check "lfs" "$(value lfs "$OUT")" "disabled"
check "no .gitattributes" "$([ -e .gitattributes ] && echo present || echo absent)" "absent"

echo "--- UE project with --lfs ---"
new_dir
touch Game.uproject
OUT="$(bash "$VC/init-repo.sh" --lfs .)"
check "gitattributes" "$(value gitattributes "$OUT")" "created"
check "patterns added" "$(value lfs_patterns_added "$OUT")" "2"
check "uasset is LFS" "$(git check-attr filter -- Content/A.uasset | awk '{print $NF}')" "lfs"
check "umap is LFS" "$(git check-attr filter -- Content/M.umap | awk '{print $NF}')" "lfs"
check "png is not LFS" "$(git check-attr filter -- Content/T.png | awk '{print $NF}')" "unspecified"
check "fbx is not LFS without --lfs-art" "$(git check-attr filter -- Art/a.fbx | awk '{print $NF}')" "unspecified"
check "not lockable by default" "$(git check-attr lockable -- Content/A.uasset | awk '{print $NF}')" "unspecified"
check "lfs tool" "$(value lfs_tool "$OUT")" "ok"
check "lfs hooks" "$(value lfs_hooks "$OUT")" "installed"
check ".gitignore kept its UE preset" "$(grep -c '^Saved/\*$' .gitignore)" "1"

echo "--- running it again changes nothing ---"
BEFORE="$(cat .gitattributes)"
OUT="$(bash "$VC/init-repo.sh" --lfs .)"
check "gitattributes" "$(value gitattributes "$OUT")" "unchanged"
check "file content identical" "$([ "$(cat .gitattributes)" = "$BEFORE" ] && echo same || echo changed)" "same"
check "git init skipped" "$(value git_init "$OUT")" "skipped"

echo "--- --lfs-art and --lockable ---"
new_dir
touch Game.uproject
OUT="$(bash "$VC/init-repo.sh" --lfs-art --lockable .)"
check "patterns added (2 UE + 9 art)" "$(value lfs_patterns_added "$OUT")" "11"
check "fbx is LFS" "$(git check-attr filter -- Art/a.fbx | awk '{print $NF}')" "lfs"
check "uasset is lockable" "$(git check-attr lockable -- Content/A.uasset | awk '{print $NF}')" "set"

echo "--- existing .gitattributes is kept and conflicts are reported ---"
new_dir
touch Game.uproject
git init -q
printf '* text=auto\n*.uasset binary\n*.umap filter=lfs merge=lfs diff=lfs -text\n' > .gitattributes
OUT="$(bash "$VC/init-repo.sh" --lfs --lfs-pattern '*.bank' .)"
check "gitattributes" "$(value gitattributes "$OUT")" "appended"
check "only the new pattern was added" "$(value lfs_patterns_added "$OUT")" "1"
check "conflict reported for *.uasset" "$(printf '%s\n' "$OUT" | grep -c '^lfs_conflict: \*\.uasset ')" "1"
check "reordered equivalent *.umap is not a conflict" "$(printf '%s\n' "$OUT" | grep -c 'lfs_conflict: \*\.umap')" "0"
check "existing lines untouched" "$(head -n 3 .gitattributes | tr '\n' '|')" \
  "* text=auto|*.uasset binary|*.umap filter=lfs merge=lfs diff=lfs -text|"
check "*.uasset stays binary (not LFS)" "$(git check-attr filter -- a.uasset | awk '{print $NF}')" "unspecified"
check "*.bank is LFS" "$(git check-attr filter -- a.bank | awk '{print $NF}')" "lfs"
bash "$VC/init-repo.sh" --lfs --lfs-pattern '*.bank' . >/dev/null
check "LFS lines do not multiply on re-run" "$(lfs_line_count)" "2"

echo "--- generic repository: no patterns are guessed ---"
new_dir
OUT="$(bash "$VC/init-repo.sh" --lfs .)"
check "preset" "$(value preset "$OUT")" "generic"
check "gitattributes skipped" "$(value gitattributes "$OUT" | cut -d' ' -f1)" "skipped"
check "no .gitattributes" "$([ -e .gitattributes ] && echo present || echo absent)" "absent"
OUT="$(bash "$VC/init-repo.sh" --lfs-pattern '*.bin' .)"
check "explicit pattern is honoured" "$(git check-attr filter -- x.bin | awk '{print $NF}')" "lfs"

echo "--- UEFN project: uefn preset ---"
new_dir
touch Island.uefnproject
printf 'Saved\r\n.git\r\n' > .loreignore
OUT="$(bash "$VC/init-repo.sh" --lfs .)"
check "preset" "$(value preset "$OUT")" "uefn"
check "lore ignores git (CRLF file)" "$(value lore_ignores_git "$OUT")" "listed (.loreignore)"
check ".lore is ignored" "$(git check-ignore -q .lore/config.toml && echo ignored || echo tracked)" "ignored"
check "Saved is ignored" "$(git check-ignore -q Saved/Logs/a.log && echo ignored || echo tracked)" "ignored"
check "workspace is ignored" "$(git check-ignore -q Island.code-workspace && echo ignored || echo tracked)" "ignored"
check "Developers is ignored" "$(git check-ignore -q Content/Developers/me/A.uasset && echo ignored || echo tracked)" "ignored"
check "Collections is tracked" "$(git check-ignore -q Content/Collections/C.collection && echo ignored || echo tracked)" "tracked"
check "verse is tracked" "$(git check-ignore -q Content/a.verse && echo ignored || echo tracked)" "tracked"
check ".loreignore is tracked" "$(git check-ignore -q .loreignore && echo ignored || echo tracked)" "tracked"
check "source art is tracked" "$(git check-ignore -q Content/T.psd && echo ignored || echo tracked)" "tracked"
check "UE-only rules not applied" "$(grep -c '^Build/$' .gitignore)" "0"
check "uasset is LFS" "$(git check-attr filter -- Content/A.uasset | awk '{print $NF}')" "lfs"
check "verse is not LFS" "$(git check-attr filter -- Content/a.verse | awk '{print $NF}')" "unspecified"

echo "--- UEFN project: .git missing from the Lore ignore file ---"
new_dir
touch Island.uefnproject
printf 'Saved\n.github\n' > .urcignore
OUT="$(bash "$VC/init-repo.sh" .)"
check "missing reported" "$(value lore_ignores_git "$OUT" | cut -d' ' -f1-2)" "missing (.urcignore"
check "ignore file untouched" "$(cat .urcignore | tr '\n' '|')" "Saved|.github|"
new_dir
touch Island.uefnproject
OUT="$(bash "$VC/init-repo.sh" .)"
check "no ignore file reported" "$(value lore_ignores_git "$OUT" | cut -d' ' -f1)" "no-ignore-file"

echo "--- generic / ue presets print no lore line ---"
new_dir
OUT="$(bash "$VC/init-repo.sh" .)"
check "no lore line for generic" "$(printf '%s\n' "$OUT" | grep -c '^lore_ignores_git:')" "0"

echo "--- binaries already committed without LFS are counted, not migrated ---"
new_dir
touch Game.uproject
git init -q
git config user.email t@example.com
git config user.name Tester
head -c 4096 /dev/urandom > Old.uasset
git add Game.uproject Old.uasset
git commit -qm "before LFS"
HEAD_BEFORE="$(git rev-parse HEAD)"
OUT="$(bash "$VC/init-repo.sh" --lfs .)"
check "existing regular binaries" "$(value lfs_existing_regular_files "$OUT")" "1"
check "history untouched" "$(git rev-parse HEAD)" "$HEAD_BEFORE"

echo "--- a linked worktree (.git file) is not re-initialized ---"
new_dir
git init -q main
git -C main -c user.email=t@example.com -c user.name=Tester commit -q --allow-empty -m base
git -C main worktree add -q ../wt
OUT="$(bash "$VC/init-repo.sh" wt)"
check "git init skipped" "$(value git_init "$OUT")" "skipped"
check ".git is still a file" "$([ -f wt/.git ] && echo file || echo other)" "file"

echo "--- git-lfs not installed ---"
new_dir
FAKE_BIN="$(mktemp -d)"
DIRS+=("$FAKE_BIN")
# A git that does not know the 'lfs' subcommand, everything else passed through.
printf '#!/bin/sh\nif [ "$1" = "lfs" ]; then echo "git: '"'"'lfs'"'"' is not a git command." >&2; exit 1; fi\nexec "%s" "$@"\n' \
  "$REAL_GIT" > "$FAKE_BIN/git"
chmod +x "$FAKE_BIN/git"
touch Game.uproject
OUT="$(PATH="$FAKE_BIN:$PATH" bash "$VC/init-repo.sh" --lfs .)"
check "lfs tool reported missing" "$(value lfs_tool "$OUT" | cut -d' ' -f1)" "missing"
check "hooks skipped" "$(value lfs_hooks "$OUT")" "skipped"
check "attributes still written" "$(value gitattributes "$OUT")" "created"

echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
