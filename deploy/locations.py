"""Resolve the directories the deploy tool writes into.

Every managed path is expressed as a root key plus a path relative to that
root, so that an install record stays valid when a root moves and so that the
same code can target a real home or a throw-away one in a test.

Each root can be redirected with the environment variable the owning product
itself honours, which keeps the tool and the product looking at the same place.
Paseo is the exception: it takes its home as a command-line option, so the tool
hands a redirected Paseo root to every Paseo command it runs.
"""

from __future__ import annotations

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

# Root key of the Paseo home directory.
ROOT_PASEO: Final = "paseo"

# Every root key, in the order they are reported.
ROOT_KEYS: Final = (ROOT_ADF, ROOT_CLAUDE, ROOT_CODEX, ROOT_PASEO)

# Environment variable that redirects each root, and the directory under the user home it defaults to.
_ROOT_SOURCES: Final = {
    ROOT_ADF: ("ADF_HOME", ".adf"),
    ROOT_CLAUDE: ("CLAUDE_CONFIG_DIR", ".claude"),
    ROOT_CODEX: ("CODEX_HOME", ".codex"),
    ROOT_PASEO: ("PASEO_HOME", ".paseo"),
}

# Generated artifacts, relative to the framework root.
DIST_DIRECTORY: Final = "dist"

# Scripts of the installed packs that are run through the launcher, relative to the framework root.
RUNTIME_PACKS_DIRECTORY: Final = "dist/packs"

# Facts about the installed harnesses that the launcher hands to the scripts, relative to the framework root.
HARNESS_FACTS_PATH: Final = "dist/harnesses.json"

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

# What the last deploy replaced, kept for one rollback, relative to the framework root.
PREVIOUS_DIRECTORY: Final = "state/deploy/previous"


@dataclass(frozen=True)
class Locations:
    """The resolved root directories."""

    # Absolute directory of each root, keyed by root key.
    roots: dict[str, Path]

    # Home directory of the user, used to write portable paths into hook commands.
    user_home: Path

    def path_of(self, root_key: str, relative_path: str) -> Path:
        """Return the absolute path of a managed path."""
        return self.roots[root_key] / relative_path

    def adf_path(self, relative_path: str) -> Path:
        """Return the absolute path of a path below the framework root."""
        return self.path_of(ROOT_ADF, relative_path)

    def is_default_root(self, root_key: str) -> bool:
        """Return whether a root is where its product looks without being told."""
        return self.roots[root_key] == self.user_home / _ROOT_SOURCES[root_key][1]


def resolve_locations(environment: Mapping[str, str], user_home: Path) -> Locations:
    """Resolve every root from the environment, falling back to the user home."""
    roots: dict[str, Path] = {}
    for root_key, (variable_name, default_directory) in _ROOT_SOURCES.items():
        configured_directory = environment.get(variable_name, "")
        roots[root_key] = (Path(configured_directory) if configured_directory else user_home / default_directory)

    return Locations(roots=roots, user_home=user_home)
