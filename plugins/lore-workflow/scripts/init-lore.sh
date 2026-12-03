#!/usr/bin/env bash
# init-lore.sh -- prepare an existing Lore working copy (a UEFN project) for lore-workflow.
#
# Does not create Lore repositories: UEFN creates and binds them.
#
# Behavior:
#   - .loreignore missing: written from the UEFN default template plus the
#     tooling block (.git, .claude, .codex, .ai-work, .mcp.json, AGENTS.md, ...).
#   - .loreignore present: only the tooling lines it lacks are appended
#     (line-level dedupe; comments and blank lines are not compared).
#   - Lists paths the current revision already tracks that the tooling block now
#     ignores. Ignoring does not remove them from Lore or its history; that is
#     reported, never done here.
#   - --commit-lang stores the commit message language (see lore-language.sh).
#
# Usage: init-lore.sh [--commit-lang en|ja] [path]
#
# Output (key: value):
#   root / repository_id / lore
#   loreignore: created | appended | unchanged
#   added_lines: N                    (appended only)
#   tracked_ignored: <path>           (one line each; at most 50, then tracked_ignored_more: N)
#   commit_language: en | ja | unset
#   editor: running | not-running
# Exit codes: 0 = success, 1 = error
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=lore-lib.sh
. "$SCRIPT_DIR/lore-lib.sh"
TEMPLATES_DIR="$SCRIPT_DIR/templates"
DEFAULT_TEMPLATE="$TEMPLATES_DIR/uefn-default.loreignore"
TOOLS_TEMPLATE="$TEMPLATES_DIR/ai-tools.loreignore"

COMMIT_LANG=""
TARGET="."
while [ $# -gt 0 ]; do
  case "$1" in
    --commit-lang)
      case "${2:-}" in
        en|ja) COMMIT_LANG="$2"; shift 2 ;;
        *) echo "ERROR: --commit-lang requires en or ja (got: ${2:-<none>})" >&2; exit 1 ;;
      esac
      ;;
    -*) echo "ERROR: unknown option: $1" >&2; exit 1 ;;
    *) TARGET="$1"; shift ;;
  esac
done

lw_resolve_lore
lw_repo_root "$TARGET"
REPO_ID="$(lw_repo_id)"
[ -n "$REPO_ID" ] || { echo "ERROR: could not read the repository id (lore status failed)" >&2; exit 1; }

echo "root: $REPO_ROOT"
echo "repository_id: $REPO_ID"
echo "lore: $LORE"

IGNORE_FILE="$REPO_ROOT/.loreignore"
TMP_APPEND="$(mktemp)"
trap 'rm -f "$TMP_APPEND"' EXIT

if [ ! -f "$IGNORE_FILE" ]; then
  { cat "$DEFAULT_TEMPLATE"; printf '\n'; cat "$TOOLS_TEMPLATE"; } > "$IGNORE_FILE"
  echo "loreignore: created"
  lw_lore dirty .loreignore >/dev/null 2>&1 || true
else
  ADDED=0
  : > "$TMP_APPEND"
  # Comment and blank lines are held back and written only together with a
  # pattern line they introduce, so a section whose lines all exist leaves no
  # orphaned comment behind.
  PENDING_COMMENTS=""
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    if [ -z "$line" ]; then
      # A blank line starts the next section; comments of a skipped section are dropped.
      PENDING_COMMENTS=$'\n'
      continue
    fi
    if [[ "$line" =~ ^# ]]; then
      PENDING_COMMENTS+="$line"$'\n'
      continue
    fi
    if tr -d '\r' < "$IGNORE_FILE" | grep -Fxq -- "$line"; then
      continue
    fi
    printf '%s' "$PENDING_COMMENTS" >> "$TMP_APPEND"
    PENDING_COMMENTS=""
    printf '%s\n' "$line" >> "$TMP_APPEND"
    ADDED=$((ADDED + 1))
  done < "$TOOLS_TEMPLATE"
  if [ "$ADDED" -gt 0 ]; then
    # Keep the file's own line endings.
    EOL=$'\n'
    if grep -q $'\r$' "$IGNORE_FILE"; then EOL=$'\r\n'; fi
    if [ -s "$IGNORE_FILE" ] && [ "$(tail -c1 "$IGNORE_FILE" | wc -l)" -eq 0 ]; then
      printf '%s' "$EOL" >> "$IGNORE_FILE"
    fi
    {
      printf '%s# --- appended by lore-workflow:init ---%s' "$EOL" "$EOL"
      while IFS= read -r l; do printf '%s%s' "$l" "$EOL"; done < "$TMP_APPEND"
    } >> "$IGNORE_FILE"
    echo "loreignore: appended"
    echo "added_lines: $ADDED"
    # Lore only notices files it is told about (or finds with --scan); mark the
    # change so status lists it and the next commit or backup picks it up.
    lw_lore dirty .loreignore >/dev/null 2>&1 || true
  else
    echo "loreignore: unchanged"
  fi
fi

# --- tracked paths the tooling block ignores ---
# Patterns are matched the simple way they are written in the template:
#   name        -> a root-level file or directory called name
#   **/name     -> a path segment called name anywhere
#   **/*.ext    -> any file ending in .ext
PATTERNS=()
while IFS= read -r p; do PATTERNS+=("$p"); done < <(grep -v -e '^[[:space:]]*$' -e '^[[:space:]]*#' "$TOOLS_TEMPLATE" | tr -d '\r')

TRACKED="$(lw_lore repository dump 2>/dev/null | tr -d '\r' \
  | sed -n 's/^\(.*\) id [0-9][0-9]* parent [0-9][0-9]* sibling .*/\1/p')"
MATCHES=()
while IFS= read -r PATH_ENTRY; do
  [ -n "$PATH_ENTRY" ] || continue
  P="${PATH_ENTRY%/}"
  for PAT in "${PATTERNS[@]}"; do
    case "$PAT" in
      '**/*.'*) EXT="${PAT#\*\*/\*}"; [[ "$P" == *"$EXT" ]] && { MATCHES+=("$P"); break; } ;;
      '**/'*)   SEG="${PAT#\*\*/}"; [[ "/$P/" == *"/$SEG/"* ]] && { MATCHES+=("$P"); break; } ;;
      *)        { [ "$P" = "$PAT" ] || [[ "$P" == "$PAT/"* ]]; } && { MATCHES+=("$P"); break; } ;;
    esac
  done
done <<< "$TRACKED"

# Report files only (directories are implied by their files).
SHOWN=0
MORE=0
for M in "${MATCHES[@]+"${MATCHES[@]}"}"; do
  IS_DIR=false
  for N in "${MATCHES[@]}"; do
    if [[ "$N" == "$M/"* ]]; then IS_DIR=true; break; fi
  done
  [ "$IS_DIR" = true ] && continue
  if [ "$SHOWN" -lt 50 ]; then
    echo "tracked_ignored: $M"
    SHOWN=$((SHOWN + 1))
  else
    MORE=$((MORE + 1))
  fi
done
[ "$MORE" -gt 0 ] && echo "tracked_ignored_more: $MORE"

# --- language ---
if [ -n "$COMMIT_LANG" ]; then
  lw_set_language "$REPO_ID" "$COMMIT_LANG"
  echo "commit_language: $COMMIT_LANG"
else
  CURRENT="$(lw_get_language "$REPO_ID")"
  case "$CURRENT" in en|ja) echo "commit_language: $CURRENT" ;; *) echo "commit_language: unset" ;; esac
fi

if lw_editor_running; then echo "editor: running"; else echo "editor: not-running"; fi
