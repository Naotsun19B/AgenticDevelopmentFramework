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
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Final

from imports import ENVIRONMENT_ORIGINS, PluginImport, files_below, import_problems, imported_files, load_imports
from packs import ENVIRONMENTS_DIRECTORY, IMPORTS_FILE, RepositoryError, read_json
from validators import SEVERITY_ERROR, Finding

# Name of the Paseo environment.
PASEO_ENVIRONMENT: Final = "paseo"

# Name of the VS Code environment.
VSCODE_ENVIRONMENT: Final = "vscode"

# Name of the Muse environment. Muse is also a harness; as an environment it is
# the app and the machine the agent works in, which no deploy can extend with a
# plugin. What is deployed for it is materials the agent builds from.
MUSE_ENVIRONMENT: Final = "muse"

# Every environment the tool can deploy to.
SUPPORTED_ENVIRONMENTS: Final = (PASEO_ENVIRONMENT, VSCODE_ENVIRONMENT, MUSE_ENVIRONMENT)

# Folder of the Paseo plugin sources, relative to the repository root.
PASEO_PLUGINS_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{PASEO_ENVIRONMENT}/plugins"

# Patched providers are local builds, selectable independently of the stock plugins.
PASEO_PATCHES_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{PASEO_ENVIRONMENT}/patches"

# Manifest every Paseo plugin has.
PASEO_MANIFEST_FILE: Final = "paseo-plugin.json"

# Folder of the Muse panel sources, relative to the repository root.
MUSE_PANELS_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{MUSE_ENVIRONMENT}/panels"

# Manifest every Muse panel has.
MUSE_MANIFEST_FILE: Final = "muse-panel.json"

# Key of a Muse panel manifest that lists the packs whose scripts the panel runs.
MUSE_PANEL_PACKS_KEY: Final = "packs"

# Placeholder a Muse panel material writes where the command that starts Python belongs.
# The deploy replaces it with the Python command resolved for this machine.
MUSE_PYTHON_PLACEHOLDER: Final = "{{adf:python}}"

# Placeholder a Muse panel material writes where the launcher path belongs. The deploy
# replaces it with the launcher below the configured user data area (ADF_HOME).
MUSE_LAUNCHER_PLACEHOLDER: Final = "{{adf:launcher}}"

# Suffixes of the panel materials whose placeholders the deploy replaces. Other files are
# copied as they are.
_MUSE_TEXT_SUFFIXES: Final = (".md", ".json", ".html", ".txt")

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

    # A provider patch is installed only by an explicit selection.
    is_patch: bool = False

    # Boolean switches declared by the owning pack.
    disabled_flags: tuple[str, ...] = ()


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

    for manifest_path in sorted((repository_root / PASEO_PATCHES_SOURCE).glob("*/patch.json")):
        directory = manifest_path.parent / "plugin"
        if not (directory / "server" / "provider.js").is_file():
            continue

        plugin_manifest = directory / PASEO_MANIFEST_FILE
        metadata = (read_json(plugin_manifest) if plugin_manifest.is_file() else {})
        plugins.append(
            PaseoPlugin(
                folder_name=manifest_path.parent.name,
                plugin_id=metadata.get("id", ""),
                directory=directory,
                imports=(),
                is_patch=True,
            )
        )

    return tuple(plugins)


def validate_paseo_plugins(repository_root: Path, plugins: tuple[PaseoPlugin, ...]) -> list[Finding]:
    """Return what is wrong with the Paseo plugin sources, one finding each."""
    findings: list[Finding] = []
    for plugin in plugins:
        location = plugin.directory.relative_to(repository_root).as_posix()
        expected_id = plugin.folder_name
        # Keep existing installs and selections bound to the original published plugin ID.
        if plugin.is_patch and plugin.folder_name == "codex-custom":
            expected_id = "codex-tab-close"

        if plugin.is_patch and (repository_root / PASEO_PLUGINS_SOURCE / expected_id).exists():
            findings.append(source_error(location, "a patch must not replace an existing plugin ID"))

        if not plugin.plugin_id or plugin.plugin_id != expected_id:
            manifest_location = f"{location}/{PASEO_MANIFEST_FILE}"
            target = ("the folder name" if expected_id == plugin.folder_name else f"'{expected_id}'")
            findings.append(source_error(manifest_location, f"the manifest must carry an 'id' equal to {target}"))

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
    files = generated_files(repository_root, PASEO_ENVIRONMENT, plugin.directory, plugin.imports, assets_directory)
    for flag in plugin.disabled_flags:
        source = files.get("client/features.ts", b"")
        declaration = f"export const {flag} = true;".encode()
        if source.count(declaration) != 1:
            raise RepositoryError(f"{plugin.plugin_id}: missing or ambiguous switch {flag}")

        files["client/features.ts"] = source.replace(declaration, f"export const {flag} = false;".encode())

    return files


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


