#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
UE API Since Finder - CLI

Two search modes:
  git   - Uses git tags on a local UE git repo (all versions, accurate timeline)
  local - Searches locally installed UE versions via Windows Registry

Mode selection (auto by default):
  1. If --repo is given  → git mode with that repo
  2. Else if the global cache has "ue_git_repo" → git mode with that repo
  3. Else → local mode (Windows Registry + installed source files)

Global cache file: config/unreal-toolbox.json in the framework's user data area
(the directory named by ADF_HOME, by default .adf below the home directory)
  {
    "ue_git_repo": "D:/path/to/UnrealEngine"
  }

Usage:
  python ue_api_since_finder.py --needle "class FGameplayTag"
  python ue_api_since_finder.py --needle "GetGameplayEffectDuration" --output json
  python ue_api_since_finder.py --repo D:/UE --needle "FGameplayTag" --list-tags
  python ue_api_since_finder.py --mode local --needle "FGameplayTag"
  python ue_api_since_finder.py --set-git-repo D:/path/to/UnrealEngine
  python ue_api_since_finder.py --show-config
"""

import argparse
import csv
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

# Environment variable that moves the framework's user data area away from its default place.
USER_DATA_VARIABLE = "ADF_HOME"

# Directory of the user data area below the home directory, when the variable is not set.
USER_DATA_DIRECTORY = ".adf"

# The global cache, relative to the user data area.
GLOBAL_CACHE_RELATIVE_PATH = Path("config") / "unreal-toolbox.json"


def global_cache_path() -> Path:
    """Return the file that holds the settings shared by every project on this machine."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    user_data_root = (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)
    return user_data_root / GLOBAL_CACHE_RELATIVE_PATH


# Machine-specific state lives outside the pack so that the pack's directory
# stays free of per-user configuration.
GLOBAL_CACHE_PATH = global_cache_path()

RELEASE_TAG_RE = re.compile(r"^(?P<maj>\d+)\.(?P<min>\d+)\.(?P<patch>\d+)-release$")
PREVIEW_TAG_RE = re.compile(r"^(?P<maj>\d+)\.(?P<min>\d+)\.(?P<patch>\d+)-preview-(?P<pr>\d+)$")


@dataclass(frozen=True, order=True)
class SemVer:
    major: int
    minor: int
    patch: int


# ---------------------------------------------------------------------------
# Global cache helpers
# ---------------------------------------------------------------------------

def load_global_cache() -> dict:
    if GLOBAL_CACHE_PATH.exists():
        try:
            with GLOBAL_CACHE_PATH.open("r", encoding="utf-8") as f:
                return json.load(f) or {}
        except Exception:
            pass
    return {}


def save_global_cache(data: dict):
    existing = load_global_cache()
    existing.update(data)
    GLOBAL_CACHE_PATH.parent.mkdir(parents=True, exist_ok=True)
    with GLOBAL_CACHE_PATH.open("w", encoding="utf-8") as f:
        json.dump(existing, f, ensure_ascii=False, indent=2)
    print(f"Global cache updated: {GLOBAL_CACHE_PATH}")


def get_configured_git_repo() -> Optional[str]:
    cache = load_global_cache()
    repo = cache.get("ue_git_repo", "").strip()
    return repo if repo and os.path.isdir(repo) else None


# ---------------------------------------------------------------------------
# Windows Registry: locally installed UE versions
# ---------------------------------------------------------------------------

def get_installed_ue_versions(major_filter: Optional[int] = None) -> list:
    """
    Returns sorted list of (version_str, install_path) tuples, ascending.
    E.g. [("5.3", "C:/Program Files/Epic Games/UE_5.3"), ...]
    """
    try:
        import winreg
    except ImportError:
        return []

    results = []
    base_key = r"SOFTWARE\EpicGames\Unreal Engine"
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, base_key) as key:
            idx = 0
            while True:
                try:
                    ver_name = winreg.EnumKey(key, idx)
                    idx += 1
                    m = re.match(r"^(\d+)\.(\d+)", ver_name)
                    if not m:
                        continue
                    maj, min_ = int(m.group(1)), int(m.group(2))
                    if major_filter is not None and maj != major_filter:
                        continue
                    sub_path = f"{base_key}\\{ver_name}"
                    try:
                        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, sub_path) as sub:
                            install_dir, _ = winreg.QueryValueEx(sub, "InstalledDirectory")
                            install_dir = install_dir.strip().replace("\\", "/")
                            if os.path.isdir(install_dir):
                                results.append((ver_name, maj, min_, install_dir))
                    except Exception:
                        pass
                except OSError:
                    break
    except Exception:
        pass

    results.sort(key=lambda x: (x[1], x[2]))
    return [(ver, path) for ver, _, __, path in results]


