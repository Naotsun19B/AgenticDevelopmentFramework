#!/usr/bin/env bash
# init-repo.sh -- initialize a git repository, seed its .gitignore, and (opt-in)
# set up Git LFS attributes.
#
# Behavior:
#   - Runs `git init` when the target has no .git yet. A .git *file* (linked
#     worktree, submodule) counts as an existing repository and is never
#     re-initialized.
#   - Picks the .gitignore preset from the project file: *.uproject -> ue,
#     *.uefnproject -> uefn, neither -> generic. For uefn it also reports whether
#     .loreignore / .urcignore keeps Epic's revision control away from .git.
#   - Writes .gitignore from the templates; when one already exists, appends
#     only the pattern lines that are not present yet (line-level dedupe).
#   - With --commit-lang, stores the commit message language in the
#     repository-local git config (see commit-language.sh). Without it, a value
#     stored earlier is kept and reported.
#   - LFS is off unless asked for. With LFS, .gitattributes gets one
#     `<pattern> filter=lfs diff=lfs merge=lfs -text [lockable]` line per pattern.
#     An existing .gitattributes is never rewritten: a pattern that already has a
#     line is left alone (reported as a conflict when that line says something
#     else), so running this again changes nothing.
#   - Nothing outside the repository is changed: no package installs, no
#     `git lfs install` (it writes the user's global git config), and never a
#     `git lfs migrate` of existing history.
#
# Usage:
#   init-repo.sh [options] [repo-path]   (repo-path defaults to CWD)
#
# Options:
#   --commit-lang en|ja   language git-workflow:commit writes messages in
#   --lfs               enable LFS attributes (ue / uefn preset: *.uasset, *.umap)
#   --lfs-art             also track the source-art template (fbx, blend, psd, exr, ...)
#   --lfs-pattern GLOB    also track GLOB (repeatable); the only way to get LFS
#                         patterns for a generic (non-UE) repository
#   --lockable            mark every LFS pattern written now as lockable
#   (--lfs-art, --lfs-pattern and --lockable imply --lfs)
#
# Output (stdout, key: value):
#   target / preset / git_init / gitignore [/ added_lines]
#   uefn only: lore_ignores_git: listed (...) | missing (...) | no-ignore-file (...)
#   commit_language: en | ja | unset (...)
#   lfs: disabled | enabled
#   with lfs: gitattributes / lfs_patterns_added / lfs_conflict (one line each) /
#             lfs_tool / lfs_filter / lfs_hooks / lfs_existing_regular_files
#
# Exit codes:
#   0 = success (check lfs_* lines for follow-up steps)
#   1 = error (message on stderr)
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TEMPLATES_DIR="$SCRIPT_DIR/templates"
COMMON_TEMPLATE="$TEMPLATES_DIR/common.gitignore"
UE_TEMPLATE="$TEMPLATES_DIR/ue-only.gitignore"
UEFN_TEMPLATE="$TEMPLATES_DIR/uefn-only.gitignore"
LFS_UE_TEMPLATE="$TEMPLATES_DIR/lfs-ue.gitattributes"
LFS_ART_TEMPLATE="$TEMPLATES_DIR/lfs-source-art.gitattributes"

LFS_ENABLED=false
LFS_ART=false
LFS_LOCKABLE=false
LFS_EXTRA_PATTERNS=()
COMMIT_LANG=""
TARGET_PATH="."

while [ $# -gt 0 ]; do
  case "$1" in
    --commit-lang)
      case "${2:-}" in
        en|ja) COMMIT_LANG="$2"; shift 2 ;;
        *)
          echo "ERROR: --commit-lang requires en or ja (got: ${2:-<none>})" >&2
          exit 1
          ;;
      esac
      ;;
    --lfs) LFS_ENABLED=true; shift ;;
    --lfs-art) LFS_ENABLED=true; LFS_ART=true; shift ;;
    --lockable) LFS_ENABLED=true; LFS_LOCKABLE=true; shift ;;
    --lfs-pattern)
      if [ -z "${2:-}" ]; then
        echo "ERROR: --lfs-pattern requires a glob" >&2
        exit 1
      fi
      if [[ "$2" =~ [[:space:]] ]]; then
        echo "ERROR: --lfs-pattern must not contain whitespace: $2" >&2
        exit 1
      fi
      LFS_ENABLED=true
      LFS_EXTRA_PATTERNS+=("$2")
      shift 2
      ;;
    -*)
      echo "ERROR: unknown option: $1" >&2
      exit 1
      ;;
    *) TARGET_PATH="$1"; shift ;;
  esac
done

if [ ! -d "$TARGET_PATH" ]; then
  echo "ERROR: target path does not exist: $TARGET_PATH" >&2
  exit 1
fi

cd "$TARGET_PATH"
TARGET_ABS="$(pwd)"

