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
        summary of what it changed. For a read, a warning follows instead when
        the work tree changed while the peer ran. Exits with the peer's exit
        code (a warning does not change it), 124 when the peer was stopped for
        being silent, 2 when there is no peer or it cannot be started, and 3
        when another work request holds the repository.

    peer.py status
        Show the settings, whether each peer can be started, each use, and how
        the settings differ from the template.

    peer.py init
        Write the settings from the template when there are none. Existing
        settings are never overwritten.

    peer.py use <use> <peer name>... | none [--host <harness>]
        The peers are tried in order: the first that can take a request does.
    peer.py enable <use>...
    peer.py disable <use>...
    peer.py same-harness <use> allow|deny [--host <harness>]
        Change the settings of uses, keeping everything else in the file.
        With --host, "use" and "same-harness" change only the requests asked
        from that harness (the override of the harness), and "default" in
        place of the peers or of allow|deny removes that value of the
        override, so the use's own applies again. A peer only the template
        defines may be named too: its definition is added to the settings.
        Without --host, "default"
        is taken only by a use that inherits (a field of the second opinion,
        "opinion-<field>"): it removes the use's own value, so the value of
        "opinion" applies again.

    peer.py routing [--harness <harness>]...
        Print the peers, the peers of the template the settings lack, the
        asking harnesses (with those named by --harness), and every use with its values,
        its overrides, where each value came from and what a request from each
        asking harness gets, as JSON.

    peer.py set-routing [--harness <harness>]...
        Read changes as JSON from standard input ({"changes": [...]}), check
        them all, write them together, and print what "routing" prints. Nothing
        is written when any change is refused (exit code 2, the reason on
        standard error).
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Final

from peer_choice import PeerChoice, choose
from peer_routing import RoutingChange, RoutingError, apply_changes, parse_changes, routing_document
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
    KEY_PEERS,
    KEY_USES,
    KNOWN_USES,
    LAST_MESSAGE_FILE,
    MODE_WRITE,
    MODES,
    SOURCE_INHERITED,
    HarnessOverride,
    LoadedSettings,
    PeerDefinition,
    UseSettings,
    expand_arguments,
    find_program,
    harness_overrides,
    idle_timeout_seconds,
    keep_runs,
    load_deploy_commands,
    load_settings,
    load_template,
    parent_use,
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

# Word that removes a value of the override of an asking harness, so the use's own applies.
AS_THE_USE: Final = "default"

# Word of "same-harness" that lets a use go to a peer of the asking harness.
_PERMISSION_ALLOW: Final = "allow"

# Word of "same-harness" that keeps a use from a peer of the asking harness.
_PERMISSION_DENY: Final = "deny"

# Summary of a request in a folder git does not track.
_NOT_A_WORK_TREE_NOTE: Final = "(not a git work tree: changes were not tracked)"

# Note on the first line of the report of a read request during which the work tree changed.
_CHANGED_DURING_READ_HEADER_NOTE: Final = "; WARNING: the work tree changed, see the warning below"

# Title of the warning of a read request during which the work tree changed.
_CHANGED_DURING_READ_TITLE: Final = "--- warning: the work tree changed during a read-only request ---"

# Explanation under the title of that warning. A read request holds no lease, so the change is not blamed on the peer.
_CHANGED_DURING_READ_EXPLANATION: Final = (
    "The peer was asked only to read, yet these files changed while it ran. "
    "They were changed by the peer or by other work in the same work tree "
    "(the asking session, or another session); this cannot tell which. Nothing was undone."
)

