"""Decide whether a piece of work goes to an external worker, and run that worker.

Some work of a round can be handed to an external worker: a different agent,
started as a separate process, that works on the same project. Whether that
happens is the user's choice, made once and per area of work.

This script holds only the areas and what each one covers. Choosing and
starting the worker is the work of the peer pack: each area is a use of that
pack named "workflow-<area>", with a peer of its own and a switch that is kept
apart from the peer, so that removing the peer and choosing it again restores
the same combination of areas. The peer pack is optional: without it, or
without the framework's launcher to reach it, the asking session does all the
work itself.

Usage:

    delegation.py worker <area> --host <harness>
        Print who does the work of that area in a session of that harness:
        "external <name>" or "self (<reason>)". Anything but "external" means
        the asking session does the work itself. The exit code is always 0.

    delegation.py run <area> --host <harness> --project-root <directory> [--scope <path>]...
        Run the external worker on the work packet read from standard input.
        Standard input, standard output and the exit code are the peer pack's:
        its output carries the worker's last message, a summary of the files
        it changed, and where the record of the run is kept. Each scope is a
        path, relative to the project root, that the work may change.

    delegation.py status
        Show the areas and the settings of the peer pack.

    delegation.py set <self | name of an external worker>
        Choose who does the delegated work, for every area and every asking
        harness: the peer of each area's use is set, and the peer an asking
        harness names for itself in that use is removed (its permission for
        the same harness is kept), in one write. The switches per area are
        kept. Then print the status and who does each area's work from each
        harness. Exits with 1 when the setting was written but an area is
        still handed, from some harness, to another external worker.

    delegation.py enable <area>...
    delegation.py disable <area>...
        Turn single areas on or off.
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from dataclasses import dataclass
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

# Exit code when the setting was written, but some area still goes to another external worker from some harness.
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

# Prefix of the peer pack's use that stands for an area of this pack.
_USE_PREFIX: Final = "workflow-"

# Peer name with which the peer pack says, and is told, that a use has no peer.
_PEER_NONE: Final = "none"

# Direction of every area. The test area writes nothing, but keeps the same peer and settings as the others.
_MODE_WRITE: Final = "write"

# Seconds the launcher and the peer pack may take to answer a question that starts no agent.
_QUERY_TIMEOUT_SECONDS: Final = 60


@dataclass(frozen=True)
class PeerAccess:
    """How this script reaches the peer pack, or why it cannot."""

    # Command line that runs the peer pack's script, empty when it cannot be run from here.
    command: tuple[str, ...]

    # Why the peer pack cannot be run from here, empty when it can.
    reason: str


def use_name(area: str) -> str:
    """Return the name of the peer pack's use that stands for an area."""
    return f"{_USE_PREFIX}{area}"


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


def worker_answer(choice_text: str) -> str:
    """Turn the peer pack's answer to "choose" into the answer of "worker".

    "external <name>" is kept, "none (<reason>)" becomes "self (<reason>)", and
    anything else keeps the work as well, so that a round never stops on it.
    """
    first_line = (choice_text.strip().splitlines() or [""])[0].strip()
    external_prefix = f"{ANSWER_EXTERNAL} "
    external_name = (first_line.removeprefix(external_prefix).strip() if first_line.startswith(external_prefix) else "")
    if external_name:
        return f"{ANSWER_EXTERNAL} {external_name}"

    if first_line.startswith(f"{_PEER_NONE} ("):
        return f"{WORKER_SELF}{first_line[len(_PEER_NONE):]}"

    return f"{WORKER_SELF} (the peer pack gave no usable answer: {first_line!r})"


