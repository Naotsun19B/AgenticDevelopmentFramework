"""Resolve the directories the deploy tool writes into.

Every managed path is expressed as a root key plus a path relative to that
root, so that an install record stays valid when a root moves and so that the
same code can target a real home or a throw-away one in a test.

Each root can be redirected with the environment variable the owning product
itself honours, which keeps the tool and the product looking at the same place.
The Antigravity override only redirects deployment, for staging and tests.
Paseo and VS Code are the exceptions: they take their directory as a
command-line option, so the tool hands a redirected root to every command of
theirs it runs. The variable that redirects the VS Code root is the tool's own.
"""

from __future__ import annotations

import sys
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Root key of the framework's own user data area.
ROOT_ADF: Final = "adf"

# Root key of the Claude Code configuration directory.
ROOT_CLAUDE: Final = "claude"

# Root key of the Codex home directory.
ROOT_CODEX: Final = "codex"

# Root key of the Google Antigravity home directory.
ROOT_ANTIGRAVITY: Final = "antigravity"

# Root key of the GitHub Copilot CLI home directory.
ROOT_COPILOT: Final = "copilot"

# Root key of the Paseo home directory.
ROOT_PASEO: Final = "paseo"

# Root key of the directory in which VS Code keeps the settings of its user and of its profiles.
ROOT_VSCODE: Final = "vscode"

# Root key of the home directory a Muse agent works in. Its workspace, custom
# skills and instruction file all hang below this one directory.
ROOT_MUSE: Final = "muse"

# Every root key, in the order they are reported.
ROOT_KEYS: Final = (
    ROOT_ADF, ROOT_CLAUDE, ROOT_CODEX, ROOT_ANTIGRAVITY, ROOT_COPILOT, ROOT_PASEO, ROOT_VSCODE, ROOT_MUSE
)

# Environment variable that redirects each root, and the directory under the user home it defaults to.
_ROOT_SOURCES: Final = {
    ROOT_ADF: ("ADF_HOME", ".adf"),
    ROOT_CLAUDE: ("CLAUDE_CONFIG_DIR", ".claude"),
    ROOT_CODEX: ("CODEX_HOME", ".codex"),
    ROOT_ANTIGRAVITY: ("ADF_ANTIGRAVITY_HOME", ".gemini"),
    ROOT_COPILOT: ("COPILOT_HOME", ".copilot"),
    ROOT_PASEO: ("PASEO_HOME", ".paseo"),
    # Muse keeps its workspace and instruction file directly below the home
    # directory, so the root is the home directory itself. The variable is the
    # tool's own: Muse does not read it, it only redirects a test deploy.
    ROOT_MUSE: ("ADF_MUSE_HOME", "."),
}

# Environment variable that redirects the VS Code root. Its default depends on the platform.
_VSCODE_VARIABLE: Final = "ADF_VSCODE_USER_DIRECTORY"

# The VS Code user directory, relative to the place a platform keeps application settings in.
_VSCODE_USER_DIRECTORY: Final = "Code/User"

# Generated artifacts, relative to the framework root.
DIST_DIRECTORY: Final = "dist"

# Scripts of the installed packs that are run through the launcher, relative to the framework root.
RUNTIME_PACKS_DIRECTORY: Final = "dist/packs"

# Facts about the installed harnesses that the launcher hands to the scripts, relative to the framework root.
HARNESS_FACTS_PATH: Final = "dist/harnesses.json"

# Facts about this machine that code outside the launcher reads, relative to the framework root: the command
# that starts Python ({"python": "python3"}), for a Paseo plugin or a VS Code extension that runs a pack script.
RUNTIME_FACTS_PATH: Final = "dist/runtime.json"

# Generated Paseo plugins, one folder each, relative to the framework root. Paseo runs them from here.
PASEO_PLUGINS_DIRECTORY: Final = "dist/paseo/plugins"

# The launcher, relative to the framework root. Hook definitions point at this fixed path.
LAUNCHER_PATH: Final = "bin/adf_launch.py"

# Install selection, relative to the framework root.
SELECTION_PATH: Final = "config/deploy.json"

# Record of what the last deploy wrote, relative to the framework root.
RECORD_PATH: Final = "state/deploy/install-record.json"

# Record of a deploy that has started but not finished, relative to the framework root.
PENDING_RECORD_PATH: Final = "state/deploy/install-record.pending.json"