# Note after a moved HEAD in that warning.
_HEAD_MOVED_DURING_READ_NOTE: Final = "a commit by the peer, or by other work in the same work tree"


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

    if command == "routing":
        return _print_routing(parsed_arguments.harnesses)

    if command == "set-routing":
        return _set_routing(parsed_arguments.harnesses)

    if command == "use":
        return _set_peer(parsed_arguments.use, parsed_arguments.peers, parsed_arguments.host)

    if command in ("enable", "disable"):
        return _write_changes(
            [
                RoutingChange(use_name=use_name, is_enabled=(command == "enable"))
                for use_name in parsed_arguments.uses
            ],
        )

    return _set_same_harness(parsed_arguments.use, parsed_arguments.permission, parsed_arguments.host)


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
    use_parser.add_argument(
        "peers",
        nargs="+",
        help=f"names of peers in the order to try them, '{NO_PEER}', or '{AS_THE_USE}' with --host",
    )
    for command_name, help_text in (("enable", "turn uses on"), ("disable", "turn uses off")):
        switch_parser = commands.add_parser(command_name, help=help_text)
        switch_parser.add_argument("uses", nargs="+", help="names of the uses")

    same_harness_parser = commands.add_parser("same-harness", help="allow a use to go to the asking harness")
    same_harness_parser.add_argument("use", help="name of the use")
    same_harness_parser.add_argument(
        "permission",
        choices=(_PERMISSION_ALLOW, _PERMISSION_DENY, AS_THE_USE),
        help=f"'{AS_THE_USE}' only with --host",
    )
    for override_parser in (use_parser, same_harness_parser):
        override_parser.add_argument("--host", help="change only the requests asked from this harness")

    routing_parser = commands.add_parser("routing", help="print the peers, the harnesses and the uses as JSON")
    set_routing_parser = commands.add_parser("set-routing", help="apply changes read as JSON from standard input")
    for json_parser in (routing_parser, set_routing_parser):
        json_parser.add_argument(
            "--harness",
            dest="harnesses",
            action="append",
            default=[],
            help="describe this asking harness too, even when the settings do not name it (repeatable)",
        )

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
    prompt_path = (run_folder / PROMPT_FILE_NAME).resolve()
    prompt_path.write_bytes(prompt)
    peer_arguments = (peer.arguments_for(parsed_arguments.mode) or ())
    command_line = [
        *peer_choice.command,
        *expand_arguments(peer_arguments, project_root, run_folder / LAST_MESSAGE_FILE_NAME, prompt_path),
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
        "changedDuringRead": None,
    }
    heartbeat = RecordHeartbeat(run_folder, record)
    heartbeat.beat()
    # A read request is watched as well: its read-only guarantee rests only on the peer's arguments.
    snapshot_before, untracked_note = _snapshot_before(project_root)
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
    change_summary = _summarize(
        project_root,
        snapshot_before,
        untracked_note,
        (parsed_arguments.scope if is_write else None),
    )
    is_changed_during_read = (not is_write and change_summary.has_changes())
    exit_code = (STOPPED_EXIT_CODE if run_outcome.is_stopped else run_outcome.process_exit_code)
    record.update(
        {
            "endedAt": utc_timestamp(),
            "exitCode": exit_code,
            "processExitCode": run_outcome.process_exit_code,
            "stopped": run_outcome.is_stopped,
            "lastMessageFound": (last_message is not None),
            "changes": change_summary.to_json(),
            "changedDuringRead": _changed_during_read_record(is_write, change_summary),
        }
    )
    write_record(run_folder, record)
    prune_runs(all_runs_directory, keep_runs(settings_content), run_folder)
    stopped_note = (
        f", stopped after {format_seconds(idle_seconds)} s without output"
        if run_outcome.is_stopped
        else ""
    )
    changed_note = (_CHANGED_DURING_READ_HEADER_NOTE if is_changed_during_read else "")
    print(f"peer: {peer.name} ({parsed_arguments.mode}, exit {exit_code}{stopped_note}{changed_note})")
    print(f"log: {run_folder.resolve()}")
    print("--- last message ---")
    print((last_message.rstrip("\n") if last_message is not None else NO_LAST_MESSAGE))
    if is_write:
        print("--- changes ---")
        print(change_summary.render())

    if is_changed_during_read:
        print(_CHANGED_DURING_READ_TITLE)
        print(_CHANGED_DURING_READ_EXPLANATION)
        print(change_summary.render(_HEAD_MOVED_DURING_READ_NOTE))

    return exit_code


def _changed_during_read_record(is_write: bool, change_summary: ChangeSummary) -> bool | None:
    """Return what the record says about a change during a read request.

    None for a write request, and for a read request whose changes are not
    known (outside git, or git failed); otherwise whether the work tree changed.
    """
    if is_write or change_summary.note:
        return None

    return change_summary.has_changes()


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
    """Return the state of the work tree before a request, or the reason its changes cannot be tracked."""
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
    """Return what changed in the work tree during a request, or why that is not known."""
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
        print(f"use      : {use_name} -> {peer_text} (same harness {same_harness}; {switch}{_inherited_text(use)})")
        for harness, harness_override in harness_overrides(settings.content, use_name).items():
            print(f"from     : {use_name} asked from {harness} -> {_override_text(harness_override)}")

    # A field of the second opinion the settings do not hold follows "opinion" whole; say so, since it is not listed.
    inheriting_names = [
        known_use.name
        for known_use in KNOWN_USES
        if uses and known_use.name not in uses and parent_use(known_use.name) is not None
    ]
    for use_name in inheriting_names:
        print(f"use      : {use_name} -> everything as {parent_use(use_name)}")

    print(f"template : {_template_note(settings)}")
    print(f"runs     : {runs_directory()}")
    return 0


def _inherited_text(use: UseSettings) -> str:
    """Return the note on the values a use inherited for every asking harness, or an empty string when it has none.

    The overrides of the inherited use are not named here: "routing" shows what each asking harness gets.
    """
    inherited_names = [
        value_name
        for value_name, value_source in (
            ("peers", use.peer_source),
            ("same harness", use.same_harness_source),
            ("switch", use.enabled_source),
        )
        if value_source == SOURCE_INHERITED
    ]
    if not inherited_names or use.inherits_from is None:
        return ""

    return f"; {', '.join(inherited_names)} as {use.inherits_from}"