def main(arguments: list[str]) -> int:
    """Run one command and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    if parsed_arguments.command == "status":
        return _print_status()

    if parsed_arguments.command == "set":
        return _store_worker(parsed_arguments.worker)

    if parsed_arguments.command in ("enable", "disable"):
        return _store_areas(parsed_arguments.command, parsed_arguments.areas)

    if parsed_arguments.command == "worker":
        print(_worker(parsed_arguments.area, parsed_arguments.host))
        return 0

    return _run_worker(
        parsed_arguments.area,
        parsed_arguments.host,
        parsed_arguments.project_root,
        parsed_arguments.scope,
    )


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
    run_parser.add_argument(
        "--scope",
        action="append",
        default=[],
        help="path, relative to the project root, that the work may change (repeatable)",
    )
    commands.add_parser("status", help="show the areas and the settings of the peer pack")
    set_parser = commands.add_parser("set", help="choose who does the delegated work")
    set_parser.add_argument("worker", help=f"'{WORKER_SELF}' or the name of a peer of the peer pack")
    for command_name, help_text in (("enable", "hand the given areas over"), ("disable", "keep the given areas")):
        area_parser = commands.add_parser(command_name, help=help_text)
        area_parser.add_argument("areas", nargs="+", choices=tuple(AREAS))

    return parser


def _worker(area: str, host_harness: str) -> str:
    """Return who does the work of an area in a session of the given harness."""
    return _worker_through(peer_access(), area, host_harness)


def _worker_through(access: PeerAccess, area: str, host_harness: str) -> str:
    """Return who does the work of an area in a session of the given harness, asking the peer pack through access."""
    if not access.command:
        return f"{WORKER_SELF} ({access.reason})"

    choose_arguments = ("choose", "--use", use_name(area), "--mode", _MODE_WRITE, "--host", host_harness)
    try:
        completed_process = subprocess.run(
            [*access.command, *choose_arguments],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=_QUERY_TIMEOUT_SECONDS,
            check=False,
        )
    except (OSError, subprocess.SubprocessError) as error:
        return f"{WORKER_SELF} (the peer pack could not be asked: {error})"

    if completed_process.returncode != 0:
        return f"{WORKER_SELF} (the peer pack did not answer: exit {completed_process.returncode})"

    return worker_answer(completed_process.stdout.decode("utf-8", errors="replace"))


def _run_worker(area: str, host_harness: str, project_root: str, scopes: list[str]) -> int:
    """Let the peer pack run the worker with this process's standard streams, and return its exit code."""
    access = peer_access()
    if not access.command:
        print(f"error: no external worker to run: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    run_arguments = [
        "run",
        "--use",
        use_name(area),
        "--mode",
        _MODE_WRITE,
        "--host",
        host_harness,
        "--project-root",
        project_root,
    ]
    for scope in scopes:
        run_arguments.extend(("--scope", scope))

    sys.stdout.flush()
    try:
        completed_process = subprocess.run([*access.command, *run_arguments], check=False)
    except OSError as error:
        print(f"error: cannot start the peer pack: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _print_status() -> int:
    """Print the areas and the use of the peer pack behind each, followed by the peer pack's own status."""
    for area, coverage in AREAS.items():
        print(f"area     : {area} (use '{use_name(area)}' of the peer pack; {coverage})")

    access = peer_access()
    if not access.command:
        print(f"peer     : {access.reason}; the asking session does the work of every area")
        return 0

    sys.stdout.flush()
    try:
        completed_process = subprocess.run([*access.command, "status"], stdin=subprocess.DEVNULL, check=False)
    except OSError as error:
        print(f"error: cannot start the peer pack: {error}", file=sys.stderr)
        return EXIT_USAGE

    return completed_process.returncode


def _store_worker(worker: str) -> int:
    """Store the worker for every area and every asking harness, and print the status and the outcome.

    The peer of each area's use is set, and the peer each asking harness
    names for itself in that use is removed, in one write: an override left
    in place would keep sending that harness's work elsewhere. The switches of
    the areas and each harness's permission for the same harness are kept.
    Afterwards the peer pack is asked who does each area's work from each
    harness, and an area still handed to another external worker is reported
    (exit code 1).
    """
    access = peer_access()
    if not access.command:
        print(f"error: cannot change the delegation: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    current_routing = _peer_json(access, ("routing",), None)
    if current_routing is None:
        return EXIT_USAGE

    peer_names = ([] if worker == WORKER_SELF else [worker])
    overridden_peers = {area: _overridden_peers(current_routing, use_name(area)) for area in AREAS}
    changes: list[dict[str, object]] = [{"use": use_name(area), "peer": peer_names} for area in AREAS]
    for area, area_overrides in overridden_peers.items():
        changes.extend({"use": use_name(area), "harness": harness, "peer": None} for harness in area_overrides)

    updated_routing = _peer_json(access, ("set-routing",), {"changes": changes})
    if updated_routing is None:
        return EXIT_USAGE

    for area, area_overrides in overridden_peers.items():
        for harness, override_peer_names in area_overrides.items():
            peer_text = (" then ".join(override_peer_names) or _PEER_NONE)
            print(f"removed  : the peer '{use_name(area)}' asked from {harness} named for itself ({peer_text})")

    status_exit_code = _print_status()
    if status_exit_code != 0:
        return status_exit_code

    return _print_outcome(access, worker, _harness_names(updated_routing))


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


def _overridden_peers(routing: dict[str, object], area_use: str) -> dict[str, list[str]]:
    """Return, by asking harness, the peers a use names for that harness in place of its own."""
    uses = routing.get("uses")
    use_entry = next(
        (
            candidate_entry
            for candidate_entry in (uses if isinstance(uses, list) else [])
            if isinstance(candidate_entry, dict) and candidate_entry.get("name") == area_use
        ),
        {},
    )
    overrides = use_entry.get("byHarness")
    return {
        harness: [str(peer_name) for peer_name in override["peer"]]
        for harness, override in (overrides if isinstance(overrides, dict) else {}).items()
        if isinstance(override, dict) and isinstance(override.get("peer"), list)
    }


def _harness_names(routing: dict[str, object]) -> list[str]:
    """Return the asking harnesses the routing knows: those of the peers, then those only the overrides name."""
    harnesses = routing.get("harnesses")
    return [harness for harness in (harnesses if isinstance(harnesses, list) else []) if isinstance(harness, str)]


def _print_outcome(access: PeerAccess, worker: str, harnesses: list[str]) -> int:
    """Print who does each area's work from each asking harness, and return whether that is the chosen worker.

    An area counts as wrong only when another external worker takes it: the
    asking session keeping the work in place of the chosen worker (the area
    is off, the worker is the asking harness, its command is missing) is shown
    with its reason but is not a failure of the setting.
    """
    chosen_answer = ("" if worker == WORKER_SELF else f"{ANSWER_EXTERNAL} {worker}")
    wrong_cases: list[str] = []
    for area in AREAS:
        for harness in harnesses:
            answer = _worker_through(access, area, harness)
            print(f"effective: {area} asked from {harness} -> {answer}")
            if answer.startswith(f"{ANSWER_EXTERNAL} ") and answer != chosen_answer:
                wrong_cases.append(f"{area} from {harness}")

    if not wrong_cases:
        return 0

    print(
        f"warning  : {', '.join(wrong_cases)} still goes to another external worker than '{worker}'; "
        "see the 'from' lines of the status",
    )
    return EXIT_NOT_EFFECTIVE


def _store_areas(command_name: str, areas: list[str]) -> int:
    """Turn the given areas on or off, leaving their peers as they are."""
    area_uses = tuple(use_name(area) for area in dict.fromkeys(areas))
    return _change_settings([(command_name, *area_uses)])


def _change_settings(changes: list[tuple[str, ...]]) -> int:
    """Make each change through the peer pack in order, and print the resulting status.

    The first change the peer pack refuses stops the rest: its output is shown
    and its exit code is returned.
    """
    access = peer_access()
    if not access.command:
        print(f"error: cannot change the delegation: {access.reason}", file=sys.stderr)
        return EXIT_USAGE

    for change_arguments in changes:
        try:
            completed_process = subprocess.run(
                [*access.command, *change_arguments],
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
