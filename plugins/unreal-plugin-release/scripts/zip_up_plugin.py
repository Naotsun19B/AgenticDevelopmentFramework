"""
Stage a built plugin folder and run RunUAT ZipUtils to create a release zip.

Mirrors the behavior of PluginBuilder's FZipUpPluginTask:
1. Copy the built plugin to a temp directory.
2. Optionally copy Config/ from the source plugin into the temp directory.
3. Optionally restore the original .uplugin file (keep_uplugin_properties).
4. Delete Intermediate/, and conditionally Binaries/ and Content/, and every Python
   bytecode cache (__pycache__/, *.pyc, *.pyo) from the staged copy.
5. Compute the zip file path and run RunUAT ZipUtils to compress.

Usage:
  python zip_up_plugin.py --engine-version 5.4 [--project-root .]
"""

import argparse
import json
import os
import shutil
import subprocess
import sys
from typing import Final

sys.path.insert(0, os.path.dirname(__file__))
from engine_discovery import get_uat_for_version  # noqa: E402
from package_helpers import (  # noqa: E402
    get_built_plugin_directory,
    get_destination_directory_name,
    get_packaged_plugin_directory,
    get_zip_temp_directory,
)
from plugin_cache import inspect_uplugin, load_cache  # noqa: E402


def reset_directory(path):
    if os.path.exists(path):
        shutil.rmtree(path, ignore_errors=True)
    os.makedirs(path, exist_ok=True)


def copy_tree(src, dst):
    if not os.path.exists(src):
        return False
    shutil.copytree(src, dst, dirs_exist_ok=True)
    return True


def delete_directory(path):
    if os.path.exists(path):
        shutil.rmtree(path, ignore_errors=True)


PYTHON_CACHE_DIRECTORY = "__pycache__"
PYTHON_CACHE_EXTENSIONS = (".pyc", ".pyo")


def remove_python_caches(stage_directory):
    """Delete Python bytecode caches from the staged copy and return how many entries went.

    A plugin that ships Python scripts picks up __pycache__/ wherever the editor or a test ran
    them. Git ignores those, but the staged copy is taken from the working tree, so without this
    they end up in the zip - generated files whose names (cpython-311.pyc) also break Fab's
    alphanumeric-and-underscore naming rule. Only the staged copy is touched.
    """
    removed = 0
    for current, directories, files in os.walk(stage_directory, topdown=True):
        if PYTHON_CACHE_DIRECTORY in directories:
            shutil.rmtree(os.path.join(current, PYTHON_CACHE_DIRECTORY), ignore_errors=True)
            directories.remove(PYTHON_CACHE_DIRECTORY)
            removed += 1
        for name in files:
            if name.lower().endswith(PYTHON_CACHE_EXTENSIONS):
                os.remove(os.path.join(current, name))
                removed += 1
    return removed


def copy_plugin_config(original_uplugin_path, built_directory):
    """Copy the source plugin's Config/ folder into the UAT output so it gets zipped."""
    src_config = os.path.join(os.path.dirname(original_uplugin_path), "Config")
    dst_config = os.path.join(built_directory, "Config")
    if not os.path.exists(src_config):
        return True
    try:
        shutil.copytree(src_config, dst_config, dirs_exist_ok=True)
    except OSError as error:
        print(f"WARNING: failed to copy Config folder: {error}", file=sys.stderr)
        return False
    return True


# Back-compat alias (deprecated): prefer copy_plugin_config.
copy_plugin_filter = copy_plugin_config


# Arrays of named entries that UAT rewrites entry by entry. UAT re-serialises each entry from its
# own descriptor and drops fields it writes only conditionally (e.g. "Optional" on plugin
# references), so a top-level key merge alone leaves those fields lost.
UPLUGIN_NAMED_ENTRY_ARRAYS: Final = ("Plugins", "Modules")


