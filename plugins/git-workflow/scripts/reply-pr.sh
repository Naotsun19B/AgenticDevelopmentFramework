#!/usr/bin/env bash
# reply-pr.sh -- submit one review on a pull request. The body is read from
# stdin (multiline-safe; no shell-quoting pitfalls in the review text).
#
# Two shapes, because inline suggestions cannot go through `gh pr review`:
#   body only      the review body is posted as a single top-level review
#   --payload FILE the file is POSTed verbatim to the reviews API, so it can
#                  carry a comments[] array with path/line/side and ```suggestion
#                  blocks that the contributor can apply with one click
#
# Usage:
#   reply-pr.sh <pr-number> <owner/repo> --event comment|approve|request-changes <<'EOF'
#   review text
#   EOF
#
#   reply-pr.sh <pr-number> <owner/repo> --payload review.json
#
#   The payload file is a JSON object for POST /repos/{owner}/{repo}/pulls/{n}/reviews:
#     {"event":"REQUEST_CHANGES","body":"...","comments":[
#        {"path":"src/foo.cpp","line":42,"side":"RIGHT","body":"...\n```suggestion\n...\n```"}]}
#
# Exit codes:
#   0 = review submitted (its URL is printed)
#   1 = bad arguments / empty body / gh unavailable
#   2 = the review failed to post (nothing was left half-applied)
set -euo pipefail

PR_NUMBER="${1:-}"
REPO="${2:-}"
shift 2 || true

EVENT=""
PAYLOAD=""

while [ $# -gt 0 ]; do
  case "$1" in
    --event)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --event requires a value" >&2; exit 1; }
      EVENT="$1"
      ;;
    --payload)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --payload requires a file path" >&2; exit 1; }
      PAYLOAD="$1"
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ -z "$PR_NUMBER" ] || [ -z "$REPO" ]; then
  echo "ERROR: usage: reply-pr.sh <pr-number> <owner/repo> --event comment|approve|request-changes" >&2
  exit 1
fi

if ! [[ "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "ERROR: pull request number must be numeric: ${PR_NUMBER}" >&2
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not installed" >&2
  exit 1
fi

REVIEW_FLAG=""
if [ -z "$PAYLOAD" ]; then
  case "$EVENT" in
    comment)         REVIEW_FLAG="--comment" ;;
    approve)         REVIEW_FLAG="--approve" ;;
    request-changes) REVIEW_FLAG="--request-changes" ;;
    *)
      echo "ERROR: --event must be one of: comment | approve | request-changes" >&2
      exit 1
      ;;
  esac
fi

echo "=== REVIEW ==="

if [ -n "$PAYLOAD" ]; then
  if [ ! -f "$PAYLOAD" ]; then
    echo "ERROR: payload file not found: ${PAYLOAD}" >&2
    exit 1
  fi
  if ! RESULT="$(gh api "repos/${REPO}/pulls/${PR_NUMBER}/reviews" -X POST --input "$PAYLOAD" --jq '.html_url' 2>&1)"; then
    echo "ERROR: failed to submit the review on #${PR_NUMBER} in ${REPO}" >&2
    printf '%s\n' "$RESULT" >&2
    exit 2
  fi
  printf 'submitted: %s\n' "$RESULT" | tr -d '\r'
  exit 0
fi

BODY="$(cat)"
if [ -z "${BODY//[[:space:]]/}" ]; then
  # An approval may legitimately be wordless, but every other event must say why.
  if [ "$EVENT" != "approve" ]; then
    echo "ERROR: empty review body on stdin" >&2
    exit 1
  fi
fi

if [ -z "${BODY//[[:space:]]/}" ]; then
  RUN_OUTPUT="$(gh pr review "$PR_NUMBER" -R "$REPO" "$REVIEW_FLAG" 2>&1)" || {
    echo "ERROR: failed to submit the review on #${PR_NUMBER} in ${REPO}" >&2
    printf '%s\n' "$RUN_OUTPUT" >&2
    exit 2
  }
else
  RUN_OUTPUT="$(printf '%s\n' "$BODY" | gh pr review "$PR_NUMBER" -R "$REPO" "$REVIEW_FLAG" --body-file - 2>&1)" || {
    echo "ERROR: failed to submit the review on #${PR_NUMBER} in ${REPO}" >&2
    printf '%s\n' "$RUN_OUTPUT" >&2
    exit 2
  }
fi

printf '%s\n' "$RUN_OUTPUT" | tr -d '\r'
echo "submitted: event=${EVENT}"

echo ""
echo "=== RESULT ==="
gh pr view "$PR_NUMBER" -R "$REPO" --json number,state,reviewDecision,url \
  --jq '"#\(.number) state=\(.state) review=\(.reviewDecision // "(none)")\n\(.url)"' | tr -d '\r'
