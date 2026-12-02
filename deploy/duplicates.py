"""Find things that would exist twice once the desired state is applied.

A plugin enabled from two marketplaces, or a skill of the same name in two
places a harness searches, does not fail loudly: the harness lists both and
explicit invocation quietly stops working. So a duplicate is reported as a
conflict before anything is written, and the old source has to be switched
off first.
"""

from __future__ import annotations

from typing import Final

from desired_states import REGISTRATION_CODEX_PLUGIN, DesiredState
from json_documents import JsonDocumentError, load_json_document
from locations import ROOT_CLAUDE, ROOT_CODEX, Locations
from packs import SKILL_FILE_NAME
from registrars import codex_enabled_plugins

# Claude Code settings file, relative to its configuration directory.
_CLAUDE_SETTINGS_FILE: Final = "settings.json"

# Key of the Claude Code settings that enables plugins.
_CLAUDE_ENABLED_PLUGINS_KEY: Final = "enabledPlugins"

# Directory of standalone skills below a harness root.
_SKILLS_DIRECTORY: Final = "skills"

# Second place below the user home where Codex looks for skills.
_SHARED_SKILLS_DIRECTORY: Final = ".agents/skills"


def find_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return every duplicate the desired state would create, one sentence each."""
    return [
        *_claude_plugin_duplicates(desired_state, locations),
        *_codex_plugin_duplicates(desired_state, locations),
        *_codex_skill_duplicates(desired_state, locations),
    ]


def _claude_plugin_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return the plugins Claude Code would have enabled from two marketplaces."""
    desired_selectors = {
        json_key.key_path[1]
        for json_key in desired_state.json_keys
        if json_key.root_key == ROOT_CLAUDE and json_key.key_path[0] == _CLAUDE_ENABLED_PLUGINS_KEY
    }
    try:
        settings = load_json_document(locations.path_of(ROOT_CLAUDE, _CLAUDE_SETTINGS_FILE))
    except JsonDocumentError:
        # The planner reports the unreadable file itself.
        return []

    _is_found, enabled_plugins = settings.value_at((_CLAUDE_ENABLED_PLUGINS_KEY,))
    if not isinstance(enabled_plugins, dict):
        return []

    enabled_selectors = [selector for selector, is_enabled in enabled_plugins.items() if is_enabled is True]
    return _plugin_duplicates("Claude Code", desired_selectors, enabled_selectors)


def _codex_plugin_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return the plugins Codex would have enabled from two marketplaces."""
    desired_selectors = {
        registration.name
        for registration in desired_state.registrations
        if registration.kind == REGISTRATION_CODEX_PLUGIN
    }
    return _plugin_duplicates("Codex", desired_selectors, codex_enabled_plugins(locations))


def _plugin_duplicates(harness_label: str, desired_selectors: set[str], enabled_selectors: list[str]) -> list[str]:
    """Return a sentence for each enabled plugin that shares its name with a desired one from elsewhere."""
    desired_names = {selector.partition("@")[0] for selector in desired_selectors}
    return [
        f"{harness_label} already has plugin {selector} enabled; disable it before deploying a plugin of the same name"
        for selector in enabled_selectors
        if selector not in desired_selectors and selector.partition("@")[0] in desired_names
    ]


def _codex_skill_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return the standalone skills Codex would find in two places."""
    desired_skill_names = {
        relative_path.split("/")[1]
        for root_key, relative_path in desired_state.files
        if (
            root_key == ROOT_CODEX and
            relative_path.startswith(_SKILLS_DIRECTORY + "/") and
            relative_path.endswith("/" + SKILL_FILE_NAME)
        )
    }
    shared_directory = locations.user_home / _SHARED_SKILLS_DIRECTORY
    return [
        f"{shared_directory / skill_name}: Codex would find skill {skill_name} twice; remove one of the two"
        for skill_name in sorted(desired_skill_names)
        if (shared_directory / skill_name / SKILL_FILE_NAME).is_file()
    ]