# --- preset detection ---
PRESET="generic"
if compgen -G "*.uproject" > /dev/null; then
  PRESET="ue"
elif compgen -G "*.uefnproject" > /dev/null; then
  PRESET="uefn"
fi

# --- git init (skip when a repo already exists here) ---
# -e, not -d: in a linked worktree or a submodule .git is a file pointing at the
# real git directory, and `git init` there must not be run.
GIT_INIT_STATUS="skipped"
if [ ! -e ".git" ]; then
  git init -q
  GIT_INIT_STATUS="created"
fi

# --- assemble the desired .gitignore content ---
TMP_TEMPLATE="$(mktemp)"
TMP_APPEND="$(mktemp)"
trap 'rm -f "$TMP_TEMPLATE" "$TMP_APPEND"' EXIT

cat "$COMMON_TEMPLATE" > "$TMP_TEMPLATE"
if [ "$PRESET" = "ue" ]; then
  printf '\n' >> "$TMP_TEMPLATE"
  cat "$UE_TEMPLATE" >> "$TMP_TEMPLATE"
elif [ "$PRESET" = "uefn" ]; then
  printf '\n' >> "$TMP_TEMPLATE"
  cat "$UEFN_TEMPLATE" >> "$TMP_TEMPLATE"
fi

# --- create or append .gitignore ---
GITIGNORE_STATUS="created"
ADDED_LINES=0

