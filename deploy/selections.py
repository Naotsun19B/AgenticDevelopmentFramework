"""The install selection: what the user wants deployed, and with which commands.

The selection lives in the user data area, not in the repository, because it
describes one machine. It is always explicit: detection only proposes the
first version of the file, and never overrides what the file says afterwards.
"""

from __future__ import annotations

import dataclasses
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from desired_states import VscodeTarget
from environments import MUSE_ENVIRONMENT, PASEO_ENVIRONMENT, VSCODE_ENVIRONMENT, MusePanel, PaseoPlugin
from feature_choices import filter_features, resolve_features
from harness_adapters import instruction_target_of, selectable_harnesses
from locations import ROOT_PASEO, ROOT_VSCODE, VSCODE_USER_LAYERS_DIRECTORY, Locations
from packs import Repository, RepositoryError
from presets import SelectionError, effective_config
from registrars import read_json_object
from vscode_sources import EMPTY_SOURCES, VscodeSources, load_user_layers, resolve_vscode_profile

# Key of the selection file that lists the harnesses to deploy to.
_KEY_HARNESSES: Final = "harnesses"

# Key of the selection file that lists the packs to deploy.
_KEY_PACKS: Final = "packs"

# Key of the selection file that lists the standalone skills to deploy.
_KEY_SKILLS: Final = "skills"

# Key of the selection file that maps a program (a harness, the Paseo CLI, the package manager)
# to the command line that starts it.
_KEY_COMMANDS: Final = "commands"

# Key of the selection file that holds what is deployed to each development environment.
_KEY_ENVIRONMENTS: Final = "environments"

# Key of an environment of the selection file that lists the plugins to deploy.
_KEY_PLUGINS: Final = "plugins"

# Key of the Muse environment of the selection file that lists the panels to deploy.
_KEY_PANELS: Final = "panels"

# Key of the VS Code part of the selection file that names the profile layer to deploy.
_KEY_LAYER: Final = "layer"

# Key of the VS Code part of the selection file that names the VS Code profile to deploy into.
_KEY_PROFILE: Final = "profile"

# File in which VS Code keeps the list of its profiles, relative to its user directory.
_VSCODE_STORAGE_FILE: Final = "globalStorage/storage.json"

# Key of that file that holds the list of profiles.
_VSCODE_PROFILES_KEY: Final = "userDataProfiles"

# Folder of the VS Code user directory that holds one folder per profile.
_VSCODE_PROFILES_DIRECTORY: Final = "profiles"


@dataclass(frozen=True)
class Selection:
    """What to deploy on this machine."""

    # Harnesses to deploy to.
    harnesses: tuple[str, ...]

    # Names of the packs to deploy.
    pack_names: tuple[str, ...]

    # Names of the standalone skills to deploy.
    skill_names: tuple[str, ...]

    # Command line that starts each program the tool runs (a harness's own CLI, the Paseo CLI,
    # the package manager), keyed by its name. A program without an entry is looked up on the search path.
    commands: dict[str, tuple[str, ...]]

    # IDs of the Paseo plugins to deploy.
    paseo_plugin_names: tuple[str, ...] = ()

    # IDs of the Muse panels to deploy.
    muse_panel_names: tuple[str, ...] = ()

    # Profile layer to deploy to VS Code, with the user's own layer of the same name.
    # Empty when nothing is deployed to VS Code.
    vscode_layer: str = ""

    # Name of the VS Code profile that gets the layer. Empty for the default profile.
    vscode_profile: str = ""

    # Optional contributions selected by their pack-qualified name.
    features: dict[str, bool] = dataclasses.field(default_factory=dict)

    # Explicit snapshots exclude newly introduced features until the user opts in.
    preset: str | None = None

    # Per-harness allowlists within the selected packs.
    harness_packs: dict[str, tuple[str, ...]] = dataclasses.field(default_factory=dict)


# Selection that deploys nothing. Applying it removes everything the tool installed.
EMPTY_SELECTION: Final = Selection(harnesses=(), pack_names=(), skill_names=(), commands={})


