"""Load the sources of the VS Code environment: its extensions and its profile layers.

An extension is a folder under ``environments/vscode/extensions/`` with the
``package.json`` VS Code asks for. Like a Paseo plugin it declares in
``imports.json`` what it takes from elsewhere.

A profile layer of the repository is a folder under
``environments/vscode/profiles/`` and names the extensions a VS Code profile
gets, and nothing else:

    extensions.json    {"marketplace": [{"id": ...}], "local": [{"id": ...}]}

What an extension needs to work it declares in its own manifest, so the
repository deploys no settings. Settings and keybindings are the user's: a user
who wants some deployed keeps them in a layer of their own, in the user data
area under the name of the repository layer it goes with:

    settings.json      settings, one owned entry per top-level key
    keybindings.json   keybinding rules, one owned entry each
    extensions.json    {"marketplace": [{"id": ...}]}

The layer named ``common`` is the base of every other layer, in the repository
and among the user's layers alike. Laying a layer over it merges objects key by
key, joins lists and replaces single values. Every layer file may carry ``//``
comments, which is where the reasons for a setting are written down: the
deployed files are plain JSON and keep none.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from environments import PACKAGE_FILE, VSCODE_ENVIRONMENT, generated_files, source_error, validate_imports
from imports import PluginImport, load_imports
from packs import ENVIRONMENTS_DIRECTORY, IMPORTS_FILE, RepositoryError
from validators import Finding

# Folder of the VS Code extension sources, relative to the repository root.
VSCODE_EXTENSIONS_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{VSCODE_ENVIRONMENT}/extensions"

# Folder of the VS Code profile layers, relative to the repository root.
VSCODE_PROFILES_SOURCE: Final = f"{ENVIRONMENTS_DIRECTORY}/{VSCODE_ENVIRONMENT}/profiles"

# Layer every other layer is laid over.
BASE_LAYER: Final = "common"

# File of a layer that holds its settings. Only a layer of the user has one.
_SETTINGS_FILE: Final = "settings.json"

# File of a layer that holds its keybinding rules. Only a layer of the user has one.
_KEYBINDINGS_FILE: Final = "keybindings.json"

# File of a layer that lists its extensions.
_EXTENSIONS_FILE: Final = "extensions.json"

# Files a layer of the repository must not have: what they carry is the user's to choose.
_USER_ONLY_FILES: Final = (_SETTINGS_FILE, _KEYBINDINGS_FILE)

# Key of the extension list of a layer that names the extensions taken from the marketplace.
_KEY_MARKETPLACE: Final = "marketplace"

# Key of the extension list of a layer that names the extensions built from the sources.
_KEY_LOCAL: Final = "local"

# Form of an extension version the tool can count up: three numbers.
_VERSION_PATTERN: Final = re.compile(r"\d+\.\d+\.\d+")

# Character that starts and ends a JSON string.
_QUOTE: Final = '"'

# Character that takes the meaning from the character after it inside a JSON string.
_ESCAPE: Final = "\\"

# Characters that start a comment outside a JSON string.
_COMMENT_START: Final = "//"


@dataclass(frozen=True)
class VscodeExtension:
    """One VS Code extension as its sources describe it."""

    # Folder name under the extension sources.
    folder_name: str

    # Name of the extension, from its package file.
    name: str

    # Publisher of the extension, from its package file.
    publisher: str

    # Version of the sources, from the package file. The installed version may be ahead of it.
    version: str

    # Absolute folder of the extension's sources.
    directory: Path

    # What the extension takes from elsewhere, in the order it is copied in.
    imports: tuple[PluginImport, ...]

    @property
    def extension_id(self) -> str:
        """The ID VS Code knows the extension by."""
        return f"{self.publisher}.{self.name}"


@dataclass(frozen=True)
class VscodeLayer:
    """One profile layer as its files describe it, of the repository or of the user."""

    # Folder name of the layer.
    name: str

    # Settings of the layer, keyed by setting name. Always empty for a layer of the repository.
    settings: dict[str, Any]

    # Keybinding rules of the layer, in the order of the file. Always empty for a layer of the repository.
    keybindings: tuple[Any, ...]

    # IDs of the extensions the layer takes from the marketplace.
    marketplace_ids: tuple[str, ...]

    # IDs of the extensions the layer takes from the sources. Always empty for a layer of the user.
    local_ids: tuple[str, ...]


@dataclass(frozen=True)
class VscodeSources:
    """Everything the repository holds for VS Code."""

    # The extensions, in the order of their folder names.
    extensions: tuple[VscodeExtension, ...]

    # The profile layers, in the order of their folder names.
    layers: tuple[VscodeLayer, ...]


@dataclass(frozen=True)
class VscodeProfile:
    """What one layer, laid over the base layer, puts into a VS Code profile."""

    # Settings, keyed by setting name. They come from the user's layers only.
    settings: dict[str, Any]

    # Keybinding rules, base layer first. They come from the user's layers only.
    keybindings: tuple[Any, ...]

    # IDs of the extensions taken from the marketplace, those of the repository first.
    marketplace_ids: tuple[str, ...]

    # The extensions built from the sources.
    extensions: tuple[VscodeExtension, ...]


# Sources of a repository that holds nothing for VS Code.
EMPTY_SOURCES: Final = VscodeSources(extensions=(), layers=())


def load_vscode_sources(repository_root: Path) -> VscodeSources:
    """Load every VS Code extension and profile layer of the repository."""
    return VscodeSources(
        extensions=tuple(
            _load_extension(extension_directory)
            for extension_directory in _folders_of(repository_root / VSCODE_EXTENSIONS_SOURCE)
        ),
        layers=tuple(
            _load_layer(layer_directory) for layer_directory in _folders_of(repository_root / VSCODE_PROFILES_SOURCE)
        ),
    )


def load_user_layers(layers_directory: Path, sources: VscodeSources) -> tuple[VscodeLayer, ...]:
    """Load the user's own profile layers, one folder each below a folder that may not exist.

    A layer of the user goes with the repository layer of the same name, so a
    folder of another name is refused rather than left unread: a misspelt name
    would otherwise drop the user's settings without a word. The extensions of
    this repository are chosen with the repository layer, so a user layer
    names marketplace extensions only.
    """
    repository_layer_names = {layer.name for layer in sources.layers}
    user_layers: list[VscodeLayer] = []
    for layer_directory in _folders_of(layers_directory):
        if layer_directory.name not in repository_layer_names:
            raise RepositoryError(
                f"{layer_directory}: there is no VS Code profile layer named '{layer_directory.name}' "
                f"in the repository ({VSCODE_PROFILES_SOURCE}) for this folder to go with"
            )

        user_layer = _load_layer(layer_directory)
        if user_layer.local_ids:
            raise RepositoryError(
                f"{layer_directory / _EXTENSIONS_FILE}: '{_KEY_LOCAL}' is chosen with the layer of the repository; "
                f"a layer of the user names '{_KEY_MARKETPLACE}' extensions only"
            )

        if not all(_is_keybinding_rule(keybinding) for keybinding in user_layer.keybindings):
            raise RepositoryError(
                f"{layer_directory / _KEYBINDINGS_FILE}: every rule must be an object with 'key' and 'command'"
            )

        user_layers.append(user_layer)

    return tuple(user_layers)


def validate_vscode_sources(repository_root: Path, sources: VscodeSources) -> list[Finding]:
    """Return what is wrong with the VS Code sources, one finding each."""
    findings: list[Finding] = []
    for extension in sources.extensions:
        location = f"{VSCODE_EXTENSIONS_SOURCE}/{extension.folder_name}"
        package_location = f"{location}/{PACKAGE_FILE}"
        if extension.name != extension.folder_name:
            findings.append(source_error(package_location, "the 'name' must be equal to the folder name"))

        if not extension.publisher:
            findings.append(source_error(package_location, "the extension has no 'publisher'"))

        if _VERSION_PATTERN.fullmatch(extension.version) is None:
            findings.append(source_error(package_location, "the 'version' must be three numbers, as in 1.0.0"))

        findings.extend(
            validate_imports(repository_root, VSCODE_ENVIRONMENT, extension.imports, f"{location}/{IMPORTS_FILE}")
        )

    layer_names = {layer.name for layer in sources.layers}
    if layer_names and BASE_LAYER not in layer_names:
        findings.append(
            source_error(VSCODE_PROFILES_SOURCE, f"the layer '{BASE_LAYER}' every other layer needs is missing")
        )

    known_ids = {extension.extension_id.lower() for extension in sources.extensions}
    for layer in sources.layers:
        location = f"{VSCODE_PROFILES_SOURCE}/{layer.name}"
        for local_id in layer.local_ids:
            if local_id.lower() not in known_ids:
                findings.append(
                    source_error(f"{location}/{_EXTENSIONS_FILE}", f"'{local_id}' has no sources among the extensions")
                )

        for file_name in _USER_ONLY_FILES:
            if (repository_root / location / file_name).exists():
                findings.append(
                    source_error(
                        f"{location}/{file_name}",
                        "a layer of the repository lists extensions only; settings and keybindings belong in "
                        "the user's own layer of the same name in the user data area",
                    )
                )

    return findings


def resolve_vscode_profile(
    sources: VscodeSources,
    layer_name: str,
    user_layers: tuple[VscodeLayer, ...] = (),
) -> VscodeProfile:
    """Return what a layer puts into VS Code once it is laid over the base layer.

    The extensions come from the repository layers and then from the user's
    layers of the same names. The settings and the keybindings come from the
    user's layers alone.
    """
    chain_names = ((BASE_LAYER,) if layer_name == BASE_LAYER else (BASE_LAYER, layer_name))
    repository_layers_by_name = {layer.name: layer for layer in sources.layers}
    user_layers_by_name = {layer.name: layer for layer in user_layers}
    chain = [
        *(repository_layers_by_name[chain_name] for chain_name in chain_names),
        *(user_layers_by_name[chain_name] for chain_name in chain_names if chain_name in user_layers_by_name),
    ]
    settings: dict[str, Any] = {}
    keybindings: list[Any] = []
    marketplace_ids: list[str] = []
    local_ids: list[str] = []
    for layer in chain:
        settings = _merged(settings, layer.settings)
        keybindings.extend(keybinding for keybinding in layer.keybindings if keybinding not in keybindings)
        marketplace_ids.extend(_new_ids(marketplace_ids, layer.marketplace_ids))
        local_ids.extend(_new_ids(local_ids, layer.local_ids))

    extensions_by_id = {extension.extension_id.lower(): extension for extension in sources.extensions}
    return VscodeProfile(
        settings=settings,
        keybindings=tuple(keybindings),
        marketplace_ids=tuple(marketplace_ids),
        extensions=tuple(extensions_by_id[local_id.lower()] for local_id in local_ids),
    )


def vscode_extension_files(
    repository_root: Path,
    extension: VscodeExtension,
    assets_directory: Path | None = None,
) -> dict[str, bytes]:
    """Return the content of every file of a generated extension, keyed by its path in the extension."""
    return generated_files(
        repository_root,
        VSCODE_ENVIRONMENT,
        extension.directory,
        extension.imports,
        assets_directory,
    )


def read_commented_json(file_path: Path) -> Any:
    """Return the value of a JSON file that may carry ``//`` comments."""
    try:
        return json.loads(_without_comments(file_path.read_text(encoding="utf-8-sig")))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise RepositoryError(f"{file_path}: cannot be read as JSON: {error}") from error


