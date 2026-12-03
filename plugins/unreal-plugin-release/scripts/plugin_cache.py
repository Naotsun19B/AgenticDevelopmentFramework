"""
Project cache helpers for unreal-plugin-release.

Manages .agents/unreal-plugin-release/ue-plugin-cache.json under a UE project
root, and parses .uplugin files to derive platform allow lists used as defaults
when running the setup skill.

Earlier versions kept the settings at the legacy .claude/ue-plugin-cache.json.
It is still read when the new file is missing, and loading or saving moves it
to the new place (see migrate_legacy_cache()).

Usage (standalone):
  python plugin_cache.py find-uplugins [project_root]
  python plugin_cache.py inspect <uplugin_path>
  python plugin_cache.py load [project_root]
  python plugin_cache.py default-cache
  python plugin_cache.py check-engine-versions [project_root]
  python plugin_cache.py add-engine-versions [project_root] --versions 5.9,5.10
  python plugin_cache.py resolve-upload-paths [project_root]
  python plugin_cache.py normalize-uplugin-path <project_root> <uplugin_abs_path>

Exit codes:
  0  Success.
  1  User-correctable error (e.g. cache missing, invalid input, file not found).
  2  Environment / configuration error (e.g. global setup incomplete).
"""

import argparse
import glob
import json
import os
import sys
from typing import Final

import engine_discovery

# The project's settings, relative to the project root: this pack's own folder in the folder agents share.
PROJECT_CACHE_FILENAME: Final = ".agents/unreal-plugin-release/ue-plugin-cache.json"

# Where earlier versions kept the settings (legacy), relative to the project root.
LEGACY_PROJECT_CACHE_FILENAME: Final = ".claude/ue-plugin-cache.json"

EDITOR_MODULE_TYPES = {
    "Editor",
    "EditorNoCommandlet",
    "EditorAndProgram",
    "UncookedOnly",
    "Developer",
    "DeveloperTool",
    "Program",
}
RUNTIME_MODULE_TYPES = {
    "Runtime",
    "RuntimeNoCommandlet",
    "RuntimeAndProgram",
    "CookedOnly",
    "ServerOnly",
    "ClientOnly",
    "ClientOnlyNoCommandlet",
}

ONEDRIVE_CONFLICT_BEHAVIORS = ("Replace", "Rename", "Fail", "Ignore")

DEFAULT_BUILD_OPTIONS = {
    "no_host_platform": False,
    "host_platforms": [],
    "target_platforms": [],
    "rocket": False,
    "create_sub_folder": False,
    "strict_includes": True,
    "unversioned": False,
    # Optional Clang pre-gate before the normal (MSVC) build phase, to reproduce the
    # marketplace/Fab Clang -Werror environment locally. One of: "off" (default),
    # "newest" (gate the highest engine version only), "all" (gate every version).
    "clang_pregate": "off",
}

DEFAULT_ZIP_OPTIONS = {
    "can_plugin_contain_content": False,
    "output_all_zip_files_to_single_folder": False,
    "keep_binaries_folder": False,
    "keep_uplugin_properties": True,
    "append_engine_version_to_zip_file_name": True,
    "compression_level": 5,
}

DEFAULT_CLOUD_STORAGE_OPTIONS = {
    "get_share_urls": True,
    "conflict_behavior": "Replace",
}

DEFAULT_MISC_OPTIONS = {
    "use_friendly_name": True,
}


def default_project_cache():
    return {
        "uplugin_path": "",
        "engine_versions": [],
        "build_options": dict(DEFAULT_BUILD_OPTIONS),
        "zip_options": dict(DEFAULT_ZIP_OPTIONS),
        "cloud_storage_options": dict(DEFAULT_CLOUD_STORAGE_OPTIONS),
        "misc": dict(DEFAULT_MISC_OPTIONS),
    }


def get_cache_path(project_root):
    """Return where the settings are written (and reported as missing)."""
    return os.path.join(project_root, PROJECT_CACHE_FILENAME).replace("\\", "/")


def find_cache_path(project_root: str) -> str:
    """Return the settings file to read: the new one, else the legacy one when only it exists.

    Without either, the new path is returned, so a caller that checks for the
    file finds none.
    """
    cache_path = get_cache_path(project_root)
    legacy_cache_path = os.path.join(project_root, LEGACY_PROJECT_CACHE_FILENAME).replace("\\", "/")
    if not os.path.isfile(cache_path) and os.path.isfile(legacy_cache_path):
        return legacy_cache_path
    return cache_path