if [ -f ".gitignore" ]; then
  GITIGNORE_STATUS="appended"
  : > "$TMP_APPEND"
  # Only pattern lines are deduped; blank and comment lines pass through as
  # section separators and count toward nothing.
  while IFS= read -r line || [ -n "$line" ]; do
    if [ -z "$line" ] || [[ "$line" =~ ^# ]]; then
      printf '%s\n' "$line" >> "$TMP_APPEND"
      continue
    fi
    if grep -Fxq -- "$line" .gitignore; then
      continue
    fi
    printf '%s\n' "$line" >> "$TMP_APPEND"
    ADDED_LINES=$((ADDED_LINES + 1))
  done < "$TMP_TEMPLATE"

  if [ "$ADDED_LINES" -gt 0 ]; then
    # Keep a clean boundary before the appended block.
    if [ -s .gitignore ] && [ "$(tail -c1 .gitignore | wc -l)" -eq 0 ]; then
      printf '\n' >> .gitignore
    fi
    printf '\n# --- appended by git-workflow:init (%s preset) ---\n' "$PRESET" >> .gitignore
    cat "$TMP_APPEND" >> .gitignore
  else
    GITIGNORE_STATUS="unchanged"
  fi
else
  cp "$TMP_TEMPLATE" .gitignore
fi

# --- result (gitignore part) ---
echo "target: $TARGET_ABS"
echo "preset: $PRESET"
echo "git_init: $GIT_INIT_STATUS"
echo "gitignore: $GITIGNORE_STATUS"
if [ "$GITIGNORE_STATUS" = "appended" ]; then
  echo "added_lines: $ADDED_LINES"
fi

# --- UEFN: is .git hidden from Epic's revision control? ---
# Lore / URC has been reported to delete .git inside the project tree, so the
# repository is only safe while its ignore file lists .git. Reported, never edited.
if [ "$PRESET" = "uefn" ]; then
  LORE_IGNORE=""
  for F in .loreignore .urcignore; do
    if [ -f "$F" ]; then LORE_IGNORE="$F"; break; fi
  done
  if [ -z "$LORE_IGNORE" ]; then
    echo "lore_ignores_git: no-ignore-file (.loreignore / .urcignore not found)"
  elif tr -d '\r' < "$LORE_IGNORE" | grep -Eq '^[[:space:]]*(\*\*/)?\.git/?[[:space:]]*$'; then
    echo "lore_ignores_git: listed ($LORE_IGNORE)"
  else
    echo "lore_ignores_git: missing ($LORE_IGNORE has no .git line)"
  fi
fi

# --- commit message language ---
if [ -n "$COMMIT_LANG" ]; then
  bash "$SCRIPT_DIR/commit-language.sh" --set "$COMMIT_LANG" .
else
  bash "$SCRIPT_DIR/commit-language.sh" .
fi

if [ "$LFS_ENABLED" != true ]; then
  echo "lfs: disabled"
  exit 0
fi
echo "lfs: enabled"

# --- LFS patterns wanted ---
# Pattern lines of a template: everything that is not blank or a comment.
template_patterns() {
  grep -v -e '^[[:space:]]*$' -e '^[[:space:]]*#' "$1" | tr -d '\r'
}

WANTED_PATTERNS=()
if [ "$PRESET" = "ue" ] || [ "$PRESET" = "uefn" ]; then
  while IFS= read -r P; do WANTED_PATTERNS+=("$P"); done < <(template_patterns "$LFS_UE_TEMPLATE")
fi
if [ "$LFS_ART" = true ]; then
  while IFS= read -r P; do WANTED_PATTERNS+=("$P"); done < <(template_patterns "$LFS_ART_TEMPLATE")
fi
WANTED_PATTERNS+=("${LFS_EXTRA_PATTERNS[@]+"${LFS_EXTRA_PATTERNS[@]}"}")

LFS_ATTRIBUTES="filter=lfs diff=lfs merge=lfs -text"
if [ "$LFS_LOCKABLE" = true ]; then
  LFS_ATTRIBUTES="$LFS_ATTRIBUTES lockable"
fi

# --- merge into .gitattributes ---
GITATTRIBUTES_STATUS="unchanged"
ADDED_PATTERNS=0
: > "$TMP_APPEND"

if [ "${#WANTED_PATTERNS[@]}" -eq 0 ]; then
  # A generic repository has no sensible default: which files are large binaries
  # is a project decision, so nothing is guessed.
  GITATTRIBUTES_STATUS="skipped (no patterns: generic preset needs --lfs-pattern or --lfs-art)"
else
  declare -A SEEN_PATTERN=()
  for P in "${WANTED_PATTERNS[@]}"; do
    [ -z "${SEEN_PATTERN[$P]+set}" ] || continue
    SEEN_PATTERN["$P"]=1

    # The existing line for exactly this pattern, if any. Attributes are compared
    # as a set of tokens, so a reordered but equivalent line is not a conflict.
    EXISTING=""
    if [ -f .gitattributes ]; then
      EXISTING="$(tr -d '\r' < .gitattributes | awk -v p="$P" '$1 == p { $1 = ""; sub(/^ +/, ""); print; exit }')"
    fi
    if [ -z "$EXISTING" ]; then
      printf '%s %s\n' "$P" "$LFS_ATTRIBUTES" >> "$TMP_APPEND"
      ADDED_PATTERNS=$((ADDED_PATTERNS + 1))
    elif [ "$(tr ' ' '\n' <<< "$EXISTING" | sort | tr '\n' ' ')" != \
           "$(tr ' ' '\n' <<< "$LFS_ATTRIBUTES" | sort | tr '\n' ' ')" ]; then
      echo "lfs_conflict: $P (existing: $EXISTING; left unchanged)"
    fi
  done

  if [ "$ADDED_PATTERNS" -gt 0 ]; then
    if [ -f .gitattributes ]; then
      GITATTRIBUTES_STATUS="appended"
      if [ -s .gitattributes ] && [ "$(tail -c1 .gitattributes | wc -l)" -eq 0 ]; then
        printf '\n' >> .gitattributes
      fi
      printf '\n' >> .gitattributes
    else
      GITATTRIBUTES_STATUS="created"
    fi
    printf '# --- Git LFS, added by git-workflow:init ---\n' >> .gitattributes
    cat "$TMP_APPEND" >> .gitattributes
  fi
fi
echo "gitattributes: $GITATTRIBUTES_STATUS"
echo "lfs_patterns_added: $ADDED_PATTERNS"

# --- LFS tooling: reported, never installed here ---
if git lfs version >/dev/null 2>&1; then
  echo "lfs_tool: ok"
  if [ -n "$(git config --get filter.lfs.clean || true)" ]; then
    echo "lfs_filter: ok"
  else
    # `git lfs install` writes the user's global git config, so it is the user's call.
    echo "lfs_filter: not-configured (run: git lfs install)"
  fi
  # Repository-local only: installs the pre-push hook that uploads LFS objects.
  # Refuses (and is reported) rather than overwriting a hook that is not LFS's.
  if git lfs update >/dev/null 2>&1; then
    echo "lfs_hooks: installed"
  else
    echo "lfs_hooks: failed (an existing hook is in the way; see: git lfs update)"
  fi
else
  echo "lfs_tool: missing (install Git LFS from https://git-lfs.com, then run: git lfs install)"
  echo "lfs_filter: not-configured"
  echo "lfs_hooks: skipped"
fi

# --- files already committed without LFS ---
# Only counted: converting them means rewriting history (git lfs migrate) and a
# force push, which is a separate decision.
EXISTING_REGULAR=0
if [ "${#WANTED_PATTERNS[@]}" -gt 0 ] && git rev-parse -q --verify HEAD >/dev/null; then
  while IFS= read -r -d '' TRACKED_PATH && IFS= read -r -d '' _ && IFS= read -r -d '' FILTER_VALUE; do
    if [ "$FILTER_VALUE" = "lfs" ] && \
       [ "$(git cat-file -s "HEAD:$TRACKED_PATH" 2>/dev/null || echo 0)" -ge 1024 ]; then
      EXISTING_REGULAR=$((EXISTING_REGULAR + 1))
    fi
  done < <(git ls-files -z | git check-attr -z --stdin filter)
fi
echo "lfs_existing_regular_files: $EXISTING_REGULAR"