def _load_extension(extension_directory: Path) -> VscodeExtension:
    """Load one extension from its folder."""
    package_path = extension_directory / PACKAGE_FILE
    package = (read_commented_json(package_path) if package_path.is_file() else {})
    if not isinstance(package, dict):
        raise RepositoryError(f"{package_path}: the top level must be an object")

    return VscodeExtension(
        folder_name=extension_directory.name,
        name=_text_of(package, "name"),
        publisher=_text_of(package, "publisher"),
        version=_text_of(package, "version"),
        directory=extension_directory,
        imports=load_imports(extension_directory / IMPORTS_FILE),
    )


def _load_layer(layer_directory: Path) -> VscodeLayer:
    """Load one profile layer from its folder. A file the layer does not have counts as empty."""
    settings = _layer_value(layer_directory / _SETTINGS_FILE, {})
    keybindings = _layer_value(layer_directory / _KEYBINDINGS_FILE, [])
    extension_lists = _layer_value(layer_directory / _EXTENSIONS_FILE, {})
    return VscodeLayer(
        name=layer_directory.name,
        settings=settings,
        keybindings=tuple(keybindings),
        marketplace_ids=_listed_ids(layer_directory / _EXTENSIONS_FILE, extension_lists, _KEY_MARKETPLACE),
        local_ids=_listed_ids(layer_directory / _EXTENSIONS_FILE, extension_lists, _KEY_LOCAL),
    )


