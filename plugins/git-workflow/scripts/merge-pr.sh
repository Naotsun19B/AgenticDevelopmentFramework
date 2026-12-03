#!/usr/bin/env bash
# merge-pr.sh -- merge one pull request, but only after re-reading the state
# that makes merging legitimate. The gate is re-evaluated here rather than
# trusted from an earlier collect-pr.sh call, because a review takes minutes and
# a push, a new failing check, or a conflict can land in between.
#
# Usage:
#   merge-pr.sh <pr-number> <owner/repo> [--method squash|merge|rebase]
#               [--delete-branch] [--subject TEXT] [--body-file FILE]
#
#   --method     defaults to squash
#   --subject    squash/merge commit subject
#   --body-file  squash/merge commit body (a file, not stdin, so the script can
#                never block waiting on a stream that was never opened)
#
# Exit codes:
#   0 = merged
#   1 = bad arguments / gh unavailable
#   2 = the merge command itself failed
#   3 = refused before merging (draft, closed, conflicting, or CI not green)
set -euo pipefail

PR_NUMBER="${1:-}"
REPO="${2:-}"
shift 2 || true

METHOD="squash"
DELETE_BRANCH=false
SUBJECT=""
BODY_FILE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --method)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --method requires a value" >&2; exit 1; }
      METHOD="$1"
      ;;
    --delete-branch)
      DELETE_BRANCH=true
      ;;
    --subject)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --subject requires a value" >&2; exit 1; }
      SUBJECT="$1"
      ;;
    --body-file)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --body-file requires a file path" >&2; exit 1; }
      BODY_FILE="$1"
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ -z "$PR_NUMBER" ] || [ -z "$REPO" ]; then
  echo "ERROR: usage: merge-pr.sh <pr-number> <owner/repo> [--method squash|merge|rebase] [--delete-branch]" >&2
  exit 1
fi

if ! [[ "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "ERROR: pull request number must be numeric: ${PR_NUMBER}" >&2
  exit 1
fi

case "$METHOD" in
  squash) METHOD_FLAG="--squash" ;;
  merge)  METHOD_FLAG="--merge" ;;
  rebase) METHOD_FLAG="--rebase" ;;
  *)
    echo "ERROR: --method must be one of: squash | merge | rebase" >&2
    exit 1
    ;;
esac

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not installed" >&2
  exit 1
fi

echo "=== PRE-MERGE GATE ==="

if ! STATE="$(gh pr view "$PR_NUMBER" -R "$REPO" --json state,isDraft,mergeable,mergeStateStatus \
  --jq '"\(.state)|\(.isDraft)|\(.mergeable)|\(.mergeStateStatus)"' 2>&1)"; then
  echo "ERROR: cannot read pull request #${PR_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$STATE" >&2
  exit 1
fi

STATE="$(printf '%s' "$STATE" | tr -d '\r')"
IFS='|' read -r PR_STATE PR_DRAFT PR_MERGEABLE PR_MERGESTATE <<< "$STATE"

echo "state:      ${PR_STATE}"
echo "draft:      ${PR_DRAFT}"
echo "mergeable:  ${PR_MERGEABLE}"
echo "mergestate: ${PR_MERGESTATE}"

REFUSE=""
if [ "$PR_STATE" != "OPEN" ]; then
  REFUSE="the pull request is ${PR_STATE}, not OPEN"
elif [ "$PR_DRAFT" = "true" ]; then
  REFUSE="the pull request is still a draft"
elif [ "$PR_MERGEABLE" = "CONFLICTING" ]; then
  REFUSE="the branch conflicts with the base branch"
fi

CHECKS_OUTPUT=""
CHECKS_RC=0
CHECKS_OUTPUT="$(gh pr checks "$PR_NUMBER" -R "$REPO" 2>&1)" || CHECKS_RC=$?

case "$CHECKS_RC" in
  0) CHECKS_VERDICT="pass" ;;
  8) CHECKS_VERDICT="pending" ;;
  1)
    if printf '%s' "$CHECKS_OUTPUT" | grep -qi 'no checks reported'; then
      CHECKS_VERDICT="none"
    else
      CHECKS_VERDICT="fail"
    fi
    ;;
  *) CHECKS_VERDICT="unknown" ;;
esac

echo "checks:     ${CHECKS_VERDICT}"

# Green or nothing to be green: a repository without CI must still be mergeable,
# but a failing, pending, or unreadable run is never merged over.
case "$CHECKS_VERDICT" in
  pass) ;;
  none) echo "note:       the repository reports no checks for this branch" ;;
  *)    REFUSE="${REFUSE:-CI checks are ${CHECKS_VERDICT}, not green}" ;;
esac

if [ -n "$REFUSE" ]; then
  echo ""
  echo "REFUSED: ${REFUSE}"
  printf '%s\n' "$CHECKS_OUTPUT" | tr -d '\r'
  exit 3
fi

MERGE_ARGS=("$PR_NUMBER" -R "$REPO" "$METHOD_FLAG")
if [ "$DELETE_BRANCH" = true ]; then
  MERGE_ARGS+=(--delete-branch)
fi
if [ -n "$SUBJECT" ]; then
  MERGE_ARGS+=(--subject "$SUBJECT")
fi
if [ -n "$BODY_FILE" ]; then
  if [ ! -f "$BODY_FILE" ]; then
    echo "ERROR: body file not found: ${BODY_FILE}" >&2
    exit 1
  fi
  MERGE_ARGS+=(--body-file "$BODY_FILE")
fi

echo ""
echo "=== MERGE ==="

MERGE_OUTPUT=""
if ! MERGE_OUTPUT="$(gh pr merge "${MERGE_ARGS[@]}" 2>&1)"; then
  echo "ERROR: failed to merge #${PR_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$MERGE_OUTPUT" >&2
  exit 2
fi

printf '%s\n' "$MERGE_OUTPUT" | tr -d '\r'
echo "merged: method=${METHOD} delete-branch=${DELETE_BRANCH}"

echo ""
echo "=== RESULT ==="
gh pr view "$PR_NUMBER" -R "$REPO" --json number,state,url \
  --jq '"#\(.number) state=\(.state)\n\(.url)"' | tr -d '\r'
