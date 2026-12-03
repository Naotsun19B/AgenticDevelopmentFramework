"""
Common helpers shared across build_plugin.py, zip_up_plugin.py and onedrive_upload.py.
"""

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))
from engine_discovery import load_global_cache  # noqa: E402
from plugin_cache import inspect_uplugin  # noqa: E402


def get_work_directory():
    """Return the configured work directory, raising RuntimeError when missing."""
    cache = load_global_cache()
    work_dir = cache.get("work_directory", "")
    if not work_dir:
        raise RuntimeError(
            "Global work_directory is not configured. Run the init skill of unreal-plugin-release first."
        )
    os.makedirs(work_dir, exist_ok=True)
    return work_dir.replace("\\", "/")


def get_destination_directory_name(uplugin_path, use_friendly_name):
    """Return the per-plugin folder name (FriendlyName or PluginName)."""
    info = inspect_uplugin(uplugin_path)
    if use_friendly_name and info["friendly_name"]:
        return info["friendly_name"]
    return info["plugin_name"]


def get_built_plugin_directory(uplugin_path, use_friendly_name, engine_version):
    work_dir = get_work_directory()
    folder = get_destination_directory_name(uplugin_path, use_friendly_name)
    return os.path.join(work_dir, folder, "PrebuiltPlugins", engine_version).replace("\\", "/")


def get_packaged_plugin_directory(uplugin_path, use_friendly_name):
    work_dir = get_work_directory()
    folder = get_destination_directory_name(uplugin_path, use_friendly_name)
    return os.path.join(work_dir, folder, "PackagedPlugins").replace("\\", "/")


def get_zip_temp_directory(uplugin_path, use_friendly_name, engine_version):
    """Return a working directory used to stage files before zipping."""
    base = os.environ.get("TEMP") or os.environ.get("TMP") or "/tmp"
    folder = get_destination_directory_name(uplugin_path, use_friendly_name)
    return os.path.join(base, "ue-plugin-release", folder, engine_version).replace("\\", "/")