# ---------------------------------------------------------------------------
# Git mode helpers
# ---------------------------------------------------------------------------

def run_git(repo: str, args: list) -> str:
    p = subprocess.run(
        ["git", "-C", repo] + args,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        check=False,
    )
    if p.returncode != 0:
        raise RuntimeError(p.stderr.strip() or f"git {' '.join(args)} failed (exit {p.returncode})")
    return p.stdout


def list_tags(repo: str) -> list:
    out = run_git(repo, ["tag", "-l"])
    return [t.strip() for t in out.splitlines() if t.strip()]


def parse_tag_release(tag: str) -> Optional[SemVer]:
    m = RELEASE_TAG_RE.match(tag)
    if not m:
        return None
    return SemVer(int(m.group("maj")), int(m.group("min")), int(m.group("patch")))


def parse_tag_preview(tag: str) -> Optional[SemVer]:
    m = PREVIEW_TAG_RE.match(tag)
    if not m:
        return None
    return SemVer(int(m.group("maj")), int(m.group("min")), int(m.group("patch")))


def pick_representative_tags_by_minor(repo: str, major_filter: Optional[int], include_previews: bool) -> dict:
    tags = list_tags(repo)
    best_release: dict = {}
    best_preview: dict = {}

    for t in tags:
        rel = parse_tag_release(t)
        if rel:
            if major_filter is not None and rel.major != major_filter:
                continue
            key = (rel.major, rel.minor)
            cur = best_release.get(key)
            if cur is None or rel > cur[0]:
                best_release[key] = (rel, t)
            continue
        if include_previews:
            prv = parse_tag_preview(t)
            if prv:
                if major_filter is not None and prv.major != major_filter:
                    continue
                key = (prv.major, prv.minor)
                cur = best_preview.get(key)
                if cur is None or prv > cur[0]:
                    best_preview[key] = (prv, t)

    reps: dict = {k: v[1] for k, v in best_release.items()}
    if include_previews:
        for k, v in best_preview.items():
            if k not in reps:
                reps[k] = v[1]
    return reps


def get_representatives(repo: str, major: int, from_minor: Optional[int], to_minor: Optional[int], include_previews: bool) -> list:
    reps = pick_representative_tags_by_minor(repo, major_filter=major, include_previews=include_previews)
    keys = sorted(reps.keys())
    if from_minor is not None:
        keys = [k for k in keys if k[1] >= from_minor]
    if to_minor is not None:
        keys = [k for k in keys if k[1] <= to_minor]
    return [(k[0], k[1], reps[k]) for k in keys]


def git_grep(repo: str, treeish: str, needle: str, path: str, fixed: bool) -> list:
    args = ["grep", "-n"]
    if fixed:
        args += ["-F"]
    args += [needle, treeish, "--", path]
    try:
        out = run_git(repo, args)
        return [line.rstrip("\n") for line in out.splitlines() if line.strip()]
    except RuntimeError:
        return []


# ---------------------------------------------------------------------------
# Local mode helpers
# ---------------------------------------------------------------------------