def migrate_legacy_cache(project_root: str) -> None:
    """Move settings left at the legacy place to the new one; the owner's cleanup of that place.

    Only the legacy file exists: it is moved. Both exist: the new one is the one
    every reader uses, so the legacy one is removed. The harness folder that
    held it is left alone. A failure leaves the files as they were, and readers
    still find whichever exists. Notes go to stderr, as stdout carries JSON.
    """
    legacy_cache_path = os.path.join(project_root, LEGACY_PROJECT_CACHE_FILENAME)
    if not os.path.isfile(legacy_cache_path):
        return

    cache_path = os.path.join(project_root, PROJECT_CACHE_FILENAME)
    try:
        if os.path.isfile(cache_path):
            os.remove(legacy_cache_path)
            print(f"Removed the legacy {LEGACY_PROJECT_CACHE_FILENAME}; {PROJECT_CACHE_FILENAME} is used",
                  file=sys.stderr)
        else:
            os.makedirs(os.path.dirname(cache_path), exist_ok=True)
            os.replace(legacy_cache_path, cache_path)
            print(f"Moved {LEGACY_PROJECT_CACHE_FILENAME} to {PROJECT_CACHE_FILENAME}", file=sys.stderr)
    except OSError as error:
        print(f"WARNING: could not move the legacy {LEGACY_PROJECT_CACHE_FILENAME}: {error}", file=sys.stderr)


def find_uplugins(project_root, max_results=50):
    """Recursively find .uplugin files under project_root."""
    pattern = os.path.join(project_root, "**", "*.uplugin")
    matches = glob.glob(pattern, recursive=True)
    matches = [m.replace("\\", "/") for m in matches]
    matches.sort()
    return matches[:max_results]


def _read_json(path):
    with open(path, "r", encoding="utf-8-sig") as f:
        return json.load(f)


def inspect_uplugin(uplugin_path):
    """Read a .uplugin file and derive plugin metadata + platform allow lists."""
    data = _read_json(uplugin_path)
    plugin_name = os.path.splitext(os.path.basename(uplugin_path))[0]
    friendly_name = data.get("FriendlyName") or plugin_name
    version_name = data.get("VersionName", "")
    can_contain_content = bool(data.get("CanContainContent", False))

    host_platforms = set()
    target_platforms = set()
    has_editor_module = False
    has_runtime_module = False
    any_platform_unrestricted = False

    for module in data.get("Modules", []) or []:
        module_type = module.get("Type", "Runtime")
        allow_list = module.get("PlatformAllowList") or module.get("WhitelistPlatforms") or []
        if not allow_list:
            any_platform_unrestricted = True

        if module_type in EDITOR_MODULE_TYPES:
            has_editor_module = True
            host_platforms.update(allow_list)
        if module_type in RUNTIME_MODULE_TYPES:
            has_runtime_module = True
            target_platforms.update(allow_list)
        if module_type not in EDITOR_MODULE_TYPES and module_type not in RUNTIME_MODULE_TYPES:
            target_platforms.update(allow_list)

    return {
        "plugin_name": plugin_name,
        "friendly_name": friendly_name,
        "version_name": version_name,
        "can_contain_content": can_contain_content,
        "has_editor_module": has_editor_module,
        "has_runtime_module": has_runtime_module,
        "any_platform_unrestricted": any_platform_unrestricted,
        "friendly_name_matches_plugin_name": friendly_name == plugin_name,
        "host_platforms": sorted(host_platforms),
        "target_platforms": sorted(target_platforms),
    }


def normalize_uplugin_path(project_root, uplugin_abs_path):
    """Return uplugin path relative to project_root (POSIX), falling back to the absolute form."""
    project_root = os.path.abspath(project_root).replace("\\", "/")
    uplugin_abs_path = os.path.abspath(uplugin_abs_path).replace("\\", "/")
    try:
        relative = os.path.relpath(uplugin_abs_path, project_root).replace("\\", "/")
    except ValueError:
        return uplugin_abs_path
    if relative.startswith(".."):
        return uplugin_abs_path
    return relative


def load_cache(project_root):
    migrate_legacy_cache(project_root)
    path = find_cache_path(project_root)
    if not os.path.exists(path):
        return None
    try:
        with open(path, "r", encoding="utf-8") as f:
            data = json.load(f) or {}
    except (OSError, json.JSONDecodeError):
        return None

    merged = default_project_cache()
    for key, default_value in merged.items():
        value = data.get(key)
        if isinstance(default_value, dict) and isinstance(value, dict):
            sub = dict(default_value)
            sub.update(value)
            merged[key] = sub
        elif value is not None:
            merged[key] = value
    return merged


