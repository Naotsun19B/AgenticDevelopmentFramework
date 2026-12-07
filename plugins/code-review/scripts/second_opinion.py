"""Decide who gives the second opinion of a review, and run an external reviewer.

A review asks for one opinion that is independent of its main reviewers. That
opinion comes either from a role of this pack, run inside the asking session,
or from an external reviewer: a different agent, started as a separate
process, that reads the same files with other eyes.

Choosing and starting the external reviewer is the work of the peer pack. This
script is a thin wrapper around it that keeps the answers the skills of this
pack read, under the use "opinion-code-review" of that pack: the second opinion
of the field of code and design reviews. The peer pack gives that use every
value it does not hold itself from its general second opinion, the use
"opinion", so a review follows the general setting until a reviewer is set for
reviews. The peer pack is optional: without it, or without the framework's
launcher to reach it, the role gives the second opinion.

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

    second_opinion.py set <role | default | name of an external reviewer>
        Choose who gives the second opinion of reviews, for every asking
        harness: the peer of the use is set, and the peer an asking harness
        names for itself is removed (its permission for the same harness is
        kept), in one write. "default" removes the use's own peer instead, so
        reviews follow the general second opinion again. Then print the status
        and who gives the second opinion from each harness. Exits with 1 when
        the setting was written but a harness is still answered by another
        external reviewer than the one chosen.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass
from typing import Final

# Provider name that selects the role of this pack.
PROVIDER_ROLE: Final = "role"

# Provider name that gives the use back to the general second opinion of the peer pack.
PROVIDER_DEFAULT: Final = "default"

# First word of the "provider" answer when an external reviewer gives the second opinion.
ANSWER_EXTERNAL: Final = "external"

# Exit code when the setting was written, but some asking harness still gets another external reviewer.
EXIT_NOT_EFFECTIVE: Final = 1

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
_USE_OPINION: Final = "opinion-code-review"

# Use of the peer pack whose values the use of reviews takes for what it does not hold itself.
_USE_GENERAL_OPINION: Final = "opinion"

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
    set_parser.add_argument(
        "provider",
        help=f"'{PROVIDER_ROLE}', '{PROVIDER_DEFAULT}', or the name of a peer of the peer pack",
    )
    return parser


def _provider(host_harness: str) -> str:
    """Return who gives the second opinion in a session of the given harness."""
    return _provider_through(peer_access(), host_harness)


def _provider_through(access: PeerAccess, host_harness: str) -> str:
    """Return who gives the second opinion in a session of the given harness, asking the peer pack through access."""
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
    print(
        f"second opinion : the use '{_USE_OPINION}' of the peer pack (what it does not hold comes from "
        f"'{_USE_GENERAL_OPINION}'); without a peer, the role {_ROLE_NAME}",
    )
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
    """Store the provider of reviews from every asking harness, and print the status and the outcome.

    The peer of the use is set, and the peer each asking harness names for
    itself is removed, in one write: an override left in place would keep
    sending that harness's second opinion elsewhere. Each harness's
    permission for the same harness is kept. "default" removes the use's own
    peer instead of setting one (a null peer without a harness, which the peer
    pack takes for a use that inherits), so the peers of the general second
    opinion apply again. Afterwards the peer pack is asked who gives the second
    opinion from each harness, and a harness still answered by another
    external reviewer than the chosen one is reported (exit code 1).
    """
    access = peer_access()
    if not access.command:
        print(f"error: cannot change the second opinion: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    current_routing = _peer_json(access, ("routing",), None)
    if current_routing is None:
        return EXIT_USAGE

    overridden_peers = _overridden_peers(current_routing)
    changes: list[dict[str, object]] = [
        {"use": _USE_OPINION, "peer": _stored_peer_change(provider)},
        *({"use": _USE_OPINION, "harness": harness, "peer": None} for harness in overridden_peers),
    ]
    updated_routing = _peer_json(access, ("set-routing",), {"changes": changes})
    if updated_routing is None:
        return EXIT_USAGE

    for harness, peer_names in overridden_peers.items():
        peer_text = (" then ".join(peer_names) or _PEER_NONE)
        print(f"removed        : the peer '{_USE_OPINION}' asked from {harness} named for itself ({peer_text})")

    status_exit_code = _print_status()
    if status_exit_code != 0:
        return status_exit_code

    return _print_outcome(access, provider, _harness_names(updated_routing))


def _stored_peer_change(provider: str) -> list[str] | None:
    """Return the peer a change of the use sends for a provider: none for the role, null to inherit, else the name."""
    if provider == PROVIDER_ROLE:
        return []

    if provider == PROVIDER_DEFAULT:
        return None

    return [provider]


def _peer_json(access: PeerAccess, arguments: tuple[str, ...], input_document: object) -> dict[str, object] | None:
    """Run a command of the peer pack that prints JSON, and return what it printed.

    The input document, when there is one, is sent as JSON on standard input.
    The peer pack's own error reaches standard error unchanged. Return None,
    after saying why, when the command fails or prints something else.
    """
    input_bytes = (json.dumps(input_document).encode("utf-8") if input_document is not None else b"")
    try:
        completed_process = subprocess.run(
            [*access.command, *arguments],
            input=input_bytes,
            stdout=subprocess.PIPE,
            timeout=_QUERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        print(f"error: the peer pack could not be asked: {error}", file=sys.stderr)
        return None

    if completed_process.returncode != 0:
        print(
            f"error: the peer pack refused '{arguments[0]}' (exit {completed_process.returncode}); nothing was changed",
            file=sys.stderr,
        )
        return None

    try:
        printed_document = json.loads(completed_process.stdout.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        print(f"error: the peer pack's '{arguments[0]}' did not print JSON: {error}", file=sys.stderr)
        return None

    if not isinstance(printed_document, dict):
        print(f"error: the peer pack's '{arguments[0]}' did not print a JSON object", file=sys.stderr)
        return None

    return printed_document


def _overridden_peers(routing: dict[str, object]) -> dict[str, list[str]]:
    """Return, by asking harness, the peers the use of reviews itself names for that harness in place of its own.

    Overrides the use takes from the general second opinion are not its own and are left alone.
    """
    uses = routing.get("uses")
    opinion_entry = next(
        (
            use_entry
            for use_entry in (uses if isinstance(uses, list) else [])
            if isinstance(use_entry, dict) and use_entry.get("name") == _USE_OPINION
        ),
        {},
    )
    overrides = opinion_entry.get("byHarness")
    return {
        harness: [str(peer_name) for peer_name in override["peer"]]
        for harness, override in (overrides if isinstance(overrides, dict) else {}).items()
        if isinstance(override, dict) and isinstance(override.get("peer"), list)
    }


def _harness_names(routing: dict[str, object]) -> list[str]:
    """Return the asking harnesses the routing knows: those of the peers, then those only the overrides name."""
    harnesses = routing.get("harnesses")
    return [harness for harness in (harnesses if isinstance(harnesses, list) else []) if isinstance(harness, str)]


def _print_outcome(access: PeerAccess, provider: str, harnesses: list[str]) -> int:
    """Print who gives the second opinion from each asking harness, and return whether that is the chosen one.

    A harness counts as wrong only when another external reviewer answers it:
    the role answering in place of the chosen reviewer (the reviewer is the
    asking harness, its command is missing, the use is off) is shown with its
    reason but is not a failure of the setting. After "default" every answer
    is the general second opinion's, so none is a failure.
    """
    chosen_answer = ("" if provider == PROVIDER_ROLE else f"{ANSWER_EXTERNAL} {provider}")
    wrong_harnesses: list[str] = []
    for harness in harnesses:
        answer = _provider_through(access, harness)
        print(f"effective      : asked from {harness} -> {answer}")
        is_wrong = (
            provider != PROVIDER_DEFAULT and
            answer.startswith(f"{ANSWER_EXTERNAL} ") and
            answer != chosen_answer
        )
        if is_wrong:
            wrong_harnesses.append(harness)

    if not wrong_harnesses:
        return 0

    print(
        f"warning        : the second opinion asked from {', '.join(wrong_harnesses)} "
        f"still goes to another external reviewer than '{provider}'; see the 'from' lines of the status",
    )
    return EXIT_NOT_EFFECTIVE


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