def local_grep(search_dir: str, needle: str, fixed: bool, max_results: int = 50) -> list:
    """
    Grep for needle in search_dir using grep -rn.
    Searches only *.h files first; falls back to *.h + *.cpp if no results.
    Excludes ThirdParty directory.
    """
    if not os.path.isdir(search_dir):
        return []

    def run_grep(extra_args: list) -> list:
        cmd = ["grep", "-rn", "--include=*.h", "--exclude-dir=ThirdParty"]
        cmd += extra_args
        if fixed:
            cmd += ["-F", needle]
        else:
            cmd += ["-E", needle]
        cmd.append(search_dir)
        try:
            p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False, timeout=60)
            lines = [l.rstrip("\n") for l in p.stdout.splitlines() if l.strip()]
            return lines[:max_results]
        except (subprocess.TimeoutExpired, FileNotFoundError):
            return []

    results = run_grep([])
    if not results:
        cmd_with_cpp = ["grep", "-rn", "--include=*.h", "--include=*.cpp", "--exclude-dir=ThirdParty"]
        if fixed:
            cmd_with_cpp += ["-F", needle]
        else:
            cmd_with_cpp += ["-E", needle]
        cmd_with_cpp.append(search_dir)
        try:
            p = subprocess.run(cmd_with_cpp, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False, timeout=60)
            results = [l.rstrip("\n") for l in p.stdout.splitlines() if l.strip()][:max_results]
        except (subprocess.TimeoutExpired, FileNotFoundError):
            pass

    return results


# ---------------------------------------------------------------------------
# Core search logic
# ---------------------------------------------------------------------------

def _build_version_result(version: str, tag_or_path: str, hit: bool, matches: list, max_match_lines: int, is_git: bool) -> dict:
    return {
        "version": version,
        "representative": tag_or_path,
        "hit": hit,
        "first_match": matches[0] if matches else "",
        "sample_matches": matches[:max_match_lines],
        "match_count": len(matches),
    }


def _compute_summary(versions: list, latest_version: str) -> tuple:
    """Returns (since_version, since_rep, last_seen_version, last_seen_rep, removed_in_version)."""
    since_version = None
    since_rep = ""
    last_seen_version = None
    last_seen_rep = ""

    for v in versions:
        if v["hit"]:
            if since_version is None:
                since_version = v["version"]
                since_rep = v["representative"]
            last_seen_version = v["version"]
            last_seen_rep = v["representative"]

    removed_in_version = None
    if last_seen_version and last_seen_version != latest_version:
        idx = next((i for i, v in enumerate(versions) if v["version"] == last_seen_version), None)
        if idx is not None and idx + 1 < len(versions):
            removed_in_version = versions[idx + 1]["version"]

    return since_version, since_rep, last_seen_version, last_seen_rep, removed_in_version


def search_git(
    repo: str,
    needle: str,
    path: str = "Engine/Source",
    major: Optional[int] = 5,
    from_minor: Optional[int] = None,
    to_minor: Optional[int] = None,
    regex: bool = False,
    include_previews: bool = False,
    max_match_lines: int = 3,
) -> dict:
    reps = get_representatives(repo, major, from_minor, to_minor, include_previews)
    if not reps:
        return {
            "needle": needle, "mode": "git", "search_mode": "git",
            "error": "No representative tags found for the requested version range.",
            "hint": "Check that the repo has X.Y.Z-release tags and --major/--from-minor/--to-minor are correct.",
            "versions": [], "found": False,
        }

    versions = []
    for mj, mn, tag in reps:
        matches = git_grep(repo, tag, needle, path, fixed=(not regex))
        versions.append(_build_version_result(f"{mj}.{mn}", tag, bool(matches), matches, max_match_lines, is_git=True))

    latest = f"{reps[-1][0]}.{reps[-1][1]}" if reps else ""
    since, since_rep, last_seen, last_seen_rep, removed = _compute_summary(versions, latest)

    return {
        "needle": needle,
        "mode": "regex" if regex else "fixed",
        "search_mode": "git",
        "git_repo": repo,
        "path": path,
        "major": major,
        "from_minor": from_minor,
        "to_minor": to_minor,
        "include_previews": include_previews,
        "found": since is not None,
        "since_version": since,
        "since_representative": since_rep,
        "last_seen_version": last_seen,
        "last_seen_representative": last_seen_rep,
        "removed_in_version": removed,
        "latest_scanned_version": latest,
        "versions": versions,
    }


