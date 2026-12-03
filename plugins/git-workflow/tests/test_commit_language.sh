#!/usr/bin/env bash
# Behavioural tests for the commit message language setting: commit-language.sh,
# init-repo.sh --commit-lang and the COMMIT LANGUAGE section of collect-staged.sh.
# Every case runs in a throwaway directory and removes it afterwards.
set -uo pipefail

VC="$(cd "$(dirname "$0")/../scripts" && pwd)"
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

cleanup() {
  cd /
  for D in "${DIRS[@]}"; do rm -rf "$D"; done
}
trap cleanup EXIT

echo "--- a path that is not a repository yet reads as unset ---"
new_dir
check "get" "$(value commit_language "$(bash "$VC/commit-language.sh" .)")" "unset"
bash "$VC/commit-language.sh" --set en . >/dev/null 2>&1
check "set refuses outside a repository" "$?" "1"

echo "--- init without --commit-lang leaves it unset ---"
OUT="$(bash "$VC/init-repo.sh" .)"
check "init output" "$(value commit_language "$OUT")" "unset"

echo "--- init with --commit-lang stores it locally ---"
OUT="$(bash "$VC/init-repo.sh" --commit-lang en .)"
check "init output" "$(value commit_language "$OUT")" "en"
check "git config" "$(git config --local --get git-workflow.commitLanguage)" "en"
check "only .gitignore in the work tree" "$(git status --porcelain | tr -d '\n')" "?? .gitignore"

echo "--- re-running init without the option keeps the value ---"
OUT="$(bash "$VC/init-repo.sh" .)"
check "init output" "$(value commit_language "$OUT")" "en"

echo "--- set overwrites, invalid values are rejected ---"
check "set ja" "$(value commit_language "$(bash "$VC/commit-language.sh" --set ja .)")" "ja"
bash "$VC/commit-language.sh" --set fr . >/dev/null 2>&1
check "set fr rejected" "$?" "1"
bash "$VC/init-repo.sh" --commit-lang fr . >/dev/null 2>&1
check "init fr rejected" "$?" "1"
check "value unchanged" "$(git config --local --get git-workflow.commitLanguage)" "ja"

echo "--- a hand-edited value reads as unset ---"
git config --local git-workflow.commitLanguage english
check "get" "$(value commit_language "$(bash "$VC/commit-language.sh" .)")" "unset (invalid value: english)"

echo "--- collect-staged.sh reports the value ---"
new_dir
git init -q
bash "$VC/commit-language.sh" --set en . >/dev/null
echo a > a.txt
git add a.txt
OUT="$(bash "$VC/collect-staged.sh" .)"
check "COMMIT_LANGUAGE" "$(printf '%s\n' "$OUT" | grep '^COMMIT_LANGUAGE=' | cut -d= -f2-)" "en"
git config --local --unset git-workflow.commitLanguage
OUT="$(bash "$VC/collect-staged.sh" .)"
check "COMMIT_LANGUAGE unset" "$(printf '%s\n' "$OUT" | grep '^COMMIT_LANGUAGE=' | cut -d= -f2-)" "unset"

echo ""
echo "FAILURES: $FAILURES"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
