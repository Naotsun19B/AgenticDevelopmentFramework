"""Register generated marketplaces and plugins with the harnesses.

Registration goes through each harness's own command line, because that is
the door the product documents and keeps consistent. Whether something is
registered is read from the files those commands maintain; that is faster
than asking the command, and reading cannot disturb a running session.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import tomllib
from collections.abc import Callable
from pathlib import Path
from typing import Any, Final

from desired_states import (
    REGISTRATION_CLAUDE_MARKETPLACE,
    REGISTRATION_CODEX_MARKETPLACE,
    REGISTRATION_CODEX_PLUGIN,
    Registration,
)
from harness_adapters import adapter_of, pack_harnesses
from locations import ROOT_CLAUDE, ROOT_CODEX, Locations

# Marketplaces Claude Code knows, relative to its configuration directory.
_CLAUDE_KNOWN_MARKETPLACES_FILE: Final = "plugins/known_marketplaces.json"

# Codex configuration, relative to its home directory.
_CODEX_CONFIG_FILE: Final = "config.toml"

# Plugin copies Codex keeps, relative to its home directory.
_CODEX_PLUGIN_CACHE_DIRECTORY: Final = "plugins/cache"

# Prefix Windows puts in front of a path to lift its length limit. Codex stores marketplace paths with it.
_EXTENDED_PATH_PREFIX: Final = "\\\\?\\"

# Runs a command line, in a folder when one is given as ``working_directory``, and returns its exit code
# and combined output.
CommandRunner = Callable[..., tuple[int, str]]


class RegistrationError(Exception):
    """Raised when a harness refuses a registration or cannot be reached."""


def run_command(command_line: list[str], working_directory: Path | None = None) -> tuple[int, str]:
    """Run a command line, in a folder when one is given, and return its exit code and combined output."""
    try:
        completed_process = subprocess.run(
            command_line,
            cwd=working_directory,
            check=False,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
    except OSError as error:
        return (1, str(error))

    return (completed_process.returncode, completed_process.stdout + completed_process.stderr)


class Registrar:
    """Inspects and changes registrations with Claude Code and Codex."""

    def __init__(
        self,
        locations: Locations,
        commands: dict[str, tuple[str, ...]],
        command_runner: CommandRunner = run_command,
    ) -> None:
        # Where the harness directories are.
        self._locations = locations

        # Command line that starts each harness's CLI, for the harnesses the user configured one for.
        self._commands = commands

        # Runs a command line. Replaced in tests.
        self._command_runner = command_runner

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""
        if registration.kind == REGISTRATION_CLAUDE_MARKETPLACE:
            marketplace = self._claude_marketplaces().get(registration.name, {})
            return is_same_path(marketplace.get("installLocation", ""), registration.detail)

        if registration.kind == REGISTRATION_CODEX_MARKETPLACE:
            marketplace = self._codex_config().get("marketplaces", {}).get(registration.name, {})
            return is_same_path(marketplace.get("source", ""), registration.detail)

        plugin_name, _separator, marketplace_name = registration.name.partition("@")
        cache_directory = self._locations.path_of(
            ROOT_CODEX,
            f"{_CODEX_PLUGIN_CACHE_DIRECTORY}/{marketplace_name}/{plugin_name}/{registration.detail}",
        )
        return self.is_present(registration) and cache_directory.is_dir()

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""
        if registration.kind == REGISTRATION_CLAUDE_MARKETPLACE:
            return registration.name in self._claude_marketplaces()

        if registration.kind == REGISTRATION_CODEX_MARKETPLACE:
            return registration.name in self._codex_config().get("marketplaces", {})

        plugin = self._codex_config().get("plugins", {}).get(registration.name, {})
        return bool(plugin.get("enabled", False))

    def add(self, registration: Registration) -> None:
        """Make or refresh a registration, and check that it took effect."""
        if registration.kind == REGISTRATION_CODEX_PLUGIN:
            self._run(registration, ["plugin", "add", registration.name])
        else:
            # A marketplace registered under the same name from another place has to go first.
            if self.is_present(registration):
                self._run(registration, ["plugin", "marketplace", "remove", registration.name])

            self._run(registration, ["plugin", "marketplace", "add", registration.detail])

        if not self.is_current(registration):
            raise RegistrationError(f"{registration.kind} {registration.name}: the command succeeded but had no effect")

    def remove(self, registration: Registration) -> None:
        """Undo a registration."""
        if registration.kind == REGISTRATION_CODEX_PLUGIN:
            self._run(registration, ["plugin", "remove", registration.name])
        else:
            self._run(registration, ["plugin", "marketplace", "remove", registration.name])

    def _run(self, registration: Registration, harness_arguments: list[str]) -> None:
        """Run a harness command and raise when it fails."""
        harness = _harness_of_kind(registration.kind)
        command = self._commands.get(harness)
        if command is None:
            executable_path = shutil.which(harness)
            if executable_path is None:
                raise RegistrationError(
                    f"the '{harness}' command was not found; set commands.{harness} in the selection file"
                )

            command = (executable_path,)

        command_line = [*command, *harness_arguments]
        exit_code, output = self._command_runner(command_line)
        if exit_code != 0:
            raise RegistrationError(f"{' '.join(command_line)} failed with exit code {exit_code}:\n{output.strip()}")

    def _claude_marketplaces(self) -> dict[str, Any]:
        """Return the marketplaces Claude Code knows, keyed by name."""
        marketplaces_path = self._locations.path_of(ROOT_CLAUDE, _CLAUDE_KNOWN_MARKETPLACES_FILE)
        try:
            marketplaces = json.loads(marketplaces_path.read_text(encoding="utf-8"))
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            # Nothing readable means nothing registered; the harness command reports real damage itself.
            return {}

        return (marketplaces if isinstance(marketplaces, dict) else {})

    def _codex_config(self) -> dict[str, Any]:
        """Return the Codex configuration."""
        # Nothing readable means nothing registered; the harness command reports real damage itself.
        return codex_config(self._locations)


class RoutedRegistrar:
    """Hands each registration to the registrar that knows its kind."""

    def __init__(self, default_registrar: Registrar, registrars_by_kind: dict[str, Any]) -> None:
        # Registrar of every kind that has no registrar of its own.
        self._default_registrar = default_registrar

        # Registrar of each kind that has one of its own.
        self._registrars_by_kind = registrars_by_kind

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""
        return self._registrar_of(registration).is_current(registration)

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""
        return self._registrar_of(registration).is_present(registration)

    def add(self, registration: Registration) -> None:
        """Make or refresh a registration."""
        self._registrar_of(registration).add(registration)

    def remove(self, registration: Registration) -> None:
        """Undo a registration."""
        self._registrar_of(registration).remove(registration)

    def _registrar_of(self, registration: Registration) -> Any:
        """Return the registrar that handles a registration."""
        return self._registrars_by_kind.get(registration.kind, self._default_registrar)


def _harness_of_kind(registration_kind: str) -> str:
    """Return the harness whose command line makes a kind of registration."""
    for harness in pack_harnesses():
        if registration_kind in adapter_of(harness).registration_kinds:
            return harness

    raise RegistrationError(f"no harness makes the registration kind '{registration_kind}'")


def codex_config(locations: Locations) -> dict[str, Any]:
    """Return the Codex configuration, or an empty one when it is missing or cannot be read as TOML."""
    config_path = locations.path_of(ROOT_CODEX, _CODEX_CONFIG_FILE)
    try:
        return tomllib.loads(config_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, tomllib.TOMLDecodeError):
        return {}


def codex_enabled_plugins(locations: Locations) -> list[str]:
    """Return the "<plugin>@<marketplace>" names Codex has enabled."""
    plugins = codex_config(locations).get("plugins", {})
    return [selector for selector, plugin in plugins.items() if isinstance(plugin, dict) and plugin.get("enabled")]


def read_json_object(file_path: Path) -> dict[str, Any]:
    """Return the object a JSON file holds, or an empty one when it is missing or unreadable."""
    try:
        parsed_content = json.loads(file_path.read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}

    return (parsed_content if isinstance(parsed_content, dict) else {})


def is_same_path(first_path: str, second_path: str) -> bool:
    """Return whether two path strings name the same location, whatever their spelling."""
    if not first_path or not second_path:
        return False

    return _normalised(first_path) == _normalised(second_path)


def _normalised(path: str) -> str:
    """Return a path in a form that compares equal for every spelling of the same location."""
    plain_path = path.removeprefix(_EXTENDED_PATH_PREFIX)
    return os.path.normcase(os.path.normpath(str(Path(plain_path))))
