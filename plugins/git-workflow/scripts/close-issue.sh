#!/usr/bin/env bash
# close-issue.sh -- close one issue without posting a comment, but only when it
# is still open and was opened by the authenticated user. Closing somebody
# else's issue silently is never what the caller wants, so that case is refused
# here rather than left to the caller's discipline.
#
# Usage:
#   close-issue.sh <issue-number> <owner/repo> [--reason completed|"not planned"]
#
#   --reason: completed | not planned   (default: completed)
#
# Exit codes:
#   0 = issue closed
#   1 = bad arguments / gh unavailable or unauthenticated
#   2 = the close call failed
#   3 = refused by a gate (not open, or not authored by the authenticated user)
set -euo pipefail

ISSUE_NUMBER="${1:-}"
REPO="${2:-}"
shift 2 || true

CLOSE_REASON="completed"

while [ $# -gt 0 ]; do
  case "$1" in
    --reason)
      shift
      case "${1:-}" in
        completed|"not planned")
          CLOSE_REASON="$1"
          ;;
        *)
          echo "ERROR: --reason must be 'completed' or 'not planned'" >&2
          exit 1
          ;;
      esac
      ;;
    *)
      echo "ERROR: unknown argument: $1" >&2
      exit 1
      ;;
  esac
  shift
done

if [ -z "$ISSUE_NUMBER" ] || [ -z "$REPO" ]; then
  echo "ERROR: usage: close-issue.sh <issue-number> <owner/repo> [--reason completed|\"not planned\"]" >&2
  exit 1
fi

if ! [[ "$ISSUE_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "ERROR: issue number must be numeric: ${ISSUE_NUMBER}" >&2
  exit 1
fi

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not installed" >&2
  exit 1
fi

if ! VIEWER="$(gh api user --jq '.login' 2>/dev/null | tr -d '\r')" || [ -z "$VIEWER" ]; then
  echo "ERROR: gh CLI is not authenticated (run: gh auth login)" >&2
  exit 1
fi

# Re-read the state right before acting: the issue may have changed since it was collected.
if ! CURRENT="$(gh issue view "$ISSUE_NUMBER" -R "$REPO" --json state,author --jq '"\(.state) \(.author.login)"' 2>&1)"; then
  echo "ERROR: cannot read issue #${ISSUE_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$CURRENT" >&2
  exit 1
fi
CURRENT="$(printf '%s' "$CURRENT" | tr -d '\r')"
STATE="${CURRENT%% *}"
AUTHOR="${CURRENT#* }"

echo "=== CLOSE GATES ==="
echo "state:  ${STATE}"
echo "author: ${AUTHOR}"
echo "viewer: ${VIEWER}"

if [ "$STATE" != "OPEN" ]; then
  echo "REFUSED: issue #${ISSUE_NUMBER} is not open" >&2
  exit 3
fi

if [ "$AUTHOR" != "$VIEWER" ]; then
  echo "REFUSED: issue #${ISSUE_NUMBER} was opened by ${AUTHOR}, not by ${VIEWER}" >&2
  exit 3
fi

echo ""
echo "=== CLOSE ==="
if ! RESULT="$(gh issue close "$ISSUE_NUMBER" -R "$REPO" --reason "$CLOSE_REASON" 2>&1)"; then
  echo "ERROR: could not close #${ISSUE_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$RESULT" >&2
  exit 2
fi
echo "closed: reason=${CLOSE_REASON}"

echo ""
echo "=== RESULT ==="
gh issue view "$ISSUE_NUMBER" -R "$REPO" --json number,state,url \
  --jq '"#\(.number) state=\(.state)\n\(.url)"' | tr -d '\r'
