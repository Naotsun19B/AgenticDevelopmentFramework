"""Ask a peer for an opinion or a piece of work, and manage who the peers are.

A peer is another agent (or any command line) started as a separate process. A
caller asks for a use, a name of its own choosing such as "opinion" or "work",
in one of two directions: "read" (the peer only reads the project) or "write"
(the peer may change files inside the project). The settings say which peer
each use goes to.

Usage:

    peer.py choose --use <use> --mode read|write --host <harness> [--peer <name>]
        Print who takes the request: "external <name>" or "none (<reason>)".
        The exit code is always 0.

    peer.py run --use <use> --mode read|write --host <harness>
                [--project-root <directory>] [--peer <name>] [--scope <path>]...
        Start the peer on the prompt read from standard input, and print its
        last message, the folder of the run's records and, for a write, a
        summary of what it changed. Exits with the peer's exit code, 124 when
        the peer was stopped for being silent, 2 when there is no peer or it
        cannot be started, and 3 when another work request holds the repository.

    peer.py status
        Show the settings, whether each peer can be started, each use, and how
        the settings differ from the template.

    peer.py init
        Write the settings from the template when there are none. Existing
        settings are never overwritten.

    peer.py use <use> <peer name>... | none
        The peers are tried in order: the first that can take a request does.
    peer.py enable <use>...
    peer.py disable <use>...
    peer.py same-harness <use> allow|deny
        Change the settings of uses, keeping everything else in the file.
"""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path
from typing import Final

from peer_choice import PeerChoice, choose
from peer_run import (
    LAST_MESSAGE_FILE_NAME,
    NO_LAST_MESSAGE,
    PROMPT_FILE_NAME,
    STOPPED_EXIT_CODE,
    RecordHeartbeat,
    TickCallback,
    close_abandoned_runs,
    create_run_folder,
    extract_last_message,
    format_seconds,
    prune_runs,
    run_and_wait,
    utc_timestamp,
    write_record,
)
from peer_settings import (
    KEY_ALLOW_SAME_HARNESS,
    KEY_ENABLED,
    KEY_PEER,
    KEY_PEERS,
    KEY_USES,
    LAST_MESSAGE_FILE,
    MODE_WRITE,
    MODES,
    LoadedSettings,
    PeerDefinition,
    expand_arguments,
    find_program,
    idle_timeout_seconds,
    keep_runs,
    load_deploy_commands,
    load_settings,
    load_template,
    parse_peer,
    resolve_command,
    runs_directory,
    stored_peers,
    stored_uses,
    template_differences,
    template_path,
    use_settings,
    write_settings,
)
from work_lease import LEASE_BUSY, LEASE_SECONDS, WorkLease
from work_snapshot import (
    ChangeSummary,
    GitError,
    WorkSnapshot,
    is_git_work_tree,
    repository_root,
    summarize_changes,
    take_snapshot,
    untracked_summary,
)

# Exit code for a command line this script cannot act on, a request without a peer, or a peer that cannot start.
EXIT_USAGE: Final = 2

# Exit code when another work request holds the repository.
EXIT_BUSY: Final = 3

# Word that stands for "no peer" where a peer's name is expected.
NO_PEER: Final = "none"

# Summary of a work request in a folder git does not track.
_NOT_A_WORK_TREE_NOTE: Final = "(not a git work tree: changes were not tracked)"


