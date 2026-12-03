"""Load the sources of the development environments and build what is deployed from them.

An environment is an agentic development environment or an editor that shows
what the packs produce. Its sources live under ``environments/<environment>/``
and may depend on the packs, never the other way round.

A plugin of an environment does not hold a copy of the code it shares with a
pack. It declares in ``imports.json`` what it takes from where, and the deploy
copies those files in when it generates the plugin:

    {"imports": [{"to": "server/vendored-modules/parser.js", "from": "pack:workflow/scripts/parser.js"}]}

The part before the colon names the origin: ``pack`` is the folder of the
packs, ``shared`` is the environment's own folder of code several of its
plugins use, ``harness`` is the folder of the harness layers, for code that
talks to one harness, and ``local`` is the folder of the user data area in
which the user keeps files that are built in but must not be part of the
repository. A source is a file or a folder. Later entries win, so a single
file can be laid over a folder taken from elsewhere. A ``local`` source that
is not there is left out, and the plugin has to work without it.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Final

from packs import ENVIRONMENTS_DIRECTORY, PACKS_DIRECTORY, RepositoryError, read_json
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

# File in which a plugin declares what it takes from elsewhere.
IMPORTS_FILE: Final = "imports.json"

# Folder name every import destination must contain, so that copies are never mistaken for sources.
IMPORTED_DIRECTORY: Final = "vendored-modules"

# Origin of an import that is taken from the packs.
_ORIGIN_PACK: Final = "pack"

# Origin of an import that is taken from the code several plugins of the same environment use.
_ORIGIN_SHARED: Final = "shared"

# Origin of an import that is taken from the harness layers.
_ORIGIN_HARNESS: Final = "harness"

# Origin of an import that is taken from the files the user keeps on this machine.
ORIGIN_LOCAL: Final = "local"

# Every import origin.
_ORIGINS: Final = (_ORIGIN_PACK, _ORIGIN_SHARED, _ORIGIN_HARNESS, ORIGIN_LOCAL)

# Folder of the harness layers, relative to the repository root.
_HARNESSES_DIRECTORY: Final = "harnesses"

# Folder of the code several plugins of an environment use, relative to the environment's folder.
_SHARED_DIRECTORY: Final = "shared"

# Folders that never belong to a plugin's sources: installed dependencies, copies, caches.
_IGNORED_DIRECTORIES: Final = ("node_modules", IMPORTED_DIRECTORY, "__pycache__")

# Length of the content hash that identifies a generated plugin.
_CONTENT_HASH_LENGTH: Final = 12


@dataclass(frozen=True)
class PluginImport:
    """One file or folder a plugin takes from elsewhere in the repository."""

    # Where the copy goes, relative to the plugin folder, with forward slashes.
    destination: str

    # Kind of place the source lies in, one of the keys of the origin table.
    origin: str

    # Path of the source relative to the origin's folder, with forward slashes.
    source_path: str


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
    for relative_path, file_path in _files_below(source_directory).items():
        if relative_path != IMPORTS_FILE:
            files[relative_path] = file_path.read_bytes()

    for plugin_import in plugin_imports:
        source = import_source(repository_root, environment, plugin_import, assets_directory)
        if source is None:
            continue

        if source.is_file():
            files[plugin_import.destination] = source.read_bytes()
            continue

        for relative_path, file_path in _files_below(source).items():
            files[f"{plugin_import.destination}/{relative_path}"] = file_path.read_bytes()

    return files


def content_identity(files: dict[str, bytes]) -> str:
    """Return a short hash that changes whenever a path or the content of a file changes."""
    digest = hashlib.sha256()
    for relative_path in sorted(files):
        digest.update(relative_path.encode("utf-8"))
        digest.update(b"\0")
        digest.update(hashlib.sha256(files[relative_path]).digest())

    return digest.hexdigest()[:_CONTENT_HASH_LENGTH]


def import_source(
    repository_root: Path,
    environment: str,
    plugin_import: PluginImport,
    assets_directory: Path | None,
) -> Path | None:
    """Return the absolute path an import is copied from, or None for a local import without an assets folder."""
    if plugin_import.origin == ORIGIN_LOCAL:
        return (None if assets_directory is None else assets_directory / plugin_import.source_path)

    origin_directories = {
        _ORIGIN_PACK: PACKS_DIRECTORY,
        _ORIGIN_SHARED: f"{ENVIRONMENTS_DIRECTORY}/{environment}/{_SHARED_DIRECTORY}",
        _ORIGIN_HARNESS: _HARNESSES_DIRECTORY,
    }
    return repository_root / origin_directories[plugin_import.origin] / plugin_import.source_path


def missing_local_imports(
    plugin_imports: tuple[PluginImport, ...],
    assets_directory: Path,
) -> tuple[Path, ...]:
    """Return the local assets a plugin asks for that are not on this machine."""
    return tuple(
        assets_directory / plugin_import.source_path
        for plugin_import in plugin_imports
        if plugin_import.origin == ORIGIN_LOCAL and not (assets_directory / plugin_import.source_path).exists()
    )


def validate_imports(
    repository_root: Path,
    environment: str,
    plugin_imports: tuple[PluginImport, ...],
    location: str,
) -> list[Finding]:
    """Return what is wrong with the imports of one plugin, one finding each."""
    findings: list[Finding] = []
    for plugin_import in plugin_imports:
        findings.extend(_validate_import(repository_root, environment, plugin_import, location))

    return findings


def load_imports(imports_path: Path) -> tuple[PluginImport, ...]:
    """Load the imports a plugin declares, or none when it has no import file."""
    if not imports_path.is_file():
        return ()

    declared_imports = read_json(imports_path).get("imports", [])
    if not isinstance(declared_imports, list):
        raise RepositoryError(f"{imports_path}: 'imports' must be a list")

    plugin_imports: list[PluginImport] = []
    for declared_import in declared_imports:
        destination = (declared_import.get("to") if isinstance(declared_import, dict) else None)
        source = (declared_import.get("from") if isinstance(declared_import, dict) else None)
        if not isinstance(destination, str) or not isinstance(source, str) or ":" not in source:
            raise RepositoryError(f"{imports_path}: every import needs 'to' and 'from' (\"<origin>:<path>\")")

        origin, _separator, source_path = source.partition(":")
        plugin_imports.append(PluginImport(destination=destination, origin=origin, source_path=source_path))

    return tuple(plugin_imports)


def _validate_import(
    repository_root: Path,
    environment: str,
    plugin_import: PluginImport,
    location: str,
) -> list[Finding]:
    """Return what is wrong with one import of a plugin.

    Whether a local asset exists is a matter of the machine, not of the sources, so it is not checked here.
    """
    label = f"'{plugin_import.origin}:{plugin_import.source_path}'"
    if plugin_import.origin not in _ORIGINS:
        known_origins = ", ".join(sorted(_ORIGINS))
        return [source_error(location, f"{label}: the origin must be one of {known_origins}")]

    findings: list[Finding] = []
    source = import_source(repository_root, environment, plugin_import, None)
    if not _is_plain_relative_path(plugin_import.source_path):
        findings.append(source_error(location, f"{label}: the source must be a relative path without '..'"))
    elif source is not None and not source.exists():
        findings.append(source_error(location, f"{label}: the source does not exist"))

    destination_parts = PurePosixPath(plugin_import.destination).parts
    if not _is_plain_relative_path(plugin_import.destination) or IMPORTED_DIRECTORY not in destination_parts[:-1]:
        findings.append(
            source_error(
                location,
                f"'{plugin_import.destination}': the destination must lie inside a '{IMPORTED_DIRECTORY}' folder",
            )
        )

    return findings


def _is_plain_relative_path(path: str) -> bool:
    """Return whether a path stays below the folder it is relative to."""
    path_parts = PurePosixPath(path).parts
    return bool(path_parts) and "\\" not in path and not path.startswith("/") and ".." not in path_parts


def _files_below(directory: Path) -> dict[str, Path]:
    """Return every source file below a folder, keyed by its relative path with forward slashes."""
    files: dict[str, Path] = {}
    for file_path in sorted(directory.rglob("*")):
        relative_parts = file_path.relative_to(directory).parts
        if file_path.is_file() and not any(part in _IGNORED_DIRECTORIES for part in relative_parts[:-1]):
            files["/".join(relative_parts)] = file_path

    return files


def source_error(location: str, message: str) -> Finding:
    """Return a finding that blocks the deploy."""
    return Finding(severity=SEVERITY_ERROR, location=location, message=message)