def _layer_value(file_path: Path, empty_value: Any) -> Any:
    """Return the value of a layer file, which must be of the same kind as the empty value."""
    if not file_path.is_file():
        return empty_value

    value = read_commented_json(file_path)
    if not isinstance(value, type(empty_value)):
        expected_kind = ("an object" if isinstance(empty_value, dict) else "a list")
        raise RepositoryError(f"{file_path}: the top level must be {expected_kind}")

    return value


def _listed_ids(file_path: Path, extension_lists: dict[str, Any], key: str) -> tuple[str, ...]:
    """Return the extension IDs one list of a layer names."""
    entries = extension_lists.get(key, [])
    is_well_formed = isinstance(entries, list) and all(
        isinstance(entry, dict) and isinstance(entry.get("id"), str) for entry in entries
    )
    if not is_well_formed:
        raise RepositoryError(f"{file_path}: '{key}' must be a list of objects with an 'id'")

    return tuple(entry["id"] for entry in entries)


def _is_keybinding_rule(keybinding: Any) -> bool:
    """Return whether an entry of a keybindings file is a rule VS Code can read."""
    return isinstance(keybinding, dict) and "key" in keybinding and "command" in keybinding


def _text_of(container: dict[str, Any], key: str) -> str:
    """Return a value of an object when it is text, and an empty text otherwise."""
    value = container.get(key, "")
    return (value if isinstance(value, str) else "")


