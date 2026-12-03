"""Describe everything a deploy should leave on the machine.

The desired state is built in memory from the sources and the selection. It
names four kinds of things, because they are owned and undone differently:

- files the tool writes as a whole,
- single keys in JSON settings files it shares with the user,
- single items it appends to lists in such files,
- registrations made through a harness's own command line.

Nothing here touches the disk. Comparing the desired state with the machine,
and changing the machine, are separate steps.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

from generators import HOOK_EVENTS, MARKETPLACE_NAME, build_artifacts, build_runtime_artifacts, hook_group_of
from locations import (
    DIST_DIRECTORY,
    HARNESS_FACTS_PATH,
    LAUNCHER_PATH,
    ROOT_ADF,
    ROOT_CLAUDE,
    ROOT_CODEX,
    RUNTIME_PACKS_DIRECTORY,
    Locations,
)
from packs import FACTS_RECORDS_DIRECTORY, FACTS_SESSION, HookDefinition, Pack, Repository
from placeholders import CLAUDE_DIALECT, CODEX_DIALECT

# Registration of the generated marketplace with Claude Code.
REGISTRATION_CLAUDE_MARKETPLACE: Final = "claude-marketplace"

# Registration of the generated marketplace with Codex.
REGISTRATION_CODEX_MARKETPLACE: Final = "codex-marketplace"

# Installation of one generated plugin into Codex.
REGISTRATION_CODEX_PLUGIN: Final = "codex-plugin"

# Directory of the generated artifacts that form a marketplace.
_MARKETPLACE_DIRECTORY: Final = "marketplace"

# Prefix of the generated artifacts that form a marketplace.
_MARKETPLACE_PREFIX: Final = _MARKETPLACE_DIRECTORY + "/"

# Root that receives the artifacts of each harness that are not part of its marketplace.
_HARNESS_ROOTS: Final = {CLAUDE_DIALECT.harness: ROOT_CLAUDE, CODEX_DIALECT.harness: ROOT_CODEX}

# Claude Code settings file, relative to its configuration directory.
_CLAUDE_SETTINGS_FILE: Final = "settings.json"

# Key of the Claude Code settings that enables plugins.
_CLAUDE_ENABLED_PLUGINS_KEY: Final = "enabledPlugins"

# Codex user-level hook definitions, relative to its home directory.
_CODEX_HOOKS_FILE: Final = "hooks.json"

# Seconds Codex waits for a hook. The value is part of what Codex asks the user to trust, so it is fixed.
_CODEX_HOOK_TIMEOUT_SECONDS: Final = 30

# Program that runs the launcher.
_LAUNCHER_INTERPRETER: Final = "python"


@dataclass(frozen=True)
class JsonKey:
    """One key the tool owns inside a JSON file it shares with the user."""

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    file_path: str

    # Keys from the top level down to the owned key.
    key_path: tuple[str, ...]

    # Value the key must have.
    value: Any


@dataclass(frozen=True)
class JsonListItem:
    """One item the tool owns inside a list of a JSON file it shares with the user."""

    # Root the file belongs to.
    root_key: str

    # Path of the file relative to the root.
    file_path: str

    # Keys from the top level down to the list.
    list_path: tuple[str, ...]

    # The item, compared by value.
    item: Any


@dataclass(frozen=True)
class Registration:
    """Something registered through a harness's own command line."""

    # Kind of registration, one of the REGISTRATION_ constants.
    kind: str

    # Marketplace name, or "<plugin>@<marketplace>" for a plugin.
    name: str

    # What must match for the registration to be current: the marketplace
    # directory, or the plugin version.
    detail: str


@dataclass(frozen=True)
class DesiredState:
    """Everything a deploy should leave on the machine."""

    # Content of every file the tool owns, keyed by root key and path relative to that root.
    files: dict[tuple[str, str], bytes]

    # Keys the tool owns in shared JSON files.
    json_keys: tuple[JsonKey, ...]

    # List items the tool owns in shared JSON files.
    json_list_items: tuple[JsonListItem, ...]

    # Registrations with the harnesses, in the order they must be made.
    registrations: tuple[Registration, ...]

    # What was lost or needs the user's attention, one sentence each.
    notes: tuple[str, ...]


# State that leaves nothing of the tool on the machine.
EMPTY_STATE: Final = DesiredState(files={}, json_keys=(), json_list_items=(), registrations=(), notes=())