def default_selection(
    repository: Repository,
    locations: Locations,
    paseo_plugins: tuple[PaseoPlugin, ...] = (),
) -> Selection:
    """Propose a selection: everything, for each harness and environment whose directory exists.

    Nothing is proposed for VS Code: which profile gets which layer is the user's to say.
    Nothing is proposed for Muse either: its root is the home directory and a
    plain "workspace" folder below it proves nothing, so deploying into
    "~/AGENTS.md" and "~/workspace/custom-skills/" on a machine without Muse
    would be a misdeployment. Muse is deployed only when the selection file
    names it explicitly.
    """
    has_paseo = locations.roots[ROOT_PASEO].is_dir()

    def is_present(harness: str) -> bool:
        """Return whether a harness looks installed on this machine."""
        if harness == MUSE_ENVIRONMENT:
            return False

        return locations.roots[instruction_target_of(harness).root_key].is_dir()

    return Selection(
        paseo_plugin_names=tuple(plugin.plugin_id for plugin in paseo_plugins if has_paseo and not plugin.is_patch),
        muse_panel_names=(),
        harnesses=tuple(harness for harness in selectable_harnesses() if is_present(harness)),
        pack_names=tuple(pack.name for pack in repository.packs),
        skill_names=tuple(skill.name for skill in repository.standalone_skills),
        commands={},
    )


def load_selection(path: Path, preset: str | None = None) -> Selection:
    """Load a local selection or resolve a portable preset."""
    return parse_selection(path, effective_config(path, preset))


def parse_selection(path: Path, content: dict[str, Any]) -> Selection:
    """Validate both file-backed and interactively prepared choices."""
    features = content.get("features", {})
    if not isinstance(features, dict) or not all(isinstance(value, bool) for value in features.values()):
        raise SelectionError(f"{path}: features must map names to booleans")

    harness_packs = content.get("harnessPacks", {})
    if not isinstance(harness_packs, dict):
        raise SelectionError(f"{path}: invalid harnessPacks")

    commands = content.get(_KEY_COMMANDS, {})
    if not isinstance(commands, dict):
        raise SelectionError(f"{path}: '{_KEY_COMMANDS}' must be an object")

    paseo_selection = _environment(path, content, PASEO_ENVIRONMENT)
    muse_selection = _environment(path, content, MUSE_ENVIRONMENT)
    vscode_selection = _environment(path, content, VSCODE_ENVIRONMENT)
    return Selection(
        paseo_plugin_names=tuple(dict.fromkeys(
            ('unreal-tasks' if name == 'unreal-build' else name)
            for name in _names(path, paseo_selection, _KEY_PLUGINS)
        )),
        muse_panel_names=_names(path, muse_selection, _KEY_PANELS),
        vscode_layer=_text(path, vscode_selection, _KEY_LAYER),
        vscode_profile=_text(path, vscode_selection, _KEY_PROFILE),
        features=features,
        preset=content.get("preset"),
        harness_packs={name: _names(path, harness_packs, name) for name in harness_packs},
        harnesses=_names(path, content, _KEY_HARNESSES),
        pack_names=_names(path, content, _KEY_PACKS),
        skill_names=_names(path, content, _KEY_SKILLS),
        commands={program: _names(path, commands, program) for program in commands},
    )


def render_selection(selection: Selection) -> str:
    """Render a selection as the text of a selection file."""
    content = {
        **({"preset": selection.preset} if selection.preset else {}),
        "features": selection.features,
        "harnessPacks": {key: list(names) for key, names in selection.harness_packs.items()},
        _KEY_HARNESSES: list(selection.harnesses),
        _KEY_PACKS: list(selection.pack_names),
        _KEY_SKILLS: list(selection.skill_names),
        _KEY_COMMANDS: {program: list(command) for program, command in selection.commands.items()},
        _KEY_ENVIRONMENTS: {
            PASEO_ENVIRONMENT: {_KEY_PLUGINS: list(selection.paseo_plugin_names)},
            MUSE_ENVIRONMENT: {_KEY_PANELS: list(selection.muse_panel_names)},
            VSCODE_ENVIRONMENT: {_KEY_LAYER: selection.vscode_layer, _KEY_PROFILE: selection.vscode_profile},
        },
    }
    return json.dumps(content, ensure_ascii=False, indent=2) + "\n"