def _override_text(harness_override: HarnessOverride) -> str:
    """Return what the override of one asking harness says, naming each value it leaves to the use."""
    if harness_override.peer_names is None:
        peer_text = "the use's peers"
    else:
        peer_text = (" then ".join(harness_override.peer_names) or NO_PEER)

    if harness_override.allows_same_harness is None:
        same_harness_text = "same harness as the use"
    else:
        same_harness_text = f"same harness {('allowed' if harness_override.allows_same_harness else 'denied')}"

    return f"{peer_text} ({same_harness_text})"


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


def _set_peer(use_name: str, peer_names: list[str], host_harness: str | None) -> int:
    """Choose the peers of a use in order, for every asking harness or for one.

    One name is stored as a name, several as a list; "none" alone clears the
    peer. With a harness, "default" alone removes the harness's own peers;
    without one, it removes the peers of a use that inherits.
    A peer neither the settings nor the template define is refused.
    """
    if peer_names == [AS_THE_USE]:
        if host_harness is None and parent_use(use_name) is None:
            _print_error(
                f"'{AS_THE_USE}' needs --host, or a use that inherits: "
                "it removes the peers of one asking harness, or those of the use so it inherits them",
            )
            return EXIT_USAGE

        return _write_changes([RoutingChange(use_name=use_name, harness=host_harness, should_inherit_peer=True)])

    for reserved_word in (NO_PEER, AS_THE_USE):
        if reserved_word in peer_names and peer_names != [NO_PEER]:
            _print_error(f"'{reserved_word}' cannot be named together with peers")
            return EXIT_USAGE

    if len(set(peer_names)) != len(peer_names):
        _print_error("a peer is named more than once")
        return EXIT_USAGE

    chosen_names = (() if peer_names == [NO_PEER] else tuple(peer_names))
    return _write_changes([RoutingChange(use_name=use_name, harness=host_harness, peer_names=chosen_names)])


def _set_same_harness(use_name: str, permission: str, host_harness: str | None) -> int:
    """Allow or deny a use to go to a peer of the asking harness, for every asking harness or for one.

    "default" removes the permission of the asking harness, or without a harness that of a use that inherits.
    """
    if permission == AS_THE_USE:
        if host_harness is None and parent_use(use_name) is None:
            _print_error(
                f"'{AS_THE_USE}' needs --host, or a use that inherits: "
                "it removes the permission of one asking harness, or that of the use so it inherits it",
            )
            return EXIT_USAGE

        return _write_changes(
            [RoutingChange(use_name=use_name, harness=host_harness, should_inherit_same_harness=True)],
        )

    return _write_changes(
        [
            RoutingChange(
                use_name=use_name,
                harness=host_harness,
                allows_same_harness=(permission == _PERMISSION_ALLOW),
            ),
        ],
    )


def _write_changes(changes: list[RoutingChange]) -> int:
    """Apply changes of the uses, keeping everything else in the file, and show the status."""
    settings = _writable_settings()
    if settings is None:
        return EXIT_USAGE

    if not _apply_and_write(settings, changes):
        return EXIT_USAGE

    return _print_status()


def _print_routing(asking_harnesses: list[str]) -> int:
    """Print the peers, the asking harnesses and the uses with their overrides, as JSON."""
    document = routing_document(
        load_settings(),
        load_deploy_commands(),
        shutil.which,
        load_template(),
        asking_harnesses,
    )
    print(json.dumps(document, ensure_ascii=False, indent=2))
    return 0


def _set_routing(asking_harnesses: list[str]) -> int:
    """Apply the changes read as JSON from standard input, all or none, and print the routing as JSON."""
    try:
        input_document = json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        _print_error(f"the input is not JSON: {error}; nothing was written")
        return EXIT_USAGE

    try:
        changes = parse_changes(input_document)
    except RoutingError as error:
        _print_error(f"{error}; nothing was written")
        return EXIT_USAGE

    settings = _writable_settings()
    if settings is None:
        return EXIT_USAGE

    if not _apply_and_write(settings, list(changes)):
        return EXIT_USAGE

    return _print_routing(asking_harnesses)


def _writable_settings() -> LoadedSettings | None:
    """Return the settings when a change may be written to them; otherwise say why not and return None."""
    settings = load_settings()
    if not settings.exists:
        _print_error(f"no settings at {settings.path}: run 'peer.py init' first; nothing was written")
        return None

    if settings.problem:
        _print_error(f"the settings at {settings.path} cannot be read ({settings.problem}); nothing was written")
        return None

    return settings


def _apply_and_write(settings: LoadedSettings, changes: list[RoutingChange]) -> bool:
    """Apply changes to the settings and write the file. Return whether it was written; say why when not."""
    try:
        updated_content = apply_changes(settings.content, changes, load_template())
    except RoutingError as error:
        _print_error(f"{error} (settings: {settings.path}); nothing was written")
        return False

    write_settings(settings.path, updated_content)
    return True


def _print_error(message: str) -> None:
    """Print an error line to standard error."""
    print(f"error: {message}", file=sys.stderr)


if __name__ == "__main__":
    for standard_stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(standard_stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")

    sys.exit(main(sys.argv[1:]))