def search_local(
    needle: str,
    path: str = "Engine/Source",
    major: Optional[int] = 5,
    from_minor: Optional[int] = None,
    to_minor: Optional[int] = None,
    regex: bool = False,
    max_match_lines: int = 3,
) -> dict:
    installed = get_installed_ue_versions(major_filter=major)
    if not installed:
        return {
            "needle": needle, "mode": "local", "search_mode": "local",
            "error": "No locally installed UE versions found in Windows Registry.",
            "hint": (
                "Install UE via Epic Games Launcher, or configure a git repo: "
                f"python api_since_finder.py --set-git-repo <path>"
            ),
            "versions": [], "found": False,
        }

    if from_minor is not None:
        installed = [(v, p) for v, p in installed if int(v.split(".")[1]) >= from_minor]
    if to_minor is not None:
        installed = [(v, p) for v, p in installed if int(v.split(".")[1]) <= to_minor]

    versions = []
    for ver, install_path in installed:
        search_dir = os.path.join(install_path, path.replace("/", os.sep)).replace("\\", "/")
        matches = local_grep(search_dir, needle, fixed=(not regex), max_results=50)
        versions.append(_build_version_result(ver, install_path, bool(matches), matches, max_match_lines, is_git=False))

    latest = installed[-1][0] if installed else ""
    since, since_rep, last_seen, last_seen_rep, removed = _compute_summary(versions, latest)

    return {
        "needle": needle,
        "mode": "regex" if regex else "fixed",
        "search_mode": "local",
        "path": path,
        "major": major,
        "from_minor": from_minor,
        "to_minor": to_minor,
        "found": since is not None,
        "since_version": since,
        "since_representative": since_rep,
        "last_seen_version": last_seen,
        "last_seen_representative": last_seen_rep,
        "removed_in_version": removed,
        "latest_scanned_version": latest,
        "versions": versions,
    }


def parse_major_arg(value: str) -> Optional[int]:
    """Parse --major argument: 'all' -> None, integer string -> int."""
    if value is None:
        return None
    v = str(value).strip().lower()
    if v in ("all", "any", "*"):
        return None
    try:
        return int(v)
    except ValueError:
        raise argparse.ArgumentTypeError(f"--major must be an integer or 'all', got: {value!r}")


def search_auto(
    needle: str,
    repo: Optional[str] = None,
    path: str = "Engine/Source",
    major: Optional[int] = 5,
    from_minor: Optional[int] = None,
    to_minor: Optional[int] = None,
    regex: bool = False,
    include_previews: bool = False,
    max_match_lines: int = 3,
    force_mode: Optional[str] = None,
) -> dict:
    """Auto-select git or local mode, then run search."""
    if force_mode == "local":
        return search_local(needle, path, major, from_minor, to_minor, regex, max_match_lines)

    effective_repo = repo or (None if force_mode == "local" else get_configured_git_repo())
    if effective_repo:
        return search_git(effective_repo, needle, path, major, from_minor, to_minor, regex, include_previews, max_match_lines)

    return search_local(needle, path, major, from_minor, to_minor, regex, max_match_lines)


# ---------------------------------------------------------------------------
# Output formatting
# ---------------------------------------------------------------------------

def format_human(result: dict) -> str:
    lines = []
    lines.append(f"Search      : {result.get('needle', '')!r}")
    lines.append(f"Search mode : {result.get('search_mode', '?').upper()}")
    if result.get("git_repo"):
        lines.append(f"Git repo    : {result['git_repo']}")
    lines.append(f"Path        : {result.get('path', '')}")
    lines.append(f"Mode        : {result.get('mode', 'fixed')}")
    lines.append("")

    if result.get("error"):
        lines.append(f"ERROR: {result['error']}")
        if result.get("hint"):
            lines.append(f"Hint : {result['hint']}")
        return "\n".join(lines)

    for v in result.get("versions", []):
        status = "HIT " if v["hit"] else "MISS"
        rep = v.get("representative", "")
        entry = f"  {v['version']:6s}  [{rep[:45]:45s}]  {status}"
        if v["hit"] and v["first_match"]:
            match_text = v["first_match"]
            if len(match_text) > 100:
                match_text = match_text[:100] + "..."
            entry += f"\n           {match_text}"
        lines.append(entry)

    lines.append("")
    if result.get("since_version"):
        lines.append(f"Since   : UE {result['since_version']}")
    else:
        lines.append("Not found in scanned versions.")

    if result.get("removed_in_version"):
        lines.append(f"Removed : in UE {result['removed_in_version']}  (last seen: {result['last_seen_version']})")
    elif result.get("last_seen_version") == result.get("latest_scanned_version"):
        lines.append(f"Status  : Still present in UE {result['last_seen_version']} (latest scanned).")

    if result.get("search_mode") == "local":
        installed_count = len(result.get("versions", []))
        lines.append(f"\n(Local mode: checked {installed_count} installed version(s). "
                     "For full history, configure a UE git repo.)")

    return "\n".join(lines)


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------

