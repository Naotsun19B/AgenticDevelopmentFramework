"""Decide whether a piece of work goes to an external worker, and run that worker.

Some work of a round can be handed to an external worker: a different agent,
started as a separate process, that works on the same project. Whether that
happens is the user's choice, made once and per area of work.

Usage:

    delegation.py worker <area> --host <harness>
        Print who does the work of that area in a session of that harness:
        "external <name>" or "self (<reason>)". Anything but "external" means
        the asking session does the work itself. The exit code is always 0.

    delegation.py run <area> --host <harness> --project-root <directory>
        Run the external worker on the work packet read from standard input
        and pass its answer through. Exits with the worker's exit code.

    delegation.py status
        Show the settings and which external workers are available.

    delegation.py set <self | name of an external worker>
        Choose who does the delegated work. The choices per area are kept.

    delegation.py enable <area>...
    delegation.py disable <area>...
        Turn single areas on or off.

The settings are one per user and live in the user data area, so every harness
and every project reads the same choice. Without settings nothing is handed
over. An external worker is never used from a session of its own kind.

A worker is started with its command from the search path. Where that command
is a wrapper that does not pass standard input on, the work packet never
arrives; the settings can then name the command line to start instead, as a
list under "commands" and the worker's name.
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Worker name that keeps the work in the asking session.
WORKER_SELF: Final = "self"

# First word of the "worker" answer when an external worker does the work.
ANSWER_EXTERNAL: Final = "external"

# Areas of work that can be handed over, with what each one covers.
AREAS: Final = {
    "build": "build verification of a project that is not built by a dedicated role, with minimal fixes",
    "test": "running the command and code-check items of a test round",
    "fix": "small fixes of one or two files in a test round",
}

# Exit code for a command line this script cannot act on.
EXIT_USAGE: Final = 2

# Environment variable that moves the user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
_USER_DATA_DIRECTORY: Final = ".adf"

# Settings of this pack, relative to the user data area.
_CONFIG_PATH: Final = "config/workflow.json"

# Key of the settings that holds everything about handing work over.
_KEY_DELEGATION: Final = "delegation"

# Key below it that names the worker.
_KEY_WORKER: Final = "worker"

# Key below it that maps each area to whether it is handed over.
_KEY_AREAS: Final = "areas"

# Key below it that maps the name of a worker to the command line that starts it.
_KEY_COMMANDS: Final = "commands"

# Stands for the project root in the arguments of an external worker.
_PROJECT_ROOT_VARIABLE: Final = "{project_root}"


@dataclass(frozen=True)
class ExternalWorker:
    """An agent that can work on a project as a separate process."""

    # Command that starts the worker, looked up on the search path.
    executable: str

    # Arguments that make it read a work packet from standard input and write only inside the project.
    arguments: tuple[str, ...]

    # Harness the worker itself is. A session of that harness does not use it.
    harness: str


@dataclass(frozen=True)
class DelegationSettings:
    """The user's choice of who does the delegated work."""

    # Name of the external worker, or the name that keeps the work in the asking session.
    worker: str

    # Areas the user turned off. Every other area is on.
    disabled_areas: frozenset[str]

    # Command line that starts the chosen worker in place of its command from the search path, or empty.
    worker_command: tuple[str, ...] = ()


# External workers by name.
EXTERNAL_WORKERS: Final = {
    "codex": ExternalWorker(
        executable="codex",
        arguments=("exec", "--ephemeral", "-C", _PROJECT_ROOT_VARIABLE, "-"),
        harness="codex",
    ),
}

# Finds a command on the search path and returns its full path, or None.
ExecutableFinder = Callable[[str], str | None]


def config_path() -> Path:
    """Return the path of this pack's settings in the user data area."""
    configured_directory = os.environ.get(_USER_DATA_VARIABLE, "")
    user_data_directory = (Path(configured_directory) if configured_directory else Path.home() / _USER_DATA_DIRECTORY)
    return user_data_directory / _CONFIG_PATH