def main(arguments: list[str]) -> int:
    """Run one command and return the process exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    command = parsed_arguments.command
    if command == "choose":
        print(_choose(parsed_arguments).answer())
        return 0

    if command == "run":
        return _run(parsed_arguments)

    if command == "status":
        return _print_status()

    if command == "init":
        return _initialize()

    if command == "use":
        return _set_peer(parsed_arguments.use, parsed_arguments.peers)

    if command in ("enable", "disable"):
        return _change_uses(parsed_arguments.uses, KEY_ENABLED, (command == "enable"))

    return _change_uses([parsed_arguments.use], KEY_ALLOW_SAME_HARNESS, (parsed_arguments.permission == "allow"))


def _build_parser() -> argparse.ArgumentParser:
    """Build the argument parser."""
    parser = argparse.ArgumentParser(prog="peer", description="Ask a peer for an opinion or a piece of work.")
    commands = parser.add_subparsers(dest="command", required=True)
    choose_parser = commands.add_parser("choose", help="print who takes a request")
    run_parser = commands.add_parser("run", help="run the peer on the prompt from standard input")
    for request_parser in (choose_parser, run_parser):
        request_parser.add_argument("--use", required=True, help="name of the use the request is for")
        request_parser.add_argument("--mode", required=True, choices=MODES, help="direction of the request")
        request_parser.add_argument("--host", required=True, help="harness of the asking session")
        request_parser.add_argument("--peer", help="peer to ask in place of the one the use names")

    run_parser.add_argument("--project-root", help="directory the peer works in (default: the git root, or here)")
    run_parser.add_argument(
        "--scope",
        action="append",
        help="path, relative to the project root, a write request may change (repeatable)",
    )
    commands.add_parser("status", help="show the settings and the peers")
    commands.add_parser("init", help="write the settings from the template when there are none")
    use_parser = commands.add_parser("use", help="choose the peers of a use, tried in order")
    use_parser.add_argument("use", help="name of the use")
    use_parser.add_argument("peers", nargs="+", help=f"names of peers in the order to try them, or '{NO_PEER}'")
    for command_name, help_text in (("enable", "turn uses on"), ("disable", "turn uses off")):
        switch_parser = commands.add_parser(command_name, help=help_text)
        switch_parser.add_argument("uses", nargs="+", help="names of the uses")

    same_harness_parser = commands.add_parser("same-harness", help="allow a use to go to the asking harness")
    same_harness_parser.add_argument("use", help="name of the use")
    same_harness_parser.add_argument("permission", choices=("allow", "deny"))
    return parser


def _choose(parsed_arguments: argparse.Namespace) -> PeerChoice:
    """Choose the peer of the request the arguments describe."""
    return choose(
        load_settings(),
        parsed_arguments.use,
        parsed_arguments.mode,
        parsed_arguments.host,
        parsed_arguments.peer,
        shutil.which,
        load_deploy_commands(),
    )


def _run(parsed_arguments: argparse.Namespace) -> int:
    """Run the chosen peer on the prompt from standard input, and print what it returned."""
    peer_choice = _choose(parsed_arguments)
    if peer_choice.peer is None:
        _print_error(f"no peer to run: {peer_choice.reason}")
        return EXIT_USAGE

    project_root = _project_root(parsed_arguments.project_root)
    if project_root is None:
        _print_error(f"the project root is not a directory: {parsed_arguments.project_root}")
        return EXIT_USAGE

    prompt = sys.stdin.buffer.read()
    if not prompt.strip():
        _print_error("the prompt on standard input is empty")
        return EXIT_USAGE

    work_lease = (WorkLease(project_root) if parsed_arguments.mode == MODE_WRITE else None)
    if work_lease is not None and work_lease.acquire() == LEASE_BUSY:
        _print_error(
            "another work request is running in this repository "
            f"(the lease of one that was interrupted lapses within {format_seconds(LEASE_SECONDS)} s)"
        )
        return EXIT_BUSY

    try:
        return _run_recorded(parsed_arguments, peer_choice, project_root, prompt, work_lease)
    finally:
        if work_lease is not None:
            work_lease.release()


def _run_recorded(
    parsed_arguments: argparse.Namespace,
    peer_choice: PeerChoice,
    project_root: Path,
    prompt: bytes,
    work_lease: WorkLease | None,
) -> int:
    """Run the peer with a record of its own, and print the report. Return the exit code of the request."""
    peer = _chosen_peer(peer_choice)
    settings_content = load_settings().content
    is_write = (parsed_arguments.mode == MODE_WRITE)
    idle_seconds = idle_timeout_seconds(settings_content)
    all_runs_directory = runs_directory()
    close_abandoned_runs(all_runs_directory)
    run_folder = create_run_folder(all_runs_directory, parsed_arguments.use, peer.name)
    (run_folder / PROMPT_FILE_NAME).write_bytes(prompt)
    peer_arguments = (peer.arguments_for(parsed_arguments.mode) or ())
    command_line = [
        *peer_choice.command,
        *expand_arguments(peer_arguments, project_root, run_folder / LAST_MESSAGE_FILE_NAME),
    ]
    record: dict[str, object] = {
        "use": parsed_arguments.use,
        "peer": peer.name,
        "mode": parsed_arguments.mode,
        "host": parsed_arguments.host,
        "projectRoot": str(project_root),
        "command": command_line,
        "startedAt": utc_timestamp(),
        "endedAt": None,
        "exitCode": None,
        "stopped": False,
        "idleTimeoutSeconds": idle_seconds,
        "changes": None,
    }
    heartbeat = RecordHeartbeat(run_folder, record)
    heartbeat.beat()
    snapshot_before, untracked_note = (_snapshot_before(project_root) if is_write else (None, ""))
    heartbeat.beat()
    try:
        run_outcome = run_and_wait(
            command_line,
            project_root,
            run_folder,
            idle_seconds,
            (peer.last_message == LAST_MESSAGE_FILE),
            _tick_callback(heartbeat, work_lease),
        )
    except OSError as error:
        record.update({"endedAt": utc_timestamp(), "error": f"cannot start the peer: {error}"})
        write_record(run_folder, record)
        _print_error(f"cannot start {peer.name}: {error} (log: {run_folder})")
        return EXIT_USAGE
    except KeyboardInterrupt:
        record.update({"endedAt": utc_timestamp(), "interrupted": True})
        write_record(run_folder, record)
        raise

    last_message = extract_last_message(run_folder, peer.last_message)
    change_summary = (
        _summarize(project_root, snapshot_before, untracked_note, parsed_arguments.scope)
        if is_write
        else None
    )
    exit_code = (STOPPED_EXIT_CODE if run_outcome.is_stopped else run_outcome.process_exit_code)
    record.update(
        {
            "endedAt": utc_timestamp(),
            "exitCode": exit_code,
            "processExitCode": run_outcome.process_exit_code,
            "stopped": run_outcome.is_stopped,
            "lastMessageFound": (last_message is not None),
            "changes": (change_summary.to_json() if change_summary is not None else None),
        }
    )
    write_record(run_folder, record)
    prune_runs(all_runs_directory, keep_runs(settings_content), run_folder)
    stopped_note = (
        f", stopped after {format_seconds(idle_seconds)} s without output"
        if run_outcome.is_stopped
        else ""
    )
    print(f"peer: {peer.name} ({parsed_arguments.mode}, exit {exit_code}{stopped_note})")
    print(f"log: {run_folder.resolve()}")
    print("--- last message ---")
    print((last_message.rstrip("\n") if last_message is not None else NO_LAST_MESSAGE))
    if change_summary is not None:
        print("--- changes ---")
        print(change_summary.render())

    return exit_code


def _tick_callback(heartbeat: RecordHeartbeat, work_lease: WorkLease | None) -> TickCallback:
    """Return what to do at each look at the running peer: keep the record alive, and the lease of a work request."""
    def on_tick() -> None:
        heartbeat.beat_when_due()
        if work_lease is not None:
            work_lease.renew_when_due()

    return on_tick


def _chosen_peer(peer_choice: PeerChoice) -> PeerDefinition:
    """Return the peer of a choice that has one."""
    if peer_choice.peer is None:
        raise ValueError("the choice has no peer")

    return peer_choice.peer


def _project_root(given_root: str | None) -> Path | None:
    """Return the project root: the given one, otherwise the git root of this directory, otherwise this directory."""
    if given_root:
        candidate_root = Path(given_root)
    else:
        candidate_root = (repository_root(Path.cwd()) or Path.cwd())

    resolved_root = candidate_root.resolve()
    return (resolved_root if resolved_root.is_dir() else None)


def _snapshot_before(project_root: Path) -> tuple[WorkSnapshot | None, str]:
    """Return the state of the work tree before a work request, or the reason its changes cannot be tracked."""
    if not is_git_work_tree(project_root):
        return (None, _NOT_A_WORK_TREE_NOTE)

    try:
        return (take_snapshot(project_root), "")
    except GitError as error:
        return (None, f"(changes could not be tracked: {error})")


def _summarize(
    project_root: Path,
    snapshot_before: WorkSnapshot | None,
    untracked_note: str,
    scopes: list[str] | None,
) -> ChangeSummary:
    """Return what a work request changed, or why that is not known."""
    if snapshot_before is None:
        return untracked_summary(untracked_note)

    try:
        snapshot_after = take_snapshot(project_root)
        return summarize_changes(project_root, snapshot_before, snapshot_after, (tuple(scopes) if scopes else None))
    except GitError as error:
        return untracked_summary(f"(changes could not be tracked: {error})")


def _print_status() -> int:
    """Print the settings, whether each peer can be started, the uses, and the differences from the template."""
    settings = load_settings()
    deploy_commands = load_deploy_commands()
    print(f"settings : {settings.path}{_settings_note(settings)}")
    peers = stored_peers(settings.content)
    if not peers:
        print("peer     : (none defined)")

    for peer_name, stored_peer in peers.items():
        peer = parse_peer(peer_name, stored_peer)
        if peer is None:
            print(f"peer     : {peer_name} (the definition is not an object)")
            continue

        command = resolve_command(peer, deploy_commands)
        print(f"peer     : {peer_name} ({_peer_availability(peer, command)})")
        if command and command != (peer.command,):
            print(f"command  : {peer_name} is started with: {' '.join(command)}")

    uses = stored_uses(settings.content)
    if not uses:
        print("use      : (none set)")

    for use_name in uses:
        use = use_settings(settings.content, use_name)
        same_harness = ("allowed" if use.allows_same_harness else "denied")
        switch = ("on" if use.is_enabled else "off")
        peer_text = (" then ".join(use.peer_names) or NO_PEER)
        print(f"use      : {use_name} -> {peer_text} (same harness {same_harness}; {switch})")

    print(f"template : {_template_note(settings)}")
    print(f"runs     : {runs_directory()}")
    return 0


def _settings_note(settings: LoadedSettings) -> str:
    """Return what to say after the path of the settings."""
    if not settings.exists:
        return " (not created yet)"

    if settings.problem:
        return f" (cannot be read: {settings.problem}; treated as empty)"

    return ""


def _peer_availability(peer: PeerDefinition, command: tuple[str, ...]) -> str:
    """Return whether a peer can be started, in a few words per fact."""
    harness_text = (f"harness {peer.harness}" if peer.harness is not None else "no harness")
    if not command:
        command_text = "no command"
    else:
        found_text = ("found" if find_program(command[0], shutil.which) is not None else "not found")
        command_text = f"command '{command[0]}' {found_text}"

    read_text = ("yes" if peer.read_arguments is not None else "no")
    write_text = ("yes" if peer.write_arguments is not None else "no")
    return (
        f"{harness_text}; {command_text}; read arguments {read_text}; write arguments {write_text}; "
        f"last message {peer.last_message}"
    )


def _template_note(settings: LoadedSettings) -> str:
    """Return how the peers of the settings differ from the template."""
    if not settings.exists:
        return f"{template_path()} (written by init)"

    missing_names, differing_names = template_differences(settings.content, load_template())
    notes = []
    if missing_names:
        notes.append(f"missing from the settings: {', '.join(missing_names)}")

    if differing_names:
        notes.append(f"differs from the template: {', '.join(differing_names)}")

    return ("; ".join(notes) if notes else "the settings have every peer of the template as it is")


def _initialize() -> int:
    """Write the settings from the template when there are none, and show the status."""
    settings = load_settings()
    if settings.exists:
        print(f"settings already exist, nothing was written: {settings.path}")
        return _print_status()

    template_peers = load_template()
    if not template_peers:
        _print_error(f"the template cannot be read: {template_path()}")
        return EXIT_USAGE

    write_settings(settings.path, {KEY_PEERS: template_peers, KEY_USES: {}})
    print(f"created  : {settings.path}")
    return _print_status()


def _set_peer(use_name: str, peer_names: list[str]) -> int:
    """Choose the peers of a use in order, refusing a peer the settings do not define.

    One name is stored as a name, several as a list; "none" alone clears the peer.
    """
    if peer_names == [NO_PEER]:
        return _change_uses([use_name], KEY_PEER, None)

    if NO_PEER in peer_names:
        _print_error(f"'{NO_PEER}' cannot be named together with peers")
        return EXIT_USAGE

    if len(set(peer_names)) != len(peer_names):
        _print_error("a peer is named more than once")
        return EXIT_USAGE

    settings = load_settings()
    defined_peers = stored_peers(settings.content)
    unknown_names = [peer_name for peer_name in peer_names if peer_name not in defined_peers]
    if settings.can_be_written and unknown_names:
        defined_names = (", ".join(defined_peers) or "none")
        _print_error(f"unknown peer '{unknown_names[0]}' (defined peers: {defined_names})")
        return EXIT_USAGE

    stored_value = (peer_names[0] if len(peer_names) == 1 else list(peer_names))
    return _change_uses([use_name], KEY_PEER, stored_value)


def _change_uses(use_names: list[str], key: str, value: object) -> int:
    """Set one key of the given uses, keeping everything else in the file, and show the status."""
    settings = load_settings()
    if not settings.exists:
        _print_error(f"no settings at {settings.path}: run 'peer.py init' first; nothing was written")
        return EXIT_USAGE

    if settings.problem:
        _print_error(f"the settings at {settings.path} cannot be read ({settings.problem}); nothing was written")
        return EXIT_USAGE

    updated_content = dict(settings.content)
    stored_use_values = updated_content.get(KEY_USES, {})
    if not isinstance(stored_use_values, dict):
        _print_error(f"'{KEY_USES}' in {settings.path} is not an object; nothing was written")
        return EXIT_USAGE

    updated_uses = dict(stored_use_values)
    for use_name in use_names:
        stored_use = updated_uses.get(use_name, {})
        if not isinstance(stored_use, dict):
            _print_error(f"the use '{use_name}' in {settings.path} is not an object; nothing was written")
            return EXIT_USAGE

        updated_uses[use_name] = {**stored_use, key: value}

    updated_content[KEY_USES] = updated_uses
    write_settings(settings.path, updated_content)
    return _print_status()


def _print_error(message: str) -> None:
    """Print an error line to standard error."""
    print(f"error: {message}", file=sys.stderr)


if __name__ == "__main__":
    for standard_stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(standard_stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")

    sys.exit(main(sys.argv[1:]))