def problems_of(
    selection: Selection,
    repository: Repository,
    paseo_plugins: tuple[PaseoPlugin, ...] = (),
    vscode_sources: VscodeSources = EMPTY_SOURCES,
    muse_panels: tuple[MusePanel, ...] = (),
) -> list[str]:
    """Return what the selection names that does not exist, one sentence each."""
    selected_layers = ((selection.vscode_layer,) if selection.vscode_layer else ())
    known_packs = {pack.name for pack in repository.packs}
    known_skills = {skill.name for skill in repository.standalone_skills}
    checked_names = (
        ("harness", selection.harnesses, set(selectable_harnesses())),
        ("pack", selection.pack_names, known_packs),
        ("standalone skill", selection.skill_names, known_skills),
        ("Paseo plugin", selection.paseo_plugin_names, {plugin.plugin_id for plugin in paseo_plugins}),
        ("Muse panel", selection.muse_panel_names, {panel.panel_id for panel in muse_panels}),
        ("VS Code profile layer", selected_layers, {layer.name for layer in vscode_sources.layers}),
    )
    problems = [
        f"the selection names an unknown {label}: {name}"
        for label, names, known_names in checked_names
        for name in names
        if name not in known_names
    ]
    for harness, names in selection.harness_packs.items():
        if harness not in selection.harnesses or set(names) - set(selection.pack_names):
            problems.append(f"invalid harnessPacks selection for {harness}: {names}")
    try:
        disabled_features(repository, selection)
    except RepositoryError as error:
        problems.append(str(error))

    # A Muse panel is materials that run the scripts of the packs it names
    # through the launcher. Those scripts are deployed only with the pack on
    # the Muse harness, so a panel without them would deploy materials whose
    # commands cannot run.
    for panel in muse_panels:
        if panel.panel_id not in selection.muse_panel_names:
            continue

        missing_packs = [name for name in panel.required_packs if name not in selection.pack_names]
        if missing_packs:
            problems.append(
                f"Muse panel '{panel.panel_id}' needs pack(s) {missing_packs} in 'packs'; "
                "without them the launcher and the pack scripts the panel runs are not deployed"
            )

        if MUSE_ENVIRONMENT in selection.harness_packs:
            excluded = set(panel.required_packs) - set(selection.harness_packs[MUSE_ENVIRONMENT])
            if excluded:
                problems.append(f"Muse panel '{panel.panel_id}' needs {sorted(excluded)} in harnessPacks.muse")

        if MUSE_ENVIRONMENT not in selection.harnesses:
            problems.append(
                f"Muse panel '{panel.panel_id}' needs '{MUSE_ENVIRONMENT}' in 'harnesses'; "
                "the panel materials are for the Muse agent and its pack skills"
            )

    return problems


def selected_repository(repository: Repository, selection: Selection) -> Repository:
    """Return the repository reduced to the selected packs and standalone skills."""
    filtered = filter_features(repository, disabled_features(repository, selection))
    return dataclasses.replace(
        filtered,
        packs=tuple(pack for pack in filtered.packs if pack.name in selection.pack_names),
        harness_packs=selection.harness_packs,
        standalone_skills=tuple(
            skill for skill in repository.standalone_skills if skill.name in selection.skill_names
        ),
    )


def disabled_features(repository: Repository, selection: Selection) -> dict[str, dict[str, Any]]:
    """Use the same decisions for harness and Paseo generation."""
    return resolve_features(repository, selection.pack_names, selection.features, selection.preset is not None)