def load_config() -> dict[str, object]:
    """Return the stored settings, or an empty mapping when there are none or they cannot be read."""
    try:
        stored_config = json.loads(config_path().read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}

    return (stored_config if isinstance(stored_config, dict) else {})


def delegation_settings(config: dict[str, object]) -> DelegationSettings:
    """Return the choice the settings hold. Without settings the asking session does all the work."""
    delegation = config.get(_KEY_DELEGATION)
    stored_delegation = (delegation if isinstance(delegation, dict) else {})
    worker = stored_delegation.get(_KEY_WORKER)
    stored_areas = stored_delegation.get(_KEY_AREAS)
    disabled_areas = frozenset(
        area
        for area in AREAS
        if isinstance(stored_areas, dict) and stored_areas.get(area) is False
    )
    return DelegationSettings(
        worker=(worker if isinstance(worker, str) else WORKER_SELF),
        disabled_areas=disabled_areas,
        worker_command=_configured_command(stored_delegation.get(_KEY_COMMANDS), worker),
    )


def _configured_command(stored_commands: object, worker: object) -> tuple[str, ...]:
    """Return the command line the settings name for a worker, or an empty tuple when they name none."""
    if not isinstance(stored_commands, dict) or not isinstance(worker, str):
        return ()

    command = stored_commands.get(worker)
    is_usable = (
        isinstance(command, list) and
        len(command) > 0 and
        all(isinstance(part, str) and part != "" for part in command)
    )
    return (tuple(command) if is_usable else ())


def start_command(worker: ExternalWorker, configured_command: tuple[str, ...]) -> tuple[str, ...]:
    """Return the command line that starts a worker, before the arguments of one run.

    It is the worker's own command unless the settings name another one. Its
    first part is looked up on the search path either way.
    """
    return (configured_command if configured_command else (worker.executable,))


def decide(
    settings: DelegationSettings,
    area: str,
    host_harness: str,
    find_executable: ExecutableFinder,
) -> tuple[bool, str]:
    """Return whether an external worker does the work of an area and its name; otherwise the reason it does not."""
    if settings.worker == WORKER_SELF:
        return (False, "no external worker is configured")

    worker = EXTERNAL_WORKERS.get(settings.worker)
    if worker is None:
        return (False, f"unknown worker '{settings.worker}'")

    if area in settings.disabled_areas:
        return (False, f"the area '{area}' is off")

    if worker.harness == host_harness:
        return (False, f"{settings.worker} is the harness that is asking")

    program = start_command(worker, settings.worker_command)[0]
    if find_executable(program) is None:
        return (False, f"the '{program}' command was not found")

    return (True, settings.worker)


