#!/usr/bin/env bash
# lore-lib.sh -- shared helpers for the lore-workflow scripts. Source it; do not run it.
#
# Provides:
#   lw_resolve_lore            sets LORE to the lore executable (exit 1 when none is found)
#   lw_repo_root <path>        sets REPO_ROOT to the nearest ancestor holding .lore/
#   lw_lore <args...>          runs lore without a pager against REPO_ROOT
#   lw_repo_id                 prints the repository id (from `lore status --revision-only`)
#   lw_editor_running          exit 0 when the UEFN editor process is running
#   lw_get_language / lw_set_language <en|ja>
#
# Environment overrides (mainly for tests):
#   LORE_EXE                    lore executable to use
#   LORE_WORKFLOW_HOME          settings directory (default: config/lore-workflow in the
#                               user data area, which is $ADF_HOME or ~/.adf)
#   LORE_WORKFLOW_EDITOR_RUNNING  1 / 0 forces the editor check
#   LORE_WORKFLOW_NO_SCAN=1     do not search drives for the Fortnite-bundled lore.exe

LW_HOME="${LORE_WORKFLOW_HOME:-${ADF_HOME:-$HOME/.adf}/config/lore-workflow}"
LW_CONFIG="$LW_HOME/config"
LW_LANG_FILE="$LW_HOME/commit-language.tsv"
LW_EDITOR_IMAGE="UnrealEditorFortnite-Win64-Shipping.exe"

lw_config_get() {
  [ -f "$LW_CONFIG" ] || return 0
  tr -d '\r' < "$LW_CONFIG" | awk -F= -v k="$1" '$1 == k { sub(/^[^=]*=/, ""); print; exit }'
}

lw_config_set() {
  mkdir -p "$LW_HOME"
  local tmp
  tmp="$(mktemp)"
  if [ -f "$LW_CONFIG" ]; then
    tr -d '\r' < "$LW_CONFIG" | awk -F= -v k="$1" '$1 != k' > "$tmp"
  fi
  printf '%s=%s\n' "$1" "$2" >> "$tmp"
  mv "$tmp" "$LW_CONFIG"
}

# The editor writes revisions with its own bundled lore.exe, so that build is
# preferred over any other copy (an engine-source build can be a newer,
# incompatible nightly).
lw_resolve_lore() {
  LORE_SOURCE=""
  if [ -n "${LORE_EXE:-}" ]; then
    LORE="$LORE_EXE"; LORE_SOURCE="env"
  else
    local saved
    saved="$(lw_config_get lore_exe)"
    if [ -n "$saved" ] && [ -x "$saved" ]; then
      LORE="$saved"; LORE_SOURCE="config"
    elif [ "${LORE_WORKFLOW_NO_SCAN:-0}" != 1 ]; then
      local drive candidate
      for drive in C D E F G H I J K; do
        for candidate in \
          "$drive:/Epic Games/Fortnite/FortniteGame/Binaries/Win64/lore.exe" \
          "$drive:/Program Files/Epic Games/Fortnite/FortniteGame/Binaries/Win64/lore.exe" \
          "$drive:/Fortnite/FortniteGame/Binaries/Win64/lore.exe"; do
          if [ -x "$candidate" ]; then
            LORE="$candidate"; LORE_SOURCE="fortnite"
            lw_config_set lore_exe "$candidate"
            break 2
          fi
        done
      done
    fi
    if [ -z "$LORE_SOURCE" ] && command -v lore >/dev/null 2>&1; then
      LORE="$(command -v lore)"; LORE_SOURCE="path"
    fi
  fi
  if [ -z "$LORE_SOURCE" ] || [ ! -x "$LORE" ]; then
    echo "ERROR: lore executable not found. Set LORE_EXE, or add lore_exe=<path> to $LW_CONFIG" >&2
    return 1
  fi
}

lw_repo_root() {
  local start="${1:-.}"
  if [ ! -d "$start" ]; then
    echo "ERROR: path does not exist: $start" >&2
    return 1
  fi
  local dir
  dir="$(cd "$start" && pwd)"
  while :; do
    if [ -d "$dir/.lore" ]; then
      REPO_ROOT="$dir"
      return 0
    fi
    local parent
    parent="$(dirname "$dir")"
    if [ "$parent" = "$dir" ]; then
      echo "ERROR: not inside a Lore repository (no .lore/ found above $start)" >&2
      return 1
    fi
    dir="$parent"
  done
}

lw_lore() {
  ( cd "$REPO_ROOT" && "$LORE" -P "$@" )
}

lw_repo_id() {
  lw_lore status --revision-only 2>/dev/null | tr -d '\r' | awk '$1 == "Repository" { print $2; exit }'
}

lw_editor_running() {
  case "${LORE_WORKFLOW_EDITOR_RUNNING:-}" in
    1) return 0 ;;
    0) return 1 ;;
  esac
  # CSV output: the default table format truncates the image name to 25 chars
  # ("UnrealEditorFortnite-Win6"), so the full name would never match.
  # No -F: Git for Windows' grep 3.0 aborts on -i combined with -F.
  MSYS_NO_PATHCONV=1 tasklist /FI "IMAGENAME eq $LW_EDITOR_IMAGE" /FO CSV /NH 2>/dev/null \
    | grep -qi "\"$LW_EDITOR_IMAGE\""
}

lw_get_language() {
  local id="$1"
  [ -f "$LW_LANG_FILE" ] || return 0
  tr -d '\r' < "$LW_LANG_FILE" | awk -F'\t' -v id="$id" '$1 == id { print $2; exit }'
}

lw_set_language() {
  local id="$1" lang="$2"
  mkdir -p "$LW_HOME"
  local tmp
  tmp="$(mktemp)"
  if [ -f "$LW_LANG_FILE" ]; then
    tr -d '\r' < "$LW_LANG_FILE" | awk -F'\t' -v id="$id" '$1 != id' > "$tmp"
  fi
  printf '%s\t%s\n' "$id" "$lang" >> "$tmp"
  mv "$tmp" "$LW_LANG_FILE"
}

# Staged / unstaged entries of `lore status` output (stdin).
#   lw_parse_status staged    -> "<code> <path>" per staged entry
#   lw_parse_status unstaged  -> "<code> <path>" per unstaged entry (modified or untracked)
lw_parse_status() {
  tr -d '\r' | awk -v want="$1" '
    /^Changes staged for commit:/      { sec = "staged"; next }
    /^Changes not staged for commit:/  { sec = "unstaged"; next }
    /^Untracked files:/                { sec = "unstaged"; next }
    /^[^ ].*:$/ && !/^[A-Z?!] /        { sec = ""; next }
    /^[A-Z?!] / && sec == want {
      line = $0
      sub(/ \([A-Z?!]\)$/, "", line)
      print line
    }'
}
