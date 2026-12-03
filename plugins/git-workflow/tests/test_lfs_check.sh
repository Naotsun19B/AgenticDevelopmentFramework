#!/usr/bin/env bash
# Behavioural tests for the LFS gate of the commit flow (check-lfs.sh, called by
# collect-staged.sh and commit-staged.sh). Requires git-lfs; every case runs in a
# throwaway repository under $TMPDIR (or the system temp directory).
set -uo pipefail

VC="$(cd "$(dirname "$0")/../scripts" && pwd)"
FAILURES=0
REPOS=()

if ! git lfs version >/dev/null 2>&1; then
  echo "SKIP  git-lfs is not installed"
  exit 0
fi

check() {
  local label="$1" actual="$2" expected="$3"
  if [ "$actual" = "$expected" ]; then
    echo "PASS  $label: $actual"
  else
    echo "FAIL  $label: $actual (expected $expected)"
    FAILURES=$((FAILURES + 1))
  fi
}

new_repo() {
  REPO="$(mktemp -d)"
  REPOS+=("$REPO")
  cd "$REPO"
  git init -q
  git config user.email t@example.com
  git config user.name Tester
  # Repository-local filter config, so the cases do not depend on whether the
  # user ran `git lfs install` globally.
  git config filter.lfs.clean 'git-lfs clean -- %f'
  git config filter.lfs.smudge 'git-lfs smudge -- %f'
  git config filter.lfs.process 'git-lfs filter-process'
  git config filter.lfs.required true
  echo base > base.txt
  git add base.txt
  git commit -qm base
}

# add_without_lfs <path> -- stage the way a machine without Git LFS would: no
# filter configuration at all, so the whole file goes in as a regular blob.
add_without_lfs() {
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null \
    git -c filter.lfs.clean= -c filter.lfs.process= -c filter.lfs.required=false add -- "$1"
}

snapshot() {
  bash "$VC/collect-staged.sh" "$REPO" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-
}

cleanup() {
  cd /
  for DIR in "${REPOS[@]}"; do rm -rf "$DIR"; done
}
trap cleanup EXIT

echo "--- correctly staged LFS pointer commits ---"
new_repo
echo '*.uasset filter=lfs diff=lfs merge=lfs -text' > .gitattributes
git add .gitattributes && git commit -qm attrs
head -c 200000 /dev/urandom > Hero.uasset
git add Hero.uasset
check "staged blob is a pointer" "$(git cat-file -s :Hero.uasset | awk '{print ($1 < 1024) ? "pointer-sized" : "large"}')" "pointer-sized"
SNAP="$(snapshot)"
OUT="$(bash "$VC/check-lfs.sh" "$REPO" "$SNAP")"
check "check exit code" "$?" "0"
check "check verdict" "$(printf '%s\n' "$OUT" | tail -n 1)" "lfs: ok"
printf 'feat: hero\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$SNAP" >/dev/null 2>&1
check "commit exit code" "$?" "0"
check "committed as a pointer" "$(git cat-file -p HEAD:Hero.uasset | head -n 1)" "version https://git-lfs.github.com/spec/v1"

echo "--- LFS path staged as a regular blob is stopped ---"
new_repo
echo '*.uasset filter=lfs diff=lfs merge=lfs -text' > .gitattributes
git add .gitattributes && git commit -qm attrs
head -c 200000 /dev/urandom > Villain.uasset
add_without_lfs Villain.uasset
check "staged blob is the whole file" "$(git cat-file -s :Villain.uasset)" "200000"
COLLECT_OUT="$(bash "$VC/collect-staged.sh" "$REPO")"
check "collect still succeeds" "$?" "0"
check "collect reports the mismatch" "$(printf '%s\n' "$COLLECT_OUT" | grep -c '^LFS_MISMATCH: Villain.uasset')" "1"
SNAP="$(printf '%s\n' "$COLLECT_OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
HEAD_BEFORE="$(git rev-parse HEAD)"
COMMIT_OUT="$(printf 'feat: villain\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$SNAP" 2>&1)"
check "commit refused with the LFS exit code" "$?" "4"
check "HEAD did not move" "$(git rev-parse HEAD)" "$HEAD_BEFORE"
check "the file is still staged as it was" "$(git cat-file -s :Villain.uasset)" "200000"
check "a fix is suggested" "$(printf '%s\n' "$COMMIT_OUT" | grep -c 'git add --renormalize')" "1"
check "no binary content in the output" "$(printf '%s\n' "$COMMIT_OUT" | LC_ALL=C grep -c '[^[:print:][:space:]]')" "0"

