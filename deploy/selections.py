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

from environments import PASEO_ENVIRONMENT, PaseoPlugin
from generators import SUPPORTED_HARNESSES
from locations import ROOT_PASEO, Locations
from packs import Repository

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


class SelectionError(Exception):
    """Raised when the selection file cannot be used."""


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


# Selection that deploys nothing. Applying it removes everything the tool installed.
EMPTY_SELECTION: Final = Selection(harnesses=(), pack_names=(), skill_names=(), commands={})


def default_selection(
    repository: Repository,
    locations: Locations,
    paseo_plugins: tuple[PaseoPlugin, ...] = (),
) -> Selection:
    """Propose a selection: everything, for each harness and environment whose directory exists."""
    has_paseo = locations.roots[ROOT_PASEO].is_dir()
    return Selection(
        paseo_plugin_names=tuple(plugin.plugin_id for plugin in paseo_plugins if has_paseo),
        harnesses=tuple(harness for harness in SUPPORTED_HARNESSES if locations.roots[harness].is_dir()),
        pack_names=tuple(pack.name for pack in repository.packs),
        skill_names=tuple(skill.name for skill in repository.standalone_skills),
        commands={},
    )


def load_selection(path: Path) -> Selection:
    """Load the selection file."""
    try:
        content = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise SelectionError(f"{path}: cannot be read as JSON: {error}") from error

    if not isinstance(content, dict):
        raise SelectionError(f"{path}: the top level must be an object")

    commands = content.get(_KEY_COMMANDS, {})
    if not isinstance(commands, dict):
        raise SelectionError(f"{path}: '{_KEY_COMMANDS}' must be an object")

    paseo_selection = _environment(path, content, PASEO_ENVIRONMENT)
    return Selection(
        paseo_plugin_names=_names(path, paseo_selection, _KEY_PLUGINS),
        harnesses=_names(path, content, _KEY_HARNESSES),
        pack_names=_names(path, content, _KEY_PACKS),
        skill_names=_names(path, content, _KEY_SKILLS),
        commands={program: _names(path, commands, program) for program in commands},
    )


def render_selection(selection: Selection) -> str:
    """Render a selection as the text of a selection file."""
    content = {
        _KEY_HARNESSES: list(selection.harnesses),
        _KEY_PACKS: list(selection.pack_names),
        _KEY_SKILLS: list(selection.skill_names),
        _KEY_COMMANDS: {program: list(command) for program, command in selection.commands.items()},
        _KEY_ENVIRONMENTS: {PASEO_ENVIRONMENT: {_KEY_PLUGINS: list(selection.paseo_plugin_names)}},
    }
    return json.dumps(content, ensure_ascii=False, indent=2) + "\n"


def problems_of(
    selection: Selection,
    repository: Repository,
    paseo_plugins: tuple[PaseoPlugin, ...] = (),
) -> list[str]:
    """Return what the selection names that does not exist, one sentence each."""
    known_packs = {pack.name for pack in repository.packs}
    known_skills = {skill.name for skill in repository.standalone_skills}
    checked_names = (
        ("harness", selection.harnesses, set(SUPPORTED_HARNESSES)),
        ("pack", selection.pack_names, known_packs),
        ("standalone skill", selection.skill_names, known_skills),
        ("Paseo plugin", selection.paseo_plugin_names, {plugin.plugin_id for plugin in paseo_plugins}),
    )
    return [
        f"the selection names an unknown {label}: {name}"
        for label, names, known_names in checked_names
        for name in names
        if name not in known_names
    ]


def selected_repository(repository: Repository, selection: Selection) -> Repository:
    """Return the repository reduced to the selected packs and standalone skills."""
    return dataclasses.replace(
        repository,
        packs=tuple(pack for pack in repository.packs if pack.name in selection.pack_names),
        standalone_skills=tuple(
            skill for skill in repository.standalone_skills if skill.name in selection.skill_names
        ),
    )


def selected_paseo_plugins(
    paseo_plugins: tuple[PaseoPlugin, ...],
    selection: Selection,
) -> tuple[PaseoPlugin, ...]:
    """Return the selected Paseo plugins, in the order of the sources."""
    return tuple(plugin for plugin in paseo_plugins if plugin.plugin_id in selection.paseo_plugin_names)


def _environment(path: Path, content: dict[str, Any], environment: str) -> dict[str, Any]:
    """Return what the selection file says about one environment, or an empty object."""
    environments = content.get(_KEY_ENVIRONMENTS, {})
    if not isinstance(environments, dict):
        raise SelectionError(f"{path}: '{_KEY_ENVIRONMENTS}' must be an object")

    environment_selection = environments.get(environment, {})
    if not isinstance(environment_selection, dict):
        raise SelectionError(f"{path}: '{_KEY_ENVIRONMENTS}.{environment}' must be an object")

    return environment_selection


def _names(path: Path, container: dict[str, Any], key: str) -> tuple[str, ...]:
    """Return a list of strings from the selection file, or an empty tuple when the key is absent."""
    names = container.get(key, [])
    if not isinstance(names, list) or not all(isinstance(name, str) for name in names):
        raise SelectionError(f"{path}: '{key}' must be a list of strings")

    return tuple(names)