def save_cache(project_root, cache):
    path = get_cache_path(project_root)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(cache, f, indent=2, ensure_ascii=False)
    migrate_legacy_cache(project_root)


def parse_numeric_version(version_str):
    """Parse '5.4' into (5, 4); return None for non-numeric like 'Github'."""
    if not isinstance(version_str, str):
        return None
    parts = version_str.split(".")
    if len(parts) != 2:
        return None
    try:
        return (int(parts[0]), int(parts[1]))
    except ValueError:
        return None


def _sort_versions(versions):
    """Sort a list of version strings: numeric by semver tuple first, then non-numeric alphabetically."""
    def sort_key(v):
        t = parse_numeric_version(v)
        if t is None:
            return (1, 0, 0, v)
        return (0, t[0], t[1], "")

    return sorted(set(versions), key=sort_key)


def check_engine_versions(project_root):
    """Check if installed engine versions exceed the project cache's engine_versions.

    Returns dict:
      {
        "cache_max": "5.8" | None,
        "installed_max": "5.10" | None,
        "missing_versions": ["5.9", "5.10"],
        "needs_update": true
      }
    Non-numeric versions (e.g. "Github") are ignored on both sides.
    """
    cache = load_cache(project_root)
    if cache is None:
        return {"error": "cache not found", "path": get_cache_path(project_root)}

    cache_versions = cache.get("engine_versions", []) or []
    cache_numeric = [(v, parse_numeric_version(v)) for v in cache_versions]
    cache_numeric = [(s, t) for (s, t) in cache_numeric if t is not None]
    cache_max_tuple = max((t for (_, t) in cache_numeric), default=None)

    global_cache = engine_discovery.load_global_cache()
    installations = (global_cache or {}).get("engine_installations", {}) or {}
    installed_numeric = [(v, parse_numeric_version(v)) for v in installations.keys()]
    installed_numeric = [(s, t) for (s, t) in installed_numeric if t is not None]
    installed_max_tuple = max((t for (_, t) in installed_numeric), default=None)

    def to_str(t):
        return f"{t[0]}.{t[1]}" if t is not None else None

    result = {
        "cache_max": to_str(cache_max_tuple),
        "installed_max": to_str(installed_max_tuple),
        "missing_versions": [],
        "needs_update": False,
    }

    if cache_max_tuple is None or installed_max_tuple is None:
        return result

    if installed_max_tuple > cache_max_tuple:
        missing = [s for (s, t) in installed_numeric if t > cache_max_tuple]
        result["missing_versions"] = _sort_versions(missing)
        result["needs_update"] = True

    return result


def resolve_upload_paths(project_root):
    """Compute the list of expected zip files for upload, based on cache contents.

    Returns dict:
      {
        "plugin_name": "<display>",
        "packaged_dir": "<abs path>",
        "files": ["<abs zip path>", ...]
      }
    """
    cache = load_cache(project_root)
    if cache is None:
        return {"error": "cache not found", "path": get_cache_path(project_root)}

    uplugin_path = cache.get("uplugin_path", "")
    if not uplugin_path:
        return {"error": "uplugin_path is not set in cache"}
    if not os.path.isabs(uplugin_path):
        uplugin_path = os.path.join(project_root, uplugin_path)
    uplugin_path = uplugin_path.replace("\\", "/")

    # Imported lazily to avoid hard dependency when callers only need other functions.
    from package_helpers import (
        get_destination_directory_name,
        get_packaged_plugin_directory,
    )

    info = inspect_uplugin(uplugin_path)
    misc = cache.get("misc", {})
    zip_options = cache.get("zip_options", {})
    use_friendly = misc.get("use_friendly_name", True)
    packaged_dir = get_packaged_plugin_directory(uplugin_path, use_friendly)
    destination = get_destination_directory_name(uplugin_path, use_friendly)
    display = info["friendly_name"] if use_friendly else info["plugin_name"]

    output_single = zip_options.get("output_all_zip_files_to_single_folder", False)
    append_engine = zip_options.get("append_engine_version_to_zip_file_name", True)

    paths = []
    for version in cache.get("engine_versions", []) or []:
        fname_display = destination if output_single else display
        separator = "_" if output_single else ""
        engine_suffix = f"-UE{version}" if append_engine else ""
        fname = f"{fname_display}{separator}{info['version_name']}{engine_suffix}.zip"
        folder = os.path.join(packaged_dir, f"{destination}_{version}")
        paths.append(os.path.join(folder, fname).replace("\\", "/"))

    return {
        "plugin_name": display,
        "packaged_dir": packaged_dir,
        "files": paths,
    }


