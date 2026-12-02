#!/usr/bin/env bash
# collect-issue.sh -- gather everything needed to draft a reply to one issue,
# in one call: metadata, body, and the full comment thread.
#
# Usage:
#   collect-issue.sh <issue-number> <owner/repo>
#
# Exit codes:
#   0 = issue fetched (report printed to stdout)
#   1 = bad arguments / gh unavailable or unauthenticated
#   2 = issue not found or not readable
set -euo pipefail

ISSUE_NUMBER="${1:-}"
REPO="${2:-}"

if [ -z "$ISSUE_NUMBER" ] || [ -z "$REPO" ]; then
  echo "ERROR: usage: collect-issue.sh <issue-number> <owner/repo>" >&2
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

if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not authenticated (run: gh auth login)" >&2
  exit 1
fi

FIELDS='number,title,state,stateReason,author,createdAt,updatedAt,labels,url,body,comments,assignees'

# One round-trip; rendered by gh's own template engine so no external jq is needed.
TEMPLATE='=== ISSUE META ===
number:    #{{.number}}
title:     {{.title}}
state:     {{.state}}{{if .stateReason}} ({{.stateReason}}){{end}}
author:    {{.author.login}}
created:   {{.createdAt}}
updated:   {{.updatedAt}}
labels:    {{if .labels}}{{range $i, $l := .labels}}{{if $i}}, {{end}}{{$l.name}}{{end}}{{else}}(none){{end}}
assignees: {{if .assignees}}{{range $i, $a := .assignees}}{{if $i}}, {{end}}{{$a.login}}{{end}}{{else}}(none){{end}}
comments:  {{len .comments}}
url:       {{.url}}

=== ISSUE BODY ===
{{.body}}

=== COMMENT THREAD ===
{{if .comments}}{{range .comments}}--- {{.author.login}} @ {{.createdAt}} ---
{{.body}}

{{end}}{{else}}(no comments yet)
{{end}}'

if ! OUTPUT="$(gh issue view "$ISSUE_NUMBER" -R "$REPO" --json "$FIELDS" --template "$TEMPLATE" 2>&1)"; then
  echo "ERROR: cannot read issue #${ISSUE_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$OUTPUT" >&2
  exit 2
fi

printf '%s\n' "$OUTPUT" | tr -d '\r'

# Who is asking: lets callers tell the user's own issue from someone else's
# without comparing logins by eye. The first "author:" line is the META one.
AUTHOR="$(printf '%s\n' "$OUTPUT" | tr -d '\r' | sed -n 's/^author:[[:space:]]*//p' | head -n 1)"
VIEWER="$(gh api user --jq '.login' 2>/dev/null | tr -d '\r' || true)"

echo "=== VIEWER ==="
if [ -z "$VIEWER" ]; then
  echo "login:     (unknown)"
  echo "own-issue: unknown"
elif [ "$VIEWER" = "$AUTHOR" ]; then
  echo "login:     ${VIEWER}"
  echo "own-issue: yes"
else
  echo "login:     ${VIEWER}"
  echo "own-issue: no"
fi
echo ""

echo "=== EXISTING LABELS IN REPO ==="
gh label list -R "$REPO" --limit 60 2>/dev/null | tr -d '\r' || echo "(cannot list labels)"