@dataclass(frozen=True)
class MusePanel:
    """One Muse panel as its sources describe it.

    A panel is not a plugin the app loads. It is a bundle of materials (a
    widget template, a space brief, a schedule template, instructions) that
    the deploy writes out and the agent turns into a space, a widget or a
    scheduled job when the user asks.
    """

    # Folder name under the Muse panel sources.
    folder_name: str

    # The ID the panel is deployed under, from its manifest.
    panel_id: str

    # Absolute folder of the panel's sources.
    directory: Path

    # What the panel takes from elsewhere, in the order it is copied in.
    imports: tuple[PluginImport, ...]

    # Packs whose scripts the panel materials run through the launcher. A
    # selection that names the panel without these packs (on the Muse
    # harness) is rejected, because the scripts would not be deployed.
    required_packs: tuple[str, ...] = ()


def load_muse_panels(repository_root: Path) -> tuple[MusePanel, ...]:
    """Load every Muse panel of the repository, in the order of their folder names."""
    panels_directory = repository_root / MUSE_PANELS_SOURCE
    if not panels_directory.is_dir():
        return ()

    panels: list[MusePanel] = []
    for panel_directory in sorted(entry for entry in panels_directory.iterdir() if entry.is_dir()):
        manifest_path = panel_directory / MUSE_MANIFEST_FILE
        manifest = (read_json(manifest_path) if manifest_path.is_file() else {})
        declared_id = manifest.get("id", "")
        declared_packs = manifest.get(MUSE_PANEL_PACKS_KEY, [])
        panels.append(
            MusePanel(
                folder_name=panel_directory.name,
                panel_id=(declared_id if isinstance(declared_id, str) else ""),
                directory=panel_directory,
                imports=load_imports(panel_directory / IMPORTS_FILE),
                required_packs=(
                    tuple(name for name in declared_packs if isinstance(name, str))
                    if isinstance(declared_packs, list)
                    else ()
                ),
            )
        )

    return tuple(panels)


def validate_muse_panels(repository_root: Path, panels: tuple[MusePanel, ...]) -> list[Finding]:
    """Return what is wrong with the Muse panel sources, one finding each."""
    findings: list[Finding] = []
    for panel in panels:
        location = f"{MUSE_PANELS_SOURCE}/{panel.folder_name}"
        if panel.panel_id != panel.folder_name:
            manifest_location = f"{location}/{MUSE_MANIFEST_FILE}"
            findings.append(
                source_error(manifest_location, "the manifest must carry an 'id' equal to the folder name")
            )

        manifest_path = panel.directory / MUSE_MANIFEST_FILE
        manifest = (read_json(manifest_path) if manifest_path.is_file() else {})
        declared_packs = manifest.get(MUSE_PANEL_PACKS_KEY, [])
        if not isinstance(declared_packs, list) or not all(
            isinstance(name, str) for name in declared_packs
        ):
            findings.append(
                source_error(
                    f"{location}/{MUSE_MANIFEST_FILE}",
                    f"'{MUSE_PANEL_PACKS_KEY}' must be a list of pack names",
                )
            )
        else:
            packs_directory = repository_root / "plugins"
            known_packs = (
                {entry.name for entry in packs_directory.iterdir() if entry.is_dir()}
                if packs_directory.is_dir()
                else set()
            )
            for pack_name in declared_packs:
                if pack_name not in known_packs:
                    findings.append(
                        source_error(
                            f"{location}/{MUSE_MANIFEST_FILE}",
                            f"the panel needs a pack that does not exist: {pack_name}",
                        )
                    )

        findings.extend(
            validate_imports(repository_root, MUSE_ENVIRONMENT, panel.imports, f"{location}/{IMPORTS_FILE}")
        )

    return findings


def muse_panel_files(
    repository_root: Path,
    panel: MusePanel,
    assets_directory: Path | None = None,
    python_command: str = "python",
    launcher_argument: str = '"$HOME/.adf/bin/adf_launch.py"',
) -> dict[str, bytes]:
    """Return the content of every file of a generated Muse panel, keyed by its path in the panel.

    The materials name the Python command and the launcher through
    placeholders, so the generated panel follows the Python command resolved
    for this machine and the configured user data area (ADF_HOME) instead of
    assuming "python" and "~/.adf".
    """
    files = generated_files(repository_root, MUSE_ENVIRONMENT, panel.directory, panel.imports, assets_directory)
    replaced: dict[str, bytes] = {}
    for relative_path, content in files.items():
        if relative_path.endswith(_MUSE_TEXT_SUFFIXES):
            try:
                text = content.decode("utf-8")
            except UnicodeDecodeError:
                replaced[relative_path] = content
                continue

            python_text = python_command
            launcher_text = launcher_argument
            if relative_path.endswith(".json"):
                # The placeholders occur inside JSON strings.
                python_text = json.dumps(python_command, ensure_ascii=False)[1:-1]
                launcher_text = json.dumps(launcher_argument, ensure_ascii=False)[1:-1]

            text = text.replace(MUSE_PYTHON_PLACEHOLDER, python_text)
            text = text.replace(MUSE_LAUNCHER_PLACEHOLDER, launcher_text)
            replaced[relative_path] = text.encode("utf-8")
        else:
            replaced[relative_path] = content

    return replaced
