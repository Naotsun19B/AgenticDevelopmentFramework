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
from collections.abc import Callable
from pathlib import Path
from typing import Any, Final

from desired_states import Registration
from harness_adapters import HarnessRegistrar, adapter_of, pack_harnesses
from locations import Locations

# Prefix Windows puts in front of a path to lift its length limit. A harness may store paths with it.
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


class HarnessCommand:
    """Runs the command line of one harness, the door through which registrations are made."""

    def __init__(self, harness: str, command: tuple[str, ...] | None, command_runner: CommandRunner) -> None:
        # Name of the harness, which is also the name its command is found under on the search path.
        self._harness = harness

        # Command line that starts the harness's CLI, or None to look the command up on the search path.
        self._command = command

        # Runs a command line. Replaced in tests.
        self._command_runner = command_runner

    def run(self, harness_arguments: list[str]) -> None:
        """Run the harness's command with some arguments and raise when it fails."""
        command = self._command
        if command is None:
            executable_path = shutil.which(self._harness)
            if executable_path is None:
                raise RegistrationError(
                    f"the '{self._harness}' command was not found; set commands.{self._harness} in the selection file"
                )

            command = (executable_path,)

        command_line = [*command, *harness_arguments]
        exit_code, output = self._command_runner(command_line)
        if exit_code != 0:
            raise RegistrationError(f"{' '.join(command_line)} failed with exit code {exit_code}:\n{output.strip()}")


class Registrar:
    """Inspects and changes registrations with the harnesses, each through the registrar of its harness."""

    def __init__(
        self,
        locations: Locations,
        commands: dict[str, tuple[str, ...]],
        command_runner: CommandRunner = run_command,
    ) -> None:
        # Registrar of each kind of registration, from the adapter of the harness that makes that kind.
        self._registrars_by_kind: dict[str, HarnessRegistrar] = {}
        for harness in pack_harnesses():
            harness_command = HarnessCommand(harness, commands.get(harness), command_runner)
            self._registrars_by_kind.update(adapter_of(harness).registrars(locations, harness_command))

    def is_current(self, registration: Registration) -> bool:
        """Return whether the registration exists exactly as described."""
        return self._registrar_of(registration).is_current(registration)

    def is_present(self, registration: Registration) -> bool:
        """Return whether something is registered under the registration's name."""
        return self._registrar_of(registration).is_present(registration)

    def add(self, registration: Registration) -> None:
        """Make or refresh a registration, and check that it took effect."""
        harness_registrar = self._registrar_of(registration)
        harness_registrar.add(registration)
        if not harness_registrar.is_current(registration):
            raise RegistrationError(f"{registration.kind} {registration.name}: the command succeeded but had no effect")

    def remove(self, registration: Registration) -> None:
        """Undo a registration."""
        self._registrar_of(registration).remove(registration)

    def _registrar_of(self, registration: Registration) -> HarnessRegistrar:
        """Return the registrar of the harness that makes a registration's kind."""
        harness_registrar = self._registrars_by_kind.get(registration.kind)
        if harness_registrar is None:
            raise RegistrationError(f"no harness makes the registration kind '{registration.kind}'")

        return harness_registrar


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
