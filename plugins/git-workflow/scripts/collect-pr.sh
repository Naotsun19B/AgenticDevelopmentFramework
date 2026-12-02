#!/usr/bin/env bash
# collect-pr.sh -- gather everything needed to review one pull request in a
# single call: metadata, the gates that decide whether it may be merged at all,
# the changed-file list, CI check results, the body, and the review thread.
#
# Usage:
#   collect-pr.sh <pr-number> <owner/repo>
#
# Output (stdout, section-delimited; the META and GATES blocks are key: value)
#   === PR META ===        number / title / state / author / association / …
#   === REVIEW GATES ===   draft, mergeable, checks, push access to the head branch
#   === CHANGED FILES ===  path with +additions/-deletions per file
#   === CI CHECKS ===      raw `gh pr checks` output
#   === PR BODY ===
#   === REVIEW THREAD ===  issue comments and submitted reviews, oldest first
#
# Exit codes:
#   0 = pull request fetched (report printed to stdout)
#   1 = bad arguments / gh unavailable or unauthenticated
#   2 = pull request not found or not readable
set -euo pipefail

PR_NUMBER="${1:-}"
REPO="${2:-}"

if [ -z "$PR_NUMBER" ] || [ -z "$REPO" ]; then
  echo "ERROR: usage: collect-pr.sh <pr-number> <owner/repo>" >&2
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

if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh CLI is not authenticated (run: gh auth login)" >&2
  exit 1
fi

FIELDS='number,title,state,isDraft,author,createdAt,updatedAt,labels,url,body,comments,reviews,reviewDecision,baseRefName,headRefName,headRepository,headRepositoryOwner,isCrossRepository,maintainerCanModify,mergeable,mergeStateStatus,additions,deletions,changedFiles,files,commits'

# How the author relates to the repository (OWNER / MEMBER / CONTRIBUTOR /
# FIRST_TIME_CONTRIBUTOR / NONE). `gh pr view --json` does not expose it, so it
# comes from the REST endpoint; a failure here must not sink the whole report.
ASSOC="$(gh api "repos/${REPO}/pulls/${PR_NUMBER}" --jq '.author_association' 2>/dev/null | tr -d '\r' || true)"
[ -n "$ASSOC" ] || ASSOC="(unknown)"

# One round-trip; rendered by gh's own template engine so no external jq is needed.
# maintainerCanModify is the single flag that decides whether a fix can be pushed
# straight onto the contributor's branch, so it gets its own line in GATES.
TEMPLATE='=== PR META ===
number:      #{{.number}}
title:       {{.title}}
state:       {{.state}}{{if .isDraft}} (draft){{end}}
author:      {{.author.login}} (__ASSOC__)
created:     {{.createdAt}}
updated:     {{.updatedAt}}
base:        {{.baseRefName}}
head:        {{if .isCrossRepository}}{{.headRepositoryOwner.login}}/{{.headRepository.name}}:{{end}}{{.headRefName}}
fork:        {{if .isCrossRepository}}yes{{else}}no (same repository){{end}}
size:        {{.changedFiles}} files, +{{.additions}} -{{.deletions}}, {{len .commits}} commits
labels:      {{if .labels}}{{range $i, $l := .labels}}{{if $i}}, {{end}}{{$l.name}}{{end}}{{else}}(none){{end}}
reviews:     {{if .reviewDecision}}{{.reviewDecision}}{{else}}(none yet){{end}}
comments:    {{len .comments}}
url:         {{.url}}

=== REVIEW GATES ===
draft:       {{if .isDraft}}yes (not ready for review){{else}}no{{end}}
state:       {{.state}}
mergeable:   {{.mergeable}}
mergestate:  {{.mergeStateStatus}}
push-access: {{if .isCrossRepository}}{{if .maintainerCanModify}}yes (maintainer edits allowed on the fork branch){{else}}NO (fork denies maintainer edits - a fix cannot be pushed){{end}}{{else}}yes (branch lives in this repository){{end}}

=== CHANGED FILES ===
{{range .files}}{{.path}} (+{{.additions}} -{{.deletions}})
{{end}}
=== PR BODY ===
{{.body}}

=== REVIEW THREAD ===
{{if .reviews}}{{range .reviews}}--- review by {{.author.login}} @ {{.submittedAt}} [{{.state}}] ---
{{.body}}

{{end}}{{else}}(no submitted reviews)
{{end}}{{if .comments}}{{range .comments}}--- comment by {{.author.login}} @ {{.createdAt}} ---
{{.body}}

{{end}}{{else}}(no issue comments)
{{end}}'

TEMPLATE="${TEMPLATE//__ASSOC__/$ASSOC}"

if ! OUTPUT="$(gh pr view "$PR_NUMBER" -R "$REPO" --json "$FIELDS" --template "$TEMPLATE" 2>&1)"; then
  echo "ERROR: cannot read pull request #${PR_NUMBER} in ${REPO}" >&2
  printf '%s\n' "$OUTPUT" >&2
  exit 2
fi

printf '%s\n' "$OUTPUT" | tr -d '\r'

# `gh pr checks` reports through its exit code: 0 all passed, 8 still running,
# 1 either a failure or no checks configured at all - which are very different
# answers, so they are told apart by the message text.
echo "=== CI CHECKS ==="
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

echo "checks: ${CHECKS_VERDICT}"
printf '%s\n' "$CHECKS_OUTPUT" | tr -d '\r'
