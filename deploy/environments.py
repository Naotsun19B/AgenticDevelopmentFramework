"""Load the sources of the development environments and build what is deployed from them.

An environment is an agentic development environment or an editor that shows
what the packs produce. Its sources live under ``environments/<environment>/``
and may depend on the packs, never the other way round.

A plugin of an environment does not hold a copy of the code it shares with a
pack. It declares in ``imports.json`` what it takes from where, and the deploy
copies those files in when it generates the plugin (see ``imports.py``).
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from imports import ENVIRONMENT_ORIGINS, PluginImport, files_below, import_problems, imported_files, load_imports
from packs import ENVIRONMENTS_DIRECTORY, IMPORTS_FILE, read_json
from validators import SEVERITY_ERROR, Finding

# Name of the Paseo environment.
PASEO_ENVIRONMENT: Final = "paseo"

# Name of the VS Code environment.
VSCODE_ENVIRONMENT: Final = "vscode"

# Every environment the tool can deploy to.
SUPPORTED_ENVIRONMENTS: Final = (PASEO_ENVIRONMENT, VSCODE_ENVIRONMENT)

# Folder of the Paseo plugin sources, relative to the repository root.
PASEO_PLUGINS_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{PASEO_ENVIRONMENT}/plugins"

# Manifest every Paseo plugin has.
PASEO_MANIFEST_FILE: Final = "paseo-plugin.json"

# File with which a Paseo plugin declares its dependencies and its checks.
PACKAGE_FILE: Final = "package.json"

# Length of the content hash that identifies a generated plugin.
_CONTENT_HASH_LENGTH: Final = 12


@dataclass(frozen=True)
class PaseoPlugin:
    """One Paseo plugin as its sources describe it."""

    # Folder name under the Paseo plugin sources.
    folder_name: str

    # The ID Paseo knows the plugin by, from its manifest.
    plugin_id: str

    # Absolute folder of the plugin's sources.
    directory: Path

    # What the plugin takes from elsewhere, in the order it is copied in.
    imports: tuple[PluginImport, ...]


def load_paseo_plugins(repository_root: Path) -> tuple[PaseoPlugin, ...]:
    """Load every Paseo plugin of the repository, in the order of their folder names."""
    plugins_directory = repository_root / PASEO_PLUGINS_SOURCE
    if not plugins_directory.is_dir():
        return ()

    plugins: list[PaseoPlugin] = []
    for plugin_directory in sorted(entry for entry in plugins_directory.iterdir() if entry.is_dir()):
        manifest_path = plugin_directory / PASEO_MANIFEST_FILE
        manifest = (read_json(manifest_path) if manifest_path.is_file() else {})
        declared_id = manifest.get("id", "")
        plugins.append(
            PaseoPlugin(
                folder_name=plugin_directory.name,
                plugin_id=(declared_id if isinstance(declared_id, str) else ""),
                directory=plugin_directory,
                imports=load_imports(plugin_directory / IMPORTS_FILE),
            )
        )

    return tuple(plugins)


def validate_paseo_plugins(repository_root: Path, plugins: tuple[PaseoPlugin, ...]) -> list[Finding]:
    """Return what is wrong with the Paseo plugin sources, one finding each."""
    findings: list[Finding] = []
    for plugin in plugins:
        location = f"{PASEO_PLUGINS_SOURCE}/{plugin.folder_name}"
        if plugin.plugin_id != plugin.folder_name:
            manifest_location = f"{location}/{PASEO_MANIFEST_FILE}"
            findings.append(
                source_error(manifest_location, "the manifest must carry an 'id' equal to the folder name")
            )

        if not (plugin.directory / PACKAGE_FILE).is_file():
            findings.append(source_error(f"{location}/{PACKAGE_FILE}", "the plugin has no package file"))

        findings.extend(
            validate_imports(repository_root, PASEO_ENVIRONMENT, plugin.imports, f"{location}/{IMPORTS_FILE}")
        )

    return findings


def paseo_plugin_files(
    repository_root: Path,
    plugin: PaseoPlugin,
    assets_directory: Path | None = None,
) -> dict[str, bytes]:
    """Return the content of every file of a generated Paseo plugin, keyed by its path in the plugin."""
    return generated_files(repository_root, PASEO_ENVIRONMENT, plugin.directory, plugin.imports, assets_directory)


def generated_files(
    repository_root: Path,
    environment: str,
    source_directory: Path,
    plugin_imports: tuple[PluginImport, ...],
    assets_directory: Path | None,
) -> dict[str, bytes]:
    """Return the content of every file of a generated plugin: its own sources, then what it imports.

    Without a folder of local assets, or without the asset in it, a local import adds nothing.
    """
    files: dict[str, bytes] = {}
    for relative_path, file_path in files_below(source_directory).items():
        if relative_path != IMPORTS_FILE:
            files[relative_path] = file_path.read_bytes()

    files.update(imported_files(repository_root, environment, plugin_imports, assets_directory))
    return files


def content_identity(files: dict[str, bytes]) -> str:
    """Return a short hash that changes whenever a path or the content of a file changes."""
    digest = hashlib.sha256()
    for relative_path in sorted(files):
        digest.update(relative_path.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256(files[relative_path]).digest())

    return digest.hexdigest()[:_CONTENT_HASH_LENGTH]


def validate_imports(
    repository_root: Path,
    environment: str,
    plugin_imports: tuple[PluginImport, ...],
    location: str,
) -> list[Finding]:
    """Return what is wrong with the imports of one plugin of an environment, one finding each."""
    return [
        source_error(location, problem)
        for problem in import_problems(repository_root, environment, plugin_imports, ENVIRONMENT_ORIGINS)
    ]


def source_error(location: str, message: str) -> Finding:
    """Return a finding that blocks the deploy."""
    return Finding(severity=SEVERITY_ERROR, location=location, message=message)
