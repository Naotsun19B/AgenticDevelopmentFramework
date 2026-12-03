"""Copy into a generated plugin what its sources take from elsewhere.

Code that several layers use has one source. A plugin of a development
environment, or the part of a pack that is written for one harness, does not
hold a copy of it: it declares in ``imports.json`` what it takes from where,
and the deploy copies those files in when it generates the plugin:

    {"imports": [{"to": "server/vendored-modules/parser.js", "from": "pack:workflow/scripts/parser.js"}]}

The part before the colon names the origin: ``pack`` is the folder of the
packs, ``shared`` is an environment's own folder of code several of its
plugins use, ``harness`` is the folder of the harness layers, for code that
talks to one harness, and ``local`` is the folder of the user data area in
which the user keeps files that are built in but must not be part of the
repository. A source is a file or a folder. Later entries win, so a single
file can be laid over a folder taken from elsewhere. A ``local`` source that
is not there is left out, and the plugin has to work without it.

Copies only ever go into a folder named ``vendored-modules``, so a copy is
never mistaken for a source, and such folders are never read as sources.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Final

from packs import (
    ENVIRONMENTS_DIRECTORY,
    HARNESSES_DIRECTORY,
    IMPORTED_DIRECTORY,
    IMPORTS_FILE,
    PACKS_DIRECTORY,
    UNTRACKED_DIRECTORIES,
    Repository,
    RepositoryError,
    read_json,
)

# Origin of an import that is taken from the packs.
ORIGIN_PACK: Final = "pack"

# Origin of an import that is taken from the code several plugins of the same environment use.
ORIGIN_SHARED: Final = "shared"

# Origin of an import that is taken from the harness layers.
ORIGIN_HARNESS: Final = "harness"

# Origin of an import that is taken from the files the user keeps on this machine.
ORIGIN_LOCAL: Final = "local"

# Origins a plugin of a development environment may take from.
ENVIRONMENT_ORIGINS: Final = (ORIGIN_PACK, ORIGIN_SHARED, ORIGIN_HARNESS, ORIGIN_LOCAL)

# Origins the part of a pack that is written for one harness may take from.
HARNESS_EXTENSION_ORIGINS: Final = (ORIGIN_PACK, ORIGIN_HARNESS)

# Folder of the code several plugins of an environment use, relative to the environment's folder.
_SHARED_DIRECTORY: Final = "shared"


@dataclass(frozen=True)
class PluginImport:
    """One file or folder a plugin takes from elsewhere."""

    # Where the copy goes, relative to the plugin folder, with forward slashes.
    destination: str

    # Kind of place the source lies in, one of the origins.
    origin: str

    # Path of the source relative to the origin's folder, with forward slashes.
    source_path: str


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


def import_source(
    repository_root: Path,
    environment: str | None,
    plugin_import: PluginImport,
    assets_directory: Path | None,
) -> Path | None:
    """Return the absolute path an import is copied from, or None when its origin has no folder here.

    That is a local import without a folder of local assets, and a shared
    import of something that belongs to no environment.
    """
    if plugin_import.origin == ORIGIN_LOCAL:
        return (None if assets_directory is None else assets_directory / plugin_import.source_path)

    if plugin_import.origin == ORIGIN_SHARED:
        if environment is None:
            return None

        shared_directory = repository_root / ENVIRONMENTS_DIRECTORY / environment / _SHARED_DIRECTORY
        return shared_directory / plugin_import.source_path

    origin_directories = {ORIGIN_PACK: PACKS_DIRECTORY, ORIGIN_HARNESS: HARNESSES_DIRECTORY}
    return repository_root / origin_directories[plugin_import.origin] / plugin_import.source_path


def imported_files(
    repository_root: Path,
    environment: str | None,
    plugin_imports: tuple[PluginImport, ...],
    assets_directory: Path | None,
) -> dict[str, bytes]:
    """Return the content of every file the imports add to a plugin, keyed by its path in the plugin.

    Without a folder of local assets, or without the asset in it, a local import adds nothing.
    """
    files: dict[str, bytes] = {}
    for plugin_import in plugin_imports:
        source = import_source(repository_root, environment, plugin_import, assets_directory)
        if source is None:
            continue

        if source.is_file():
            files[plugin_import.destination] = source.read_bytes()
            continue

        for relative_path, file_path in files_below(source).items():
            files[f"{plugin_import.destination}/{relative_path}"] = file_path.read_bytes()

    return files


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


def import_problems(
    repository_root: Path,
    environment: str | None,
    plugin_imports: tuple[PluginImport, ...],
    allowed_origins: tuple[str, ...],
) -> list[str]:
    """Return what is wrong with the imports of one plugin, one message each.

    Whether a local asset exists is a matter of the machine, not of the sources, so it is not checked here.
    """
    problems: list[str] = []
    for plugin_import in plugin_imports:
        label = f"'{plugin_import.origin}:{plugin_import.source_path}'"
        if plugin_import.origin not in allowed_origins:
            known_origins = ", ".join(sorted(allowed_origins))
            problems.append(f"{label}: the origin must be one of {known_origins}")
            continue

        source = import_source(repository_root, environment, plugin_import, None)
        if not _is_plain_relative_path(plugin_import.source_path):
            problems.append(f"{label}: the source must be a relative path without '..'")
        elif source is not None and not source.exists():
            problems.append(f"{label}: the source does not exist")

        destination_parts = PurePosixPath(plugin_import.destination).parts
        if not _is_plain_relative_path(plugin_import.destination) or IMPORTED_DIRECTORY not in destination_parts[:-1]:
            problems.append(
                f"'{plugin_import.destination}': the destination must lie inside a '{IMPORTED_DIRECTORY}' folder"
            )

    return problems


def files_below(directory: Path) -> dict[str, Path]:
    """Return every source file below a folder, keyed by its relative path with forward slashes."""
    files: dict[str, Path] = {}
    for file_path in sorted(directory.rglob("*")):
        relative_parts = file_path.relative_to(directory).parts
        if file_path.is_file() and not any(part in UNTRACKED_DIRECTORIES for part in relative_parts[:-1]):
            files["/".join(relative_parts)] = file_path

    return files


def extension_imports(repository: Repository, harness: str, pack_name: str) -> tuple[PluginImport, ...]:
    """Return what the part of a pack that is written for one harness takes from elsewhere."""
    extension_directory = repository.extensions.get(harness, {}).get(pack_name)
    if extension_directory is None:
        return ()

    return load_imports(extension_directory / IMPORTS_FILE)


def extension_imported_files(repository: Repository, harness: str, pack_name: str) -> dict[str, bytes]:
    """Return the files a harness extension's imports add to its pack, keyed by path relative to the pack root."""
    return imported_files(repository.root, None, extension_imports(repository, harness, pack_name), None)


def _is_plain_relative_path(path: str) -> bool:
    """Return whether a path stays below the folder it is relative to."""
    path_parts = PurePosixPath(path).parts
    return bool(path_parts) and "\\" not in path and not path.startswith("/") and ".." not in path_parts