def main():
    parser = argparse.ArgumentParser(
        description="Find when a UE API was added/removed. Auto-selects git or local mode.",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Mode selection (auto):
  1. --repo given            → git mode with that repo
  2. the global cache has ue_git_repo → git mode
  3. otherwise               → local mode (installed versions via Registry)

Configure git repo (one-time):
  %(prog)s --set-git-repo D:/path/to/UnrealEngine

Show current config:
  %(prog)s --show-config

Examples:
  %(prog)s --needle "class FGameplayTag"                      # UE5 (default)
  %(prog)s --needle "class FGameplayTag" --major 4            # UE4 only
  %(prog)s --needle "class FGameplayTag" --major all          # UE4 + UE5 cross-major
  %(prog)s --needle "GetGameplayEffectDuration" --output json
  %(prog)s --needle "UAbilitySystemComponent" --from-minor 3 --to-minor 6
  %(prog)s --needle "UE_DEPRECATED.*GetGameplayEffectDuration" --regex
  %(prog)s --major 4 --list-tags
  %(prog)s --mode local --needle "FGameplayTag"
  %(prog)s --batch apis.csv --batch-output results.json
""",
    )
    parser.add_argument("--needle", help="Text to search for")
    parser.add_argument("--repo", help="Path to UE git repository (overrides global cache; forces git mode)")
    parser.add_argument("--mode", choices=["auto", "git", "local"], default="auto",
                        help="Search mode: auto (default), git, or local")
    parser.add_argument("--path", default="Engine/Source",
                        help="Search path within repo/install (default: Engine/Source)")
    parser.add_argument("--major", type=parse_major_arg, default=5,
                        help="Major UE version: integer (4, 5) or 'all' for both (default: 5)")
    parser.add_argument("--from-minor", type=int, default=None, metavar="N")
    parser.add_argument("--to-minor", type=int, default=None, metavar="N")
    parser.add_argument("--regex", action="store_true", help="Treat --needle as regex (default: fixed string)")
    parser.add_argument("--include-previews", action="store_true",
                        help="(git mode) Include preview tags as fallback")
    parser.add_argument("--max-matches", type=int, default=3, metavar="N",
                        help="Sample match lines per version (default: 3)")
    parser.add_argument("--output", choices=["json", "human"], default="human")
    parser.add_argument("--list-tags", action="store_true",
                        help="(git mode) List representative tags per minor version and exit")
    parser.add_argument("--batch", metavar="CSV",
                        help="Batch CSV input (columns: needle,mode,path,major,from_minor,to_minor,include_previews)")
    parser.add_argument("--batch-output", metavar="JSON", help="Output file for batch results")
    parser.add_argument("--set-git-repo", metavar="PATH",
                        help="Save UE git repo path to global cache and exit")
    parser.add_argument("--show-config", action="store_true",
                        help="Show current global cache config and exit")

    args = parser.parse_args()

    if args.set_git_repo:
        path = args.set_git_repo.strip().replace("\\", "/")
        if not os.path.isdir(path):
            print(f"ERROR: Directory not found: {path}", file=sys.stderr)
            sys.exit(1)
        save_global_cache({"ue_git_repo": path})
        print(f"ue_git_repo set to: {path}")
        return

    if args.show_config:
        cache = load_global_cache()
        git_repo = cache.get("ue_git_repo", "")
        print(f"Global cache : {GLOBAL_CACHE_PATH}")
        print(f"ue_git_repo  : {git_repo or '(not set)'}")
        if git_repo:
            print(f"             : {'valid directory' if os.path.isdir(git_repo) else 'WARNING: directory not found'}")
        installed = get_installed_ue_versions()
        if installed:
            print(f"Installed UE : {', '.join(v for v, _ in installed)}")
        else:
            print("Installed UE : (none found via Registry)")
        return

    if args.list_tags:
        repo = args.repo or get_configured_git_repo()
        if not repo:
            print("ERROR: No git repo configured. Use --repo or --set-git-repo.", file=sys.stderr)
            sys.exit(1)
        try:
            run_git(repo, ["rev-parse", "--is-inside-work-tree"])
        except RuntimeError as e:
            print(f"ERROR: {e}", file=sys.stderr)
            sys.exit(1)
        reps = get_representatives(repo, args.major, args.from_minor, args.to_minor, args.include_previews)
        if args.output == "json":
            print(json.dumps([{"version": f"{mj}.{mn}", "tag": tag} for mj, mn, tag in reps],
                             ensure_ascii=False, indent=2))
        else:
            major_label = f"UE{args.major}" if args.major is not None else "UE (all majors)"
            print(f"Representative tags for {major_label}:")
            for mj, mn, tag in reps:
                print(f"  {mj}.{mn}: {tag}")
        return

    if args.batch:
        if not Path(args.batch).exists():
            print(f"ERROR: Batch CSV not found: {args.batch}", file=sys.stderr)
            sys.exit(1)
        with open(args.batch, "r", encoding="utf-8-sig", newline="") as f:
            rows = list(csv.DictReader(f))

        results = []
        for row in rows:
            needle = (row.get("needle") or "").strip()
            if not needle:
                continue
            path = (row.get("path") or "").strip() or args.path
            major_s = (row.get("major") or "").strip()
            if not major_s:
                major = args.major
            else:
                try:
                    major = parse_major_arg(major_s)
                except argparse.ArgumentTypeError:
                    major = args.major
            fm_s = (row.get("from_minor") or "").strip()
            tm_s = (row.get("to_minor") or "").strip()
            from_minor = int(fm_s) if fm_s.isdigit() else args.from_minor
            to_minor = int(tm_s) if tm_s.isdigit() else args.to_minor
            mode = (row.get("mode") or "fixed").strip().lower()
            regex = (mode == "regex")
            inc_s = (row.get("include_previews") or "").strip()
            include_previews = args.include_previews if not inc_s else (inc_s not in ("0", "false", "False"))

            result = search_auto(
                needle, repo=args.repo, path=path, major=major,
                from_minor=from_minor, to_minor=to_minor,
                regex=regex, include_previews=include_previews,
                max_match_lines=args.max_matches,
                force_mode=args.mode if args.mode != "auto" else None,
            )
            results.append(result)
            status = f"since {result['since_version']}" if result.get("since_version") else "not found"
            print(f"  {needle!r:60s}  {status}", file=sys.stderr)

        output_json = json.dumps(results, ensure_ascii=False, indent=2)
        if args.batch_output:
            with open(args.batch_output, "w", encoding="utf-8") as f:
                f.write(output_json)
            print(f"Batch results saved to: {args.batch_output}", file=sys.stderr)
        else:
            print(output_json)
        return

    if not args.needle:
        parser.error("--needle is required unless --batch, --list-tags, --set-git-repo, or --show-config is used")

    result = search_auto(
        args.needle,
        repo=args.repo,
        path=args.path,
        major=args.major,
        from_minor=args.from_minor,
        to_minor=args.to_minor,
        regex=args.regex,
        include_previews=args.include_previews,
        max_match_lines=args.max_matches,
        force_mode=args.mode if args.mode != "auto" else None,
    )

    if args.output == "json":
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(format_human(result))


if __name__ == "__main__":
    main()
