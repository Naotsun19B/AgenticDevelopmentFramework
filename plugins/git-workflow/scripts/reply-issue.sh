#!/usr/bin/env bash
# reply-issue.sh -- post one comment on an issue, with the body read from stdin
# (multiline-safe; no shell-quoting pitfalls in the reply text).
# Optionally applies labels and closes the issue afterwards.
#
# Usage:
#   reply-issue.sh <issue-number> <owner/repo> [--label NAME]... [--close [reason]] <<'EOF'
#   reply text
#   EOF
#
#   --close reason: completed | not planned   (default: completed)
#
# Exit codes:
#   0 = comment posted (label / close results reported individually)
#   1 = bad arguments / empty body / gh unavailable
#   2 = comment failed to post (nothing else was attempted)
set -euo pipefail

ISSUE_NUMBER="${1:-}"
REPO="${2:-}"
shift 2 || true

LABELS=()
DO_CLOSE=false
CLOSE_REASON="completed"

while [ $# -gt 0 ]; do
  case "$1" in
    --label)
      shift
      [ $# -gt 0 ] || { echo "ERROR: --label requires a value" >&2; exit 1; }
      LABELS+=("$1")
      ;;
    --close)
      DO_CLOSE=true
      case "${2:-}" in
        completed|"not planned")
          CLOSE_REASON="$2"
          shift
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
  echo "ERROR: usage: reply-issue.sh <issue-number> <owner/repo> [--label NAME]... [--close [reason]]" >&2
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

BODY="$(cat)"
if [ -z "${BODY//[[:space:]]/}" ]; then
  echo "ERROR: empty reply body on stdin" >&2
  exit 1
fi

echo "=== COMMENT ==="
if ! COMMENT_URL="$(printf '%s\n' "$BODY" | gh issue comment "$ISSUE_NUMBER" -R "$REPO" --body-file - 2>&1)"; then
  echo "ERROR: failed to post comment on #${ISSUE_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$COMMENT_URL" >&2
  exit 2
fi
printf 'posted: %s\n' "$COMMENT_URL"

if [ ${#LABELS[@]} -gt 0 ]; then
  echo ""
  echo "=== LABELS ==="
  for LABEL in "${LABELS[@]}"; do
    if gh issue edit "$ISSUE_NUMBER" -R "$REPO" --add-label "$LABEL" >/dev/null 2>&1; then
      echo "added: ${LABEL}"
    else
      # A missing label must not undo an already-posted comment.
      echo "FAILED: ${LABEL} (does the label exist in ${REPO}?)"
    fi
  done
fi

if [ "$DO_CLOSE" = true ]; then
  echo ""
  echo "=== CLOSE ==="
  if gh issue close "$ISSUE_NUMBER" -R "$REPO" --reason "$CLOSE_REASON" >/dev/null 2>&1; then
    echo "closed: reason=${CLOSE_REASON}"
  else
    echo "FAILED: could not close #${ISSUE_NUMBER}"
  fi
fi

echo ""
echo "=== RESULT ==="
gh issue view "$ISSUE_NUMBER" -R "$REPO" --json number,state,labels,url \
  --jq '"#\(.number) state=\(.state) labels=\(if (.labels|length)==0 then "(none)" else (.labels|map(.name)|join(", ")) end)\n\(.url)"' | tr -d '\r'
