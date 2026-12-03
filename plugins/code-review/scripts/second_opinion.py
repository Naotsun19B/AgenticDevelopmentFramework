"""Decide who gives the second opinion of a review, and run an external reviewer.

A review asks for one opinion that is independent of its main reviewers. That
opinion comes either from a role of this pack, run inside the asking session,
or from an external reviewer: a different agent, started as a separate
process, that reads the same files with other eyes.

Usage:

    second_opinion.py provider --host <harness>
        Print who gives the second opinion in a session of that harness:
        "external <name>" or "role (<reason>)". Anything but "external"
        means the role. The exit code is always 0.

    second_opinion.py run --host <harness> --project-root <directory>
        Run the external reviewer on the prompt read from standard input and
        pass its answer through. Exits with the reviewer's exit code.

    second_opinion.py status
        Show the setting and which external reviewers are available.

    second_opinion.py set <role | name of an external reviewer>
        Choose who gives the second opinion.

The setting is one per user and lives in the user data area, so every harness
and every project reads the same choice. An external reviewer is never used
from a session of its own kind: asking oneself is not a second opinion.

A reviewer is started with its command from the search path. Where that
command is a wrapper that does not pass standard input on, the prompt never
arrives; the settings can then name the command line to start instead, as a
list under "commands" and the reviewer's name.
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

# Provider name that selects the role of this pack.
PROVIDER_ROLE: Final = "role"

# First word of the "provider" answer when an external reviewer gives the second opinion.
ANSWER_EXTERNAL: Final = "external"

# Exit code for a command line this script cannot act on.
EXIT_USAGE: Final = 2

# Environment variable that moves the user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
_USER_DATA_DIRECTORY: Final = ".adf"

# Settings of this pack, relative to the user data area.
_CONFIG_PATH: Final = "config/code-review.json"

# Key of the settings that holds everything about the second opinion.
_KEY_SECOND_OPINION: Final = "secondOpinion"

# Key below it that names the provider.
_KEY_PROVIDER: Final = "provider"

# Key below it that maps the name of a reviewer to the command line that starts it.
_KEY_COMMANDS: Final = "commands"

# Stands for the project root in the arguments of an external reviewer.
_PROJECT_ROOT_VARIABLE: Final = "{project_root}"


@dataclass(frozen=True)
class ExternalReviewer:
    """An agent that can review as a separate, read-only process."""

    # Command that starts the reviewer, looked up on the search path.
    executable: str

    # Arguments that make it read a prompt from standard input, without writing to the project.
    arguments: tuple[str, ...]

    # Harness the reviewer itself is. A session of that harness does not use it.
    harness: str


# External reviewers by name.
EXTERNAL_REVIEWERS: Final = {
    "codex": ExternalReviewer(
        executable="codex",
        arguments=("exec", "--sandbox", "read-only", "--ephemeral", "-C", _PROJECT_ROOT_VARIABLE, "-"),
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


def configured_provider(config: dict[str, object]) -> str:
    """Return the provider the settings name. Without a setting, the role gives the second opinion."""
    second_opinion = config.get(_KEY_SECOND_OPINION)
    provider = (second_opinion.get(_KEY_PROVIDER) if isinstance(second_opinion, dict) else None)
    return (provider if isinstance(provider, str) else PROVIDER_ROLE)


def configured_command(config: dict[str, object], provider: str) -> tuple[str, ...]:
    """Return the command line the settings name for a reviewer, or an empty tuple when they name none."""
    second_opinion = config.get(_KEY_SECOND_OPINION)
    stored_commands = (second_opinion.get(_KEY_COMMANDS) if isinstance(second_opinion, dict) else None)
    command = (stored_commands.get(provider) if isinstance(stored_commands, dict) else None)
    is_usable = (
        isinstance(command, list) and
        len(command) > 0 and
        all(isinstance(part, str) and part != "" for part in command)
    )
    return (tuple(command) if is_usable else ())


def start_command(reviewer: ExternalReviewer, reviewer_command: tuple[str, ...]) -> tuple[str, ...]:
    """Return the command line that starts a reviewer, before the arguments of one run.

    It is the reviewer's own command unless the settings name another one. Its
    first part is looked up on the search path either way.
    """
    return (reviewer_command if reviewer_command else (reviewer.executable,))


def decide(
    provider: str,
    host_harness: str,
    find_executable: ExecutableFinder,
    reviewer_command: tuple[str, ...] = (),
) -> tuple[bool, str]:
    """Return whether an external reviewer is used and, if so, its name; otherwise the reason it is not."""
    if provider == PROVIDER_ROLE:
        return (False, "the role is configured")

    reviewer = EXTERNAL_REVIEWERS.get(provider)
    if reviewer is None:
        return (False, f"unknown reviewer '{provider}'")

    if reviewer.harness == host_harness:
        return (False, f"{provider} is the harness that is asking")

    program = start_command(reviewer, reviewer_command)[0]
    if find_executable(program) is None:
        return (False, f"the '{program}' command was not found")

    return (True, provider)


def main(arguments: list[str]) -> int:
    """Run one command and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    if parsed_arguments.command == "status":
        return _print_status()

    if parsed_arguments.command == "set":
        return _set_provider(parsed_arguments.provider)

    config = load_config()
    provider = configured_provider(config)
    reviewer_command = configured_command(config, provider)
    is_external, name_or_reason = decide(provider, parsed_arguments.host, shutil.which, reviewer_command)
    if parsed_arguments.command == "provider":
        answer = (f"{ANSWER_EXTERNAL} {name_or_reason}" if is_external else f"{PROVIDER_ROLE} ({name_or_reason})")
        print(answer)
        return 0

    if not is_external:
        print(f"error: no external reviewer to run: {name_or_reason}", file=sys.stderr)
        return EXIT_USAGE

    return _run_reviewer(EXTERNAL_REVIEWERS[name_or_reason], reviewer_command, parsed_arguments.project_root)


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(
        prog="second_opinion",
        description="Choose and run the second opinion of a review.",
    )
    commands = parser.add_subparsers(dest="command", required=True)
    provider_parser = commands.add_parser("provider", help="print who gives the second opinion")
    provider_parser.add_argument("--host", required=True, help="harness of the asking session")
    run_parser = commands.add_parser("run", help="run the external reviewer on the prompt from standard input")
    run_parser.add_argument("--host", required=True, help="harness of the asking session")
    run_parser.add_argument("--project-root", required=True, help="directory the reviewer works in")
    commands.add_parser("status", help="show the setting and the available reviewers")
    set_parser = commands.add_parser("set", help="choose who gives the second opinion")
    set_parser.add_argument("provider", choices=(PROVIDER_ROLE, *EXTERNAL_REVIEWERS))
    return parser