def add_engine_versions(project_root, new_versions):
    """Add new engine versions to the cache (dedupe + semver sort).

    Returns dict:
      { "ok": True, "engine_versions": [...], "added": [...] }
    """
    cache = load_cache(project_root)
    if cache is None:
        return {"error": "cache not found", "path": get_cache_path(project_root)}

    existing = list(cache.get("engine_versions", []) or [])
    existing_set = set(existing)
    added = []
    for v in new_versions:
        v = (v or "").strip()
        if not v:
            continue
        if v not in existing_set:
            existing.append(v)
            existing_set.add(v)
            added.append(v)

    cache["engine_versions"] = _sort_versions(existing)
    save_cache(project_root, cache)
    return {
        "ok": True,
        "engine_versions": cache["engine_versions"],
        "added": _sort_versions(added),
    }


def main():
    parser = argparse.ArgumentParser(description="Project cache helpers for unreal-plugin-release.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_find = sub.add_parser("find-uplugins", help="Find .uplugin files under a project root.")
    p_find.add_argument("project_root", nargs="?", default=".")

    p_inspect = sub.add_parser("inspect", help="Inspect a .uplugin file.")
    p_inspect.add_argument("uplugin_path")

    p_load = sub.add_parser("load", help="Load and print the project cache.")
    p_load.add_argument("project_root", nargs="?", default=".")

    sub.add_parser("default-cache", help="Print the default project cache template.")

    p_check = sub.add_parser(
        "check-engine-versions",
        help="Check whether installed engine versions exceed the cached engine_versions.",
    )
    p_check.add_argument("project_root", nargs="?", default=".")

    p_add = sub.add_parser(
        "add-engine-versions",
        help="Add new engine versions to the cached engine_versions list.",
    )
    p_add.add_argument("project_root", nargs="?", default=".")
    p_add.add_argument(
        "--versions",
        required=True,
        help="Comma-separated engine versions to add (e.g. '5.9,5.10').",
    )

    p_resolve = sub.add_parser(
        "resolve-upload-paths",
        help="Compute the list of expected zip files for upload.",
    )
    p_resolve.add_argument("project_root", nargs="?", default=".")

    p_norm = sub.add_parser(
        "normalize-uplugin-path",
        help="Normalize a .uplugin path to be relative to the project root.",
    )
    p_norm.add_argument("project_root")
    p_norm.add_argument("uplugin_abs_path")

    args = parser.parse_args()

    if args.command == "find-uplugins":
        root = os.path.abspath(args.project_root)
        result = find_uplugins(root)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        return

    if args.command == "inspect":
        info = inspect_uplugin(args.uplugin_path)
        print(json.dumps(info, indent=2, ensure_ascii=False))
        return

    if args.command == "load":
        root = os.path.abspath(args.project_root)
        cache = load_cache(root)
        if cache is None:
            print(json.dumps({"error": "cache not found", "path": get_cache_path(root)}, indent=2))
            sys.exit(1)
        print(json.dumps(cache, indent=2, ensure_ascii=False))
        return

    if args.command == "default-cache":
        print(json.dumps(default_project_cache(), indent=2, ensure_ascii=False))
        return

    if args.command == "check-engine-versions":
        root = os.path.abspath(args.project_root)
        result = check_engine_versions(root)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if "error" in result:
            sys.exit(1)
        return

    if args.command == "add-engine-versions":
        root = os.path.abspath(args.project_root)
        versions = [v for v in (args.versions or "").split(",") if v.strip()]
        result = add_engine_versions(root, versions)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if "error" in result:
            sys.exit(1)
        return

    if args.command == "resolve-upload-paths":
        root = os.path.abspath(args.project_root)
        result = resolve_upload_paths(root)
        print(json.dumps(result, indent=2, ensure_ascii=False))
        if "error" in result:
            sys.exit(1)
        return

    if args.command == "normalize-uplugin-path":
        relative = normalize_uplugin_path(args.project_root, args.uplugin_abs_path)
        print(relative)
        return


if __name__ == "__main__":
    main()
