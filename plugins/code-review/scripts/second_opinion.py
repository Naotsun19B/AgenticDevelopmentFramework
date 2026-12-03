"""Decide who gives the second opinion of a review, and run an external reviewer.

A review asks for one opinion that is independent of its main reviewers. That
opinion comes either from a role of this pack, run inside the asking session,
or from an external reviewer: a different agent, started as a separate
process, that reads the same files with other eyes.

Choosing and starting the external reviewer is the work of the peer pack. This
script is a thin wrapper around it that keeps the answers the skills of this
pack read, under the use "opinion" of that pack. The peer pack is optional:
without it, or without the framework's launcher to reach it, the role gives
the second opinion.

Usage:

    second_opinion.py provider --host <harness>
        Print who gives the second opinion in a session of that harness:
        "external <name>" or "role (<reason>)". Anything but "external"
        means the role. The exit code is always 0.

    second_opinion.py run --host <harness> --project-root <directory>
        Run the external reviewer on the prompt read from standard input.
        Standard input, standard output and the exit code are the peer pack's:
        its output carries the reviewer's last message and where the record of
        the run is kept.

    second_opinion.py status
        Show the setting and which external reviewers are available.

    second_opinion.py set <role | name of an external reviewer>
        Choose who gives the second opinion.
"""

from __future__ import annotations

import argparse
import os
import subprocess
import sys
from dataclasses import dataclass
from typing import Final

# Provider name that selects the role of this pack.
PROVIDER_ROLE: Final = "role"

# First word of the "provider" answer when an external reviewer gives the second opinion.
ANSWER_EXTERNAL: Final = "external"

# Exit code for a command line this script cannot act on.
EXIT_USAGE: Final = 2

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# First argument that asks the launcher where a script is instead of running it.
_LOCATE_OPTION: Final = "--locate"

# The pack that chooses and starts external agents, and its entry script.
_PEER_PACK: Final = "peer"
_PEER_SCRIPT: Final = "scripts/peer.py"

# Use of the peer pack that stands for the second opinion of a review.
_USE_OPINION: Final = "opinion"

# Peer name with which the peer pack says, and is told, that a use has no peer.
_PEER_NONE: Final = "none"

# Role of this pack that gives the second opinion when no external reviewer does.
_ROLE_NAME: Final = "adversarial-critic"

# Seconds the launcher and the peer pack may take to answer a question that starts no agent.
_QUERY_TIMEOUT_SECONDS: Final = 60


@dataclass(frozen=True)
class PeerAccess:
    """How this script reaches the peer pack, or why it cannot."""

    # Command line that runs the peer pack's script, empty when it cannot be run from here.
    command: tuple[str, ...]

    # Why the peer pack cannot be run from here, empty when it can.
    reason: str


def peer_access() -> PeerAccess:
    """Return how to run the peer pack's script, asking the launcher whether it is installed."""
    launcher = os.environ.get(LAUNCHER_VARIABLE, "").strip()
    if not launcher or not os.path.isfile(launcher):
        return PeerAccess(command=(), reason="the peer pack cannot be reached without the launcher")

    try:
        completed_process = subprocess.run(
            [sys.executable, launcher, _LOCATE_OPTION, _PEER_PACK, _PEER_SCRIPT],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=_QUERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return PeerAccess(command=(), reason="the launcher did not say where the peer pack is")

    if completed_process.returncode != 0:
        return PeerAccess(command=(), reason="the peer pack is not installed")

    return PeerAccess(command=(sys.executable, launcher, _PEER_PACK, _PEER_SCRIPT), reason="")


def provider_answer(choice_text: str) -> str:
    """Turn the peer pack's answer to "choose" into the answer of "provider".

    "external <name>" is kept, "none (<reason>)" becomes "role (<reason>)", and
    anything else means the role as well, so that a review never stops on it.
    """
    first_line = (choice_text.strip().splitlines() or [""])[0].strip()
    external_prefix = f"{ANSWER_EXTERNAL} "
    external_name = (first_line.removeprefix(external_prefix).strip() if first_line.startswith(external_prefix) else "")
    if external_name:
        return f"{ANSWER_EXTERNAL} {external_name}"

    if first_line.startswith(f"{_PEER_NONE} ("):
        return f"{PROVIDER_ROLE}{first_line[len(_PEER_NONE):]}"

    return f"{PROVIDER_ROLE} (the peer pack gave no usable answer: {first_line!r})"


def main(arguments: list[str]) -> int:
    """Run one command and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    if parsed_arguments.command == "status":
        return _print_status()

    if parsed_arguments.command == "set":
        return _set_provider(parsed_arguments.provider)

    if parsed_arguments.command == "provider":
        print(_provider(parsed_arguments.host))
        return 0

    return _run_reviewer(parsed_arguments.host, parsed_arguments.project_root)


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
    set_parser.add_argument("provider", help=f"'{PROVIDER_ROLE}' or the name of a peer of the peer pack")
    return parser


def _provider(host_harness: str) -> str:
    """Return who gives the second opinion in a session of the given harness."""
    access = peer_access()
    if not access.command:
        return f"{PROVIDER_ROLE} ({access.reason})"

    choose_arguments = ("choose", "--use", _USE_OPINION, "--mode", "read", "--host", host_harness)
    try:
        completed_process = subprocess.run(
            [*access.command, *choose_arguments],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=_QUERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        return f"{PROVIDER_ROLE} (the peer pack could not be asked: {error})"

    if completed_process.returncode != 0:
        return f"{PROVIDER_ROLE} (the peer pack did not answer: exit {completed_process.returncode})"

    return provider_answer(completed_process.stdout.decode("utf-8", errors="replace"))


def _run_reviewer(host_harness: str, project_root: str) -> int:
    """Let the peer pack run the reviewer with this process's standard streams, and return its exit code."""
    access = peer_access()
    if not access.command:
        print(f"error: no external reviewer to run: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    run_arguments = (
        "run",
        "--use",
        _USE_OPINION,
        "--mode",
        "read",
        "--host",
        host_harness,
        "--project-root",
        project_root,
    )
    sys.stdout.flush()
    try:
        completed_process = subprocess.run([*access.command, *run_arguments], check=False)
    except OSError as error:
        print(f"error: cannot start the peer pack: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _print_status() -> int:
    """Print what gives the second opinion, followed by the peer pack's own status."""
    print(f"second opinion : the use '{_USE_OPINION}' of the peer pack; without a peer, the role {_ROLE_NAME}")
    access = peer_access()
    if not access.command:
        print(f"peer pack      : {access.reason}; the role {_ROLE_NAME} gives every second opinion")
        return 0

    sys.stdout.flush()
    try:
        completed_process = subprocess.run([*access.command, "status"], stdin=subprocess.DEVNULL, check=False)
    except OSError as error:
        print(f"error: cannot start the peer pack: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _set_provider(provider: str) -> int:
    """Store the provider as the peer of the use "opinion", and print the resulting status."""
    access = peer_access()
    if not access.command:
        print(f"error: cannot change the second opinion: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    peer_name = (_PEER_NONE if provider == PROVIDER_ROLE else provider)
    try:
        completed_process = subprocess.run(
            [*access.command, "use", _USE_OPINION, peer_name],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            timeout=_QUERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        print(f"error: the peer pack could not be asked: {error}", file=sys.stderr)
        return EXIT_USAGE

    if completed_process.returncode != 0:
        sys.stdout.flush()
        sys.stdout.buffer.write(completed_process.stdout)
        sys.stdout.buffer.flush()
        return completed_process.returncode

    return _print_status()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