def merge_uplugin_descriptors(original: dict, built: dict) -> int:
    """Add fields of the original descriptor that the UAT-built descriptor lacks.

    Values UAT wrote (EngineVersion, Installed, ...) win; only missing keys are restored. For the
    named-entry arrays the same rule is applied per entry, matched by "Name". Returns the number of
    restored fields.
    """
    restored_count = 0
    for key, value in original.items():
        if key not in built:
            built[key] = value
            restored_count += 1

    for array_key in UPLUGIN_NAMED_ENTRY_ARRAYS:
        original_entries = original.get(array_key)
        built_entries = built.get(array_key)
        if not isinstance(original_entries, list) or not isinstance(built_entries, list):
            continue

        built_entries_by_name = {
            entry.get("Name"): entry
            for entry in built_entries
            if isinstance(entry, dict) and entry.get("Name") is not None
        }
        for original_entry in original_entries:
            if not isinstance(original_entry, dict):
                continue
            built_entry = built_entries_by_name.get(original_entry.get("Name"))
            if built_entry is None:
                continue
            for field_name, field_value in original_entry.items():
                if field_name not in built_entry:
                    built_entry[field_name] = field_value
                    restored_count += 1
    return restored_count


def copy_uplugin_properties(original_uplugin_path: str, built_directory: str) -> bool:
    """Merge original uplugin properties into the UAT-built uplugin.

    Keys present in the original but absent in the built file are added to the
    built file so that UAT-generated fields (e.g. EngineVersion) are preserved
    while custom properties (e.g. Description, MarketplaceURL) are restored.
    Entries of "Plugins" and "Modules" are merged the same way, entry by entry.
    """
    dst = os.path.join(built_directory, os.path.basename(original_uplugin_path))
    if not os.path.exists(original_uplugin_path) or not os.path.exists(dst):
        return False
    try:
        # A .uplugin saved by Visual Studio or the editor often starts with a UTF-8 BOM, which
        # json.load rejects under plain "utf-8"; that made the whole merge fail silently.
        with open(original_uplugin_path, encoding="utf-8-sig") as file:
            original = json.load(file)
        with open(dst, encoding="utf-8-sig") as file:
            built = json.load(file)
    except (OSError, json.JSONDecodeError) as error:
        print(f"ERROR: failed to read uplugin for merging: {error}", file=sys.stderr)
        return False
    restored_count = merge_uplugin_descriptors(original, built)
    print(f"[Stage] restored {restored_count} uplugin field(s) from the source descriptor")
    try:
        with open(dst, "w", encoding="utf-8") as file:
            json.dump(built, file, indent="\t", ensure_ascii=False)
            file.write("\n")
    except OSError as error:
        print(f"WARNING: failed to write merged uplugin: {error}", file=sys.stderr)
        return False
    return True


def compute_zip_path(
    packaged_dir,
    destination_dir_name,
    plugin_display_name,
    version_name,
    engine_version,
    zip_options,
):
    output_to_single = zip_options.get("output_all_zip_files_to_single_folder", False)
    append_engine_version = zip_options.get("append_engine_version_to_zip_file_name", True)

    display = destination_dir_name if output_to_single else plugin_display_name
    separator = "_" if output_to_single else ""
    engine_suffix = f"-UE{engine_version}" if append_engine_version else ""

    zip_filename = f"{display}{separator}{version_name}{engine_suffix}.zip"

    # Always place the zip under <PluginName>_<EngineVersion>/ regardless of
    # zip_options flags. This keeps per-engine outputs cleanly separated and
    # makes the final path deterministic for downstream upload / cleanup steps.
    zip_directory = os.path.join(packaged_dir, f"{destination_dir_name}_{engine_version}")
    os.makedirs(zip_directory, exist_ok=True)

    return os.path.join(zip_directory, zip_filename).replace("\\", "/")