# Which content of each Paseo plugin the daemon was last made to load, relative to the framework root.
PASEO_LOADED_PATH: Final = "state/deploy/paseo-plugins.json"

# Folders in which Paseo plugins are checked before they are written, relative to the framework root.
PASEO_CHECK_DIRECTORY: Final = "state/deploy/check/paseo"

# Generated VS Code extensions, one folder each, relative to the framework root. They are packaged from here.
VSCODE_EXTENSIONS_DIRECTORY: Final = "dist/vscode/extensions"

# Generated Muse environment panels, one folder each, relative to the framework root. Nothing
# registers them with the app; the agent builds spaces, widgets and schedules from these materials.
MUSE_PANELS_DIRECTORY: Final = "dist/muse/environment"

# Which content of each VS Code extension was last installed, relative to the framework root.
VSCODE_INSTALLED_PATH: Final = "state/deploy/vscode-extensions.json"

# Folders in which VS Code extensions are packaged before they are written, relative to the framework root.
VSCODE_CHECK_DIRECTORY: Final = "state/deploy/check/vscode"

# Files the user keeps on this machine for the things that are built here, relative to the framework root.
ASSETS_DIRECTORY: Final = "assets"

# The user's own VS Code profile layers, one folder per layer of the repository, relative to the framework root.
# They carry the settings and keybindings the user wants deployed. The folders are the user's: the tool reads
# them and never writes them.
VSCODE_USER_LAYERS_DIRECTORY: Final = "config/vscode"

# Rules the user wants every session of every harness to follow, relative to the framework root.
# The file is the user's: the tool reads it and never writes it.
KNOWLEDGE_RULES_PATH: Final = "knowledge/rules.md"

# Index of the lessons the user keeps for sessions to read when they need one, relative to the framework root.
# The file is the user's: the tool reads it and never writes it.
KNOWLEDGE_LESSON_INDEX_PATH: Final = "knowledge/lessons/index.md"

# What the last deploy replaced, kept for one rollback, relative to the framework root.
PREVIOUS_DIRECTORY: Final = "state/deploy/previous"


@dataclass(frozen=True)
class Locations:
    """The resolved root directories."""

    # Absolute directory of each root, keyed by root key.
    roots: dict[str, Path]

    # Home directory of the user, used to write portable paths into hook commands.
    user_home: Path

    # Where each root is when nothing redirects it, keyed by root key.
    default_roots: dict[str, Path]

    def path_of(self, root_key: str, relative_path: str) -> Path:
        """Return the absolute path of a managed path."""
        return self.roots[root_key] / relative_path

    def adf_path(self, relative_path: str) -> Path:
        """Return the absolute path of a path below the framework root."""
        return self.path_of(ROOT_ADF, relative_path)

    def is_default_root(self, root_key: str) -> bool:
        """Return whether a root is where its product looks without being told."""
        return self.roots[root_key] == self.default_roots[root_key]


def resolve_locations(environment: Mapping[str, str], user_home: Path) -> Locations:
    """Resolve every root from the environment, falling back to the user home."""
    default_roots = {
        root_key: user_home / default_directory
        for root_key, (_variable_name, default_directory) in _ROOT_SOURCES.items()
    }
    default_roots[ROOT_VSCODE] = _settings_directory(environment, user_home) / _VSCODE_USER_DIRECTORY
    variable_names = {root_key: variable_name for root_key, (variable_name, _directory) in _ROOT_SOURCES.items()}
    variable_names[ROOT_VSCODE] = _VSCODE_VARIABLE
    roots: dict[str, Path] = {}
    for root_key in ROOT_KEYS:
        configured_directory = environment.get(variable_names[root_key], "")
        roots[root_key] = (Path(configured_directory) if configured_directory else default_roots[root_key])

    return Locations(roots=roots, user_home=user_home, default_roots=default_roots)


def _settings_directory(environment: Mapping[str, str], user_home: Path) -> Path:
    """Return the directory in which this platform keeps the settings of applications."""
    if sys.platform == "win32":
        roaming_directory = environment.get("APPDATA", "")
        return (Path(roaming_directory) if roaming_directory else user_home / "AppData" / "Roaming")

    if sys.platform == "darwin":
        return user_home / "Library" / "Application Support"

    config_directory = environment.get("XDG_CONFIG_HOME", "")
    return (Path(config_directory) if config_directory else user_home / ".config")