def selected_paseo_plugins(
    paseo_plugins: tuple[PaseoPlugin, ...],
    selection: Selection,
    repository: Repository,
) -> tuple[PaseoPlugin, ...]:
    """Apply switches declared by the pack sharing the plugin's ID."""
    disabled = disabled_features(repository, selection)
    selected = []
    for plugin in paseo_plugins:
        if plugin.plugin_id not in selection.paseo_plugin_names:
            continue

        flags = tuple(
            spec["paseoFlag"]
            for key, spec in disabled.items()
            if key.partition(".")[0] == plugin.plugin_id and "paseoFlag" in spec
        )
        selected.append(dataclasses.replace(plugin, disabled_flags=flags))
    return tuple(selected)


def selected_muse_panels(
    muse_panels: tuple[MusePanel, ...],
    selection: Selection,
) -> tuple[MusePanel, ...]:
    """Return the selected Muse panels, in the order of the sources."""
    return tuple(panel for panel in muse_panels if panel.panel_id in selection.muse_panel_names)


def selected_vscode_target(
    vscode_sources: VscodeSources,
    selection: Selection,
    locations: Locations,
) -> VscodeTarget | None:
    """Return what the selection puts into which VS Code profile, or None when it names no layer.

    The repository layers give the extensions; the user's own layers, read
    from the user data area, give the settings and keybindings, if any.
    """
    if not selection.vscode_layer:
        return None

    try:
        user_layers = load_user_layers(locations.adf_path(VSCODE_USER_LAYERS_DIRECTORY), vscode_sources)
    except RepositoryError as error:
        raise SelectionError(str(error)) from error

    return VscodeTarget(
        profile_name=selection.vscode_profile,
        profile_directory=_vscode_profile_directory(selection.vscode_profile, locations),
        profile=resolve_vscode_profile(vscode_sources, selection.vscode_layer, user_layers),
    )


def _vscode_profile_directory(profile_name: str, locations: Locations) -> str:
    """Return the directory of a VS Code profile relative to the VS Code user directory.

    The default profile is the user directory itself. Every other profile
    has a folder whose name VS Code chose, so it is looked up in the list
    VS Code keeps. A profile is never created here: VS Code does that.
    """
    if not profile_name:
        return ""

    storage_path = locations.path_of(ROOT_VSCODE, _VSCODE_STORAGE_FILE)
    listed_profiles = read_json_object(storage_path).get(_VSCODE_PROFILES_KEY, [])
    for listed_profile in (listed_profiles if isinstance(listed_profiles, list) else []):
        if not isinstance(listed_profile, dict) or listed_profile.get("name") != profile_name:
            continue

        folder_name = listed_profile.get("location")
        is_plain_folder_name = (
            isinstance(folder_name, str) and
            folder_name not in ("", ".", "..") and
            "/" not in folder_name and
            "\\" not in folder_name
        )
        if is_plain_folder_name:
            return f"{_VSCODE_PROFILES_DIRECTORY}/{folder_name}"

    raise SelectionError(
        f"VS Code has no profile named '{profile_name}' ({storage_path}); create it in VS Code, then run again"
    )


def _environment(path: Path, content: dict[str, Any], environment: str) -> dict[str, Any]:
    """Return what the selection file says about one environment, or an empty object."""
    environments = content.get(_KEY_ENVIRONMENTS, {})
    if not isinstance(environments, dict):
        raise SelectionError(f"{path}: '{_KEY_ENVIRONMENTS}' must be an object")

    environment_selection = environments.get(environment, {})
    if not isinstance(environment_selection, dict):
        raise SelectionError(f"{path}: '{_KEY_ENVIRONMENTS}.{environment}' must be an object")

    return environment_selection


def _text(path: Path, container: dict[str, Any], key: str) -> str:
    """Return a text from the selection file, or an empty one when the key is absent."""
    value = container.get(key, "")
    if not isinstance(value, str):
        raise SelectionError(f"{path}: '{key}' must be a text")

    return value


def _names(path: Path, container: dict[str, Any], key: str) -> tuple[str, ...]:
    """Return a list of strings from the selection file, or an empty tuple when the key is absent."""
    names = container.get(key, [])
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise SelectionError(f"{path}: '{key}' must be a list of strings")

    return tuple(names)