def main():
    parser = argparse.ArgumentParser(description="Zip up a built UE plugin via RunUAT ZipUtils.")
    parser.add_argument("--engine-version", required=True)
    parser.add_argument("--project-root", default=".")
    parser.add_argument("--print-zip-path", action="store_true", help="Print the resulting zip path as JSON on success.")
    args = parser.parse_args()

    project_root = os.path.abspath(args.project_root)
    cache = load_cache(project_root)
    if cache is None:
        print("ERROR: project cache not found. Run the setup skill of unreal-plugin-release first.", file=sys.stderr)
        sys.exit(2)

    uplugin_path = cache.get("uplugin_path", "")
    if not os.path.isabs(uplugin_path):
        uplugin_path = os.path.join(project_root, uplugin_path)
    uplugin_path = uplugin_path.replace("\\", "/")
    if not os.path.exists(uplugin_path):
        print(f"ERROR: uplugin not found: {uplugin_path}", file=sys.stderr)
        sys.exit(2)

    uat_path = get_uat_for_version(args.engine_version)
    if not uat_path:
        print(
            f"ERROR: RunUAT.bat for engine {args.engine_version} not found.",
            file=sys.stderr,
        )
        sys.exit(2)

    info = inspect_uplugin(uplugin_path)
    misc = cache.get("misc", {})
    zip_options = cache.get("zip_options", {})
    use_friendly_name = misc.get("use_friendly_name", True)

    built_directory = get_built_plugin_directory(uplugin_path, use_friendly_name, args.engine_version)
    if not os.path.exists(built_directory):
        print(
            f"ERROR: built plugin directory not found: {built_directory}. Run build first.",
            file=sys.stderr,
        )
        sys.exit(2)

    if zip_options.get("keep_uplugin_properties"):
        # Zipping on after a failed merge ships a descriptor without the restored fields
        # (e.g. every "Optional" plugin becomes required), so stop instead of warning.
        if not copy_uplugin_properties(uplugin_path, built_directory):
            print("ERROR: failed to restore original uplugin properties; not zipping.", file=sys.stderr)
            sys.exit(1)

    copy_plugin_config(uplugin_path, built_directory)

    plugin_display_name = info["friendly_name"] if use_friendly_name else info["plugin_name"]
    destination_dir_name = get_destination_directory_name(uplugin_path, use_friendly_name)

    temp_root = get_zip_temp_directory(uplugin_path, use_friendly_name, args.engine_version)
    reset_directory(temp_root)
    stage_directory = os.path.join(temp_root, plugin_display_name).replace("\\", "/")
    copy_tree(built_directory, stage_directory)

    directories_to_delete = ["Intermediate"]
    if not zip_options.get("keep_binaries_folder", False):
        directories_to_delete.append("Binaries")
    if not zip_options.get("can_plugin_contain_content", False):
        directories_to_delete.append("Content")
    for name in directories_to_delete:
        delete_directory(os.path.join(stage_directory, name))

    removed_caches = remove_python_caches(stage_directory)
    print(f"[Stage] removed {removed_caches} Python cache entr{'y' if removed_caches == 1 else 'ies'} "
          f"(__pycache__/, *.pyc, *.pyo)")

    packaged_directory = get_packaged_plugin_directory(uplugin_path, use_friendly_name)
    zip_path = compute_zip_path(
        packaged_directory,
        destination_dir_name,
        plugin_display_name,
        info["version_name"],
        args.engine_version,
        zip_options,
    )

    if os.path.exists(zip_path):
        os.remove(zip_path)

    compression_level = max(0, min(9, int(zip_options.get("compression_level", 5))))
    uat_arguments = [
        "ZipUtils",
        f'-archive="{zip_path}"',
        f'-add="{temp_root}"',
        f"-compression={compression_level}",
    ]

    print("=" * 100)
    print(f"[Zip] {zip_path}")
    print(f"[Stage] {temp_root}")
    if not zip_options.get("append_engine_version_to_zip_file_name", True):
        print(
            "WARNING: append_engine_version_to_zip_file_name is disabled. "
            "Fab/Marketplace submissions may require the -UE<version> suffix on the zip filename.",
            file=sys.stderr,
        )
    print("-" * 100)

    # See build_plugin.py for why this Remove-Item is needed: older engines
    # (e.g. 4.27) resolve AutomationTool.exe via cmd.exe's implicit
    # current-directory search, which NoDefaultCurrentDirectoryInExePath
    # disables. PowerShell re-populates that var from the Machine scope
    # regardless of the subprocess env, so it must be cleared inside the
    # PowerShell session itself.
    ps_command = (
        "Remove-Item Env:NoDefaultCurrentDirectoryInExePath -ErrorAction SilentlyContinue; "
        "& '" + uat_path + "' " + " ".join(uat_arguments) + "; exit $LASTEXITCODE"
    )
    print(f"[UAT] {ps_command}")
    print("-" * 100)

    try:
        result = subprocess.run(["powershell", "-Command", ps_command])
    finally:
        # Always clean staging dir, even on subprocess failure.
        delete_directory(temp_root)

    if result.returncode != 0:
        sys.exit(result.returncode)

    if args.print_zip_path:
        print(json.dumps({"zip_path": zip_path}, ensure_ascii=False))


if __name__ == "__main__":
    main()