echo "--- an LFS pointer staged without the attribute is a warning ---"
new_repo
printf 'version https://git-lfs.github.com/spec/v1\noid sha256:%064d\nsize 12345\n' 0 > Orphan.bin
git add Orphan.bin
SNAP="$(snapshot)"
OUT="$(bash "$VC/check-lfs.sh" "$REPO" "$SNAP")"
check "check exit code" "$?" "0"
check "warning printed" "$(printf '%s\n' "$OUT" | grep -c '^LFS_WARNING: Orphan.bin')" "1"

echo "--- a repository without LFS is unaffected ---"
new_repo
head -c 300000 /dev/urandom > big.dat
git add big.dat
SNAP="$(snapshot)"
OUT="$(bash "$VC/check-lfs.sh" "$REPO" "$SNAP")"
check "check exit code" "$?" "0"
check "verdict" "$(printf '%s\n' "$OUT" | tail -n 1)" "lfs: not-used"
check "no warnings" "$(printf '%s\n' "$OUT" | grep -c '^LFS_')" "0"
printf 'feat: big\n' | bash "$VC/commit-staged.sh" "$REPO" --paths-from "$SNAP" >/dev/null 2>&1
check "commit exit code" "$?" "0"

# --- running from a subdirectory of the repository -------------------------------
# The rule is anchored to a directory on purpose: it only matches when the checked
# path is read relative to the repository root, not to the caller's directory.

echo "--- from a subdirectory: an LFS path staged as a regular blob is stopped ---"
new_repo
echo '/assets/*.uasset filter=lfs diff=lfs merge=lfs -text' > .gitattributes
git add .gitattributes && git commit -qm attrs
mkdir assets
head -c 200000 /dev/urandom > assets/Villain.uasset
add_without_lfs assets/Villain.uasset
cd "$REPO/assets"
COLLECT_OUT="$(bash "$VC/collect-staged.sh")"
check "collect still succeeds" "$?" "0"
check "collect reports the mismatch by its root-relative path" \
  "$(printf '%s\n' "$COLLECT_OUT" | grep -c '^LFS_MISMATCH: assets/Villain.uasset')" "1"
SNAP="$(printf '%s\n' "$COLLECT_OUT" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
bash "$VC/check-lfs.sh" . "$SNAP" >/dev/null 2>&1
check "check refuses with the LFS exit code" "$?" "4"
HEAD_BEFORE="$(git rev-parse HEAD)"
printf 'feat: villain\n' | bash "$VC/commit-staged.sh" . --paths-from "$SNAP" >/dev/null 2>&1
check "commit refused with the LFS exit code" "$?" "4"
check "HEAD did not move" "$(git rev-parse HEAD)" "$HEAD_BEFORE"

echo "--- from a subdirectory: a correctly staged LFS pointer commits ---"
new_repo
echo '/assets/*.uasset filter=lfs diff=lfs merge=lfs -text' > .gitattributes
git add .gitattributes && git commit -qm attrs
mkdir assets
head -c 200000 /dev/urandom > assets/Hero.uasset
git add assets/Hero.uasset
cd "$REPO/assets"
SNAP="$(bash "$VC/collect-staged.sh" | grep '^STAGED_PATHS_FILE=' | cut -d= -f2-)"
OUT="$(bash "$VC/check-lfs.sh" . "$SNAP")"
check "check exit code" "$?" "0"
check "check verdict" "$(printf '%s\n' "$OUT" | tail -n 1)" "lfs: ok"
printf 'feat: hero\n' | bash "$VC/commit-staged.sh" . --paths-from "$SNAP" >/dev/null 2>&1
check "commit exit code" "$?" "0"
check "committed as a pointer" "$(git cat-file -p HEAD:assets/Hero.uasset | head -n 1)" \
  "version https://git-lfs.github.com/spec/v1"

echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