def _run_reviewer(reviewer: ExternalReviewer, reviewer_command: tuple[str, ...], project_root: str) -> int:
    """Start the reviewer with this process's standard streams and return its exit code."""
    program, *leading_arguments = start_command(reviewer, reviewer_command)
    executable_path = shutil.which(program)
    if executable_path is None:
        print(f"error: the '{program}' command was not found", file=sys.stderr)
        return EXIT_USAGE

    reviewer_arguments = [
        (project_root if argument == _PROJECT_ROOT_VARIABLE else argument)
        for argument in reviewer.arguments
    ]
    try:
        completed_process = subprocess.run(
            [executable_path, *leading_arguments, *reviewer_arguments],
            check=False,
        )
    except OSError as error:
        print(f"error: cannot start {reviewer.executable}: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _print_status() -> int:
    """Print the setting and which external reviewers can be started."""
    settings_path = config_path()
    settings_note = ("" if settings_path.is_file() else " (not created yet)")
    print(f"settings : {settings_path}{settings_note}")
    config = load_config()
    print(f"provider : {configured_provider(config)}")
    for name, reviewer in EXTERNAL_REVIEWERS.items():
        reviewer_command = configured_command(config, name)
        program = start_command(reviewer, reviewer_command)[0]
        availability = ("available" if shutil.which(program) is not None else "command not found")
        print(f"reviewer : {name} ({availability}; not used from a {reviewer.harness} session)")
        if reviewer_command:
            print(f"command  : {name} is started with: {' '.join(reviewer_command)}")

    return 0


def _set_provider(provider: str) -> int:
    """Store the provider, keeping every other setting of the file."""
    config = load_config()
    second_opinion = config.get(_KEY_SECOND_OPINION)
    updated_second_opinion = (dict(second_opinion) if isinstance(second_opinion, dict) else {})
    updated_second_opinion[_KEY_PROVIDER] = provider
    config[_KEY_SECOND_OPINION] = updated_second_opinion
    settings_path = config_path()
    settings_path.parent.mkdir(parents=True, exist_ok=True)
    settings_path.write_text(json.dumps(config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    return _print_status()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