def main(arguments: list[str]) -> int:
    """Run one command and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    if parsed_arguments.command == "status":
        return _print_status()

    if parsed_arguments.command == "set":
        return _store_worker(parsed_arguments.worker)

    if parsed_arguments.command in ("enable", "disable"):
        return _store_areas(parsed_arguments.areas, is_enabled=(parsed_arguments.command == "enable"))

    settings = delegation_settings(load_config())
    is_external, name_or_reason = decide(
        settings,
        parsed_arguments.area,
        parsed_arguments.host,
        shutil.which,
    )
    if parsed_arguments.command == "worker":
        answer = (f"{ANSWER_EXTERNAL} {name_or_reason}" if is_external else f"{WORKER_SELF} ({name_or_reason})")
        print(answer)
        return 0

    if not is_external:
        print(f"error: no external worker to run: {name_or_reason}", file=sys.stderr)
        return EXIT_USAGE

    return _run_worker(EXTERNAL_WORKERS[name_or_reason], settings.worker_command, parsed_arguments.project_root)


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(
        prog="delegation",
        description="Choose and run the external worker of a round.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    worker_parser = commands.add_parser("worker", help="print who does the work of an area")
    worker_parser.add_argument("area", choices=tuple(AREAS))
    worker_parser.add_argument("--host", required=True, help="harness of the asking session")
    run_parser = commands.add_parser("run", help="run the external worker on the work packet from standard input")
    run_parser.add_argument("area", choices=tuple(AREAS))
    run_parser.add_argument("--host", required=True, help="harness of the asking session")
    run_parser.add_argument("--project-root", required=True, help="directory the worker works in")
    commands.add_parser("status", help="show the settings and the available workers")
    set_parser = commands.add_parser("set", help="choose who does the delegated work")
    set_parser.add_argument("worker", choices=(WORKER_SELF, *EXTERNAL_WORKERS))
    for command_name, help_text in (("enable", "hand the given areas over"), ("disable", "keep the given areas")):
        area_parser = commands.add_parser(command_name, help=help_text)
        area_parser.add_argument("areas", nargs="+", choices=tuple(AREAS))

    return parser


def _run_worker(worker: ExternalWorker, configured_command: tuple[str, ...], project_root: str) -> int:
    """Start the worker with this process's standard streams and return its exit code."""
    program, *leading_arguments = start_command(worker, configured_command)
    executable_path = shutil.which(program)
    if executable_path is None:
        print(f"error: the '{program}' command was not found", file=sys.stderr)
        return EXIT_USAGE

    worker_arguments = [
        (project_root if argument == _PROJECT_ROOT_VARIABLE else argument)
        for argument in worker.arguments
    ]
    try:
        completed_process = subprocess.run(
            [executable_path, *leading_arguments, *worker_arguments],
            check=False,
        )
    except OSError as error:
        print(f"error: cannot start {worker.executable}: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _print_status() -> int:
    """Print the settings, what each area does with them, and which external workers can be started."""
    settings_path = config_path()
    settings_note = ("" if settings_path.is_file() else " (not created yet)")
    settings = delegation_settings(load_config())
    print(f"settings : {settings_path}{settings_note}")
    print(f"worker   : {settings.worker}")
    for area, coverage in AREAS.items():
        switch = ("off" if area in settings.disabled_areas else "on")
        print(f"area     : {area} ({switch}; {coverage})")

    stored_delegation = _stored_delegation(load_config())
    for name, worker in EXTERNAL_WORKERS.items():
        configured_command = _configured_command(stored_delegation.get(_KEY_COMMANDS), name)
        program = start_command(worker, configured_command)[0]
        availability = ("available" if shutil.which(program) is not None else "command not found")
        print(f"external : {name} ({availability}; not used from a {worker.harness} session)")
        if configured_command:
            print(f"command  : {name} is started with: {' '.join(configured_command)}")

    return 0


def _store_worker(worker: str) -> int:
    """Store the worker, keeping every other setting of the file."""
    config = load_config()
    updated_delegation = _stored_delegation(config)
    updated_delegation[_KEY_WORKER] = worker
    return _save_delegation(config, updated_delegation)


def _store_areas(areas: list[str], is_enabled: bool) -> int:
    """Store whether the given areas are handed over, keeping every other setting of the file."""
    config = load_config()
    updated_delegation = _stored_delegation(config)
    stored_areas = updated_delegation.get(_KEY_AREAS)
    updated_areas = (dict(stored_areas) if isinstance(stored_areas, dict) else {})
    for area in areas:
        updated_areas[area] = is_enabled

    updated_delegation[_KEY_AREAS] = updated_areas
    return _save_delegation(config, updated_delegation)


def _stored_delegation(config: dict[str, object]) -> dict[str, object]:
    """Return a copy of the stored delegation settings that can be changed."""
    delegation = config.get(_KEY_DELEGATION)
    return (dict(delegation) if isinstance(delegation, dict) else {})


def _save_delegation(config: dict[str, object], delegation: dict[str, object]) -> int:
    """Write the settings with the given delegation part and print the resulting status."""
    config[_KEY_DELEGATION] = delegation
    settings_path = config_path()
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return _print_status()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
