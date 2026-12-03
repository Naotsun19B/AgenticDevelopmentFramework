"""
Delete plugin output folders under the global work directory after a successful upload.

Reads .agents/unreal-plugin-release/ue-plugin-cache.json to determine which plugin folder to clean up.
By default, the entire <work_dir>/<plugin_folder>/ directory is removed (which
holds both PrebuiltPlugins/ and PackagedPlugins/). When --engine-versions is
supplied, only those per-engine subdirectories are removed, and the parent
plugin folder is removed only when it becomes empty.

Usage:
  python cleanup_built_plugins.py --project-root .
  python cleanup_built_plugins.py --project-root . --engine-versions 5.4 5.5
"""

import argparse
import json
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(__file__))
from package_helpers import (  # noqa: E402
    get_built_plugin_directory,
    get_destination_directory_name,
    get_packaged_plugin_directory,
    get_work_directory,
)
from plugin_cache import load_cache  # noqa: E402


def delete_directory(path):
    if os.path.exists(path):
        shutil.rmtree(path, ignore_errors=True)
        return not os.path.exists(path)
    return False


def remove_if_empty(path):
    if os.path.isdir(path) and not os.listdir(path):
        try:
            os.rmdir(path)
            return True
        except OSError:
            return False
    return False


def cleanup_wholesale(plugin_folder, report):
    """Remove the entire <work_dir>/<plugin_folder>/ in one shot."""
    if delete_directory(plugin_folder):
        report["deleted"].append(plugin_folder)
    else:
        report["skipped"].append(plugin_folder)


def cleanup_per_version(uplugin_path, use_friendly, plugin_folder, folder_name, engine_versions, report):
    """Remove only the specified per-engine subdirectories, then collapse empty parents."""
    packaged_dir = get_packaged_plugin_directory(uplugin_path, use_friendly)
    for version in engine_versions:
        built_dir = get_built_plugin_directory(uplugin_path, use_friendly, version)
        if delete_directory(built_dir):
            report["deleted"].append(built_dir)
        else:
            report["skipped"].append(built_dir)

        zip_folder = os.path.join(packaged_dir, f"{folder_name}_{version}").replace("\\", "/")
        if delete_directory(zip_folder):
            report["deleted"].append(zip_folder)
        else:
            report["skipped"].append(zip_folder)

    for empty_candidate in (
        os.path.join(plugin_folder, "PrebuiltPlugins").replace("\\", "/"),
        packaged_dir,
        plugin_folder,
    ):
        if remove_if_empty(empty_candidate):
            report["deleted"].append(empty_candidate)


def main():
    parser = argparse.ArgumentParser(description="Clean up plugin output under the work directory after upload.")
    parser.add_argument("--project-root", default=".")
    parser.add_argument(
        "--engine-versions",
        nargs="+",
        default=None,
        help="Subset of engine versions to clean (default: remove the entire plugin folder under the work directory).",
    )
    args = parser.parse_args()

    project_root = os.path.abspath(args.project_root)
    cache = load_cache(project_root)
    if cache is None:
        print("ERROR: project cache not found.", file=sys.stderr)
        sys.exit(2)

    uplugin_path = cache.get("uplugin_path", "")
    if not uplugin_path:
        print("ERROR: uplugin_path is not set in the project cache.", file=sys.stderr)
        sys.exit(2)
    if not os.path.isabs(uplugin_path):
        uplugin_path = os.path.join(project_root, uplugin_path)
    uplugin_path = uplugin_path.replace("\\", "/")

    misc = cache.get("misc", {})
    use_friendly = misc.get("use_friendly_name", True)
    work_dir = get_work_directory()
    folder_name = get_destination_directory_name(uplugin_path, use_friendly)
    plugin_folder = os.path.join(work_dir, folder_name).replace("\\", "/")

    report = {"deleted": [], "skipped": []}

    if args.engine_versions is None:
        cleanup_wholesale(plugin_folder, report)
    else:
        cleanup_per_version(
            uplugin_path, use_friendly, plugin_folder, folder_name, args.engine_versions, report
        )

    print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