def _folders_of(directory: Path) -> list[Path]:
    """Return the folders directly below a folder, in the order of their names."""
    if not directory.is_dir():
        return []

    return sorted(entry for entry in directory.iterdir() if entry.is_dir())


def _new_ids(known_ids: list[str], added_ids: tuple[str, ...]) -> list[str]:
    """Return the IDs that are not known yet, whatever their case."""
    lowered_ids = {known_id.lower() for known_id in known_ids}
    return [added_id for added_id in added_ids if added_id.lower() not in lowered_ids]


def _merged(base: dict[str, Any], overlay: dict[str, Any]) -> dict[str, Any]:
    """Lay one object over another: objects merge key by key, lists are joined, single values are replaced.

    Lists are joined so that a layer can add one entry without restating the list it adds to.
    """
    merged = dict(base)
    for key, value in overlay.items():
        base_value = merged.get(key)
        if isinstance(base_value, dict) and isinstance(value, dict):
            merged[key] = _merged(base_value, value)
        elif isinstance(base_value, list) and isinstance(value, list):
            merged[key] = base_value + [item for item in value if item not in base_value]
        else:
            merged[key] = value

    return merged


def _without_comments(text: str) -> str:
    """Return a JSON text without the ``//`` comments that stand outside its strings."""
    kept_characters: list[str] = []
    position = 0
    is_in_string = False
    while position < len(text):
        character = text[position]
        if is_in_string:
            kept_characters.append(character)
            if character == _ESCAPE and position + 1 < len(text):
                # The escaped character can never end the string, so it is taken along unread.
                kept_characters.append(text[position + 1])
                position += 1
            elif character == _QUOTE:
                is_in_string = False

            position += 1
            continue

        if text.startswith(_COMMENT_START, position):
            line_end = text.find("\n", position)
            position = (len(text) if line_end == -1 else line_end)
            continue

        is_in_string = character == _QUOTE
        kept_characters.append(character)
        position += 1

    return "".join(kept_characters)