def build_desired_state(
    repository: Repository,
    harnesses: tuple[str, ...],
    locations: Locations,
    launcher_source: bytes,
) -> DesiredState:
    """Build the desired state for the given packs and skills on the given harnesses."""
    if not harnesses or not (repository.packs or repository.standalone_skills):
        return EMPTY_STATE

    files: dict[tuple[str, str], bytes] = {(ROOT_ADF, LAUNCHER_PATH): launcher_source}
    for relative_path, content in build_runtime_artifacts(repository).items():
        files[(ROOT_ADF, f"{RUNTIME_PACKS_DIRECTORY}/{relative_path}")] = content

    files[(ROOT_ADF, HARNESS_FACTS_PATH)] = _harness_facts_file(repository, harnesses, locations)

    json_keys: list[JsonKey] = []
    json_list_items: list[JsonListItem] = []
    registrations: list[Registration] = []
    notes: list[str] = []
    for harness in harnesses:
        generation_result = build_artifacts(
            repository,
            harness,
            launcher_prefix(locations),
            distribution_root(locations),
        )
        notes.extend(generation_result.notes)
        root_key = _HARNESS_ROOTS[harness]
        for relative_path, content in generation_result.artifacts.items():
            if not relative_path.startswith(_MARKETPLACE_PREFIX):
                files[(root_key, relative_path)] = content
            elif repository.packs:
                files[(ROOT_ADF, f"{DIST_DIRECTORY}/{harness}/{relative_path}")] = content

        if not repository.packs:
            continue

        marketplace_directory = locations.adf_path(f"{DIST_DIRECTORY}/{harness}/{_MARKETPLACE_DIRECTORY}")
        if harness == CLAUDE_DIALECT.harness:
            registrations.append(
                Registration(REGISTRATION_CLAUDE_MARKETPLACE, MARKETPLACE_NAME, str(marketplace_directory))
            )
            json_keys.extend(_claude_plugin_key(pack) for pack in repository.packs)
        elif harness == CODEX_DIALECT.harness:
            registrations.append(
                Registration(REGISTRATION_CODEX_MARKETPLACE, MARKETPLACE_NAME, str(marketplace_directory))
            )
            for pack in repository.packs:
                manifest_path = f"{_MARKETPLACE_PREFIX}plugins/{pack.name}/.codex-plugin/plugin.json"
                version = json.loads(generation_result.artifacts[manifest_path])["version"]
                registrations.append(Registration(REGISTRATION_CODEX_PLUGIN, plugin_selector(pack.name), version))
                json_list_items.extend(_codex_hook_item(pack, hook, locations) for hook in pack.hooks)

    return DesiredState(
        files=files,
        json_keys=tuple(json_keys),
        json_list_items=tuple(json_list_items),
        registrations=tuple(registrations),
        notes=tuple(notes),
    )


def _harness_facts_file(repository: Repository, harnesses: tuple[str, ...], locations: Locations) -> bytes:
    """Return the file through which the launcher learns the facts about the installed harnesses.

    A directory that the sources name relative to the harness's own directory
    is written as the absolute path it has on this machine: the launcher has
    no knowledge of where a harness keeps its files.
    """
    installed_facts: dict[str, Any] = {}
    for harness in sorted(harnesses):
        if harness not in repository.harness_facts:
            continue

        harness_facts = json.loads(json.dumps(repository.harness_facts[harness]))
        session_facts = harness_facts.get(FACTS_SESSION)
        if isinstance(session_facts, dict) and session_facts.get(FACTS_RECORDS_DIRECTORY):
            records_directory = locations.path_of(_HARNESS_ROOTS[harness], session_facts[FACTS_RECORDS_DIRECTORY])
            session_facts[FACTS_RECORDS_DIRECTORY] = records_directory.as_posix()

        installed_facts[harness] = harness_facts

    return (json.dumps({"harnesses": installed_facts}, indent=2) + "\n").encode("utf-8")


def plugin_selector(pack_name: str) -> str:
    """Return the name a harness knows a generated plugin by."""
    return f"{pack_name}@{MARKETPLACE_NAME}"


def launcher_command(locations: Locations, pack_name: str, script_path: str) -> str:
    """Return the command line that runs a pack script through the launcher.

    The launcher is addressed through the home variable when it lies below
    the user home, so that the command text is the same on every machine and
    for every user. Both the POSIX shells and the shell Codex uses on Windows
    expand that variable; neither expands a tilde or the Windows-style
    percent variables reliably.
    """
    return f"{launcher_prefix(locations)} {pack_name} {script_path}"


def launcher_prefix(locations: Locations) -> str:
    """Return the start of every launcher command line: the interpreter and the launcher."""
    return f'{_LAUNCHER_INTERPRETER} "{_portable_path(locations, locations.adf_path(LAUNCHER_PATH))}"'


def distribution_root(locations: Locations) -> str:
    """Return the directory the generated plugins are installed below, as texts name it."""
    return _portable_path(locations, locations.adf_path(DIST_DIRECTORY))


def _portable_path(locations: Locations, path: Path) -> str:
    """Return a path through the home variable when it lies below the user home.

    The text is then the same on every machine and for every user.
    """
    if locations.user_home in path.parents:
        return "$HOME/" + path.relative_to(locations.user_home).as_posix()

    return path.as_posix()


def _claude_plugin_key(pack: Pack) -> JsonKey:
    """Return the settings key that enables a generated plugin in Claude Code."""
    return JsonKey(
        root_key=ROOT_CLAUDE,
        file_path=_CLAUDE_SETTINGS_FILE,
        key_path=(_CLAUDE_ENABLED_PLUGINS_KEY, plugin_selector(pack.name)),
        value=True,
    )


def _codex_hook_item(pack: Pack, hook: HookDefinition, locations: Locations) -> JsonListItem:
    """Return the user-level Codex hook group for one neutral hook.

    Codex ties its trust of a hook to the command text, the timeout, the
    matcher and the position in the list. Everything but the position is
    fixed here, and the script itself is reached through the launcher, so
    updating a pack never asks the user to approve the hook again.
    """
    handler = {
        "type": "command",
        "command": launcher_command(locations, pack.name, hook.script),
        "timeout": _CODEX_HOOK_TIMEOUT_SECONDS,
    }
    return JsonListItem(
        root_key=ROOT_CODEX,
        file_path=_CODEX_HOOKS_FILE,
        list_path=("hooks", HOOK_EVENTS[hook.event]),
        item=hook_group_of(CODEX_DIALECT.harness, hook, handler),
    )
