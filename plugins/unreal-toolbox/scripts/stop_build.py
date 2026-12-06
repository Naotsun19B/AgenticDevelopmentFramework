#!/usr/bin/env python3
"""Stop a running UE build of the project in the current directory.

A stop button of an editor or a desktop app calls this instead of touching the
build's files itself: the record of a build (Saved/UnrealToolbox/last-build.json)
belongs to this pack, so the one place that may rewrite it lives here, beside
build.py.

Usage (run from the project root):
  python stop_build.py --started-at 2026-01-01T12:00:00+09:00
  python stop_build.py --started-at 2026-01-01T12:00:00+09:00 --force

A build other sessions may be waiting on (it holds the repository lease, or holds
or waits for the engine lease) is asked to stop through build.py's stop request, so
it releases its leases on the way out: a holder killed from outside is not reliably
seen as dead on Windows, and its leases would block the others until their TTL ran
out. Any other build has its process tree ended, as Visual Studio and Rider do, and
is then recorded as cancelled, since build.py can no longer write its own result.

Options:
  --started-at MOMENT    The 'started_at' of the build to stop, as its record
                         gives it. A build that started at another moment is
                         left alone, so a click meant for a finished build can
                         never stop the next one.
  --force                End the process tree even when the build holds a lease.
                         Its leases are then left to run out their TTL.
  --requested-by NAME    Who asks, recorded in the stop request and in the
                         cancelled record.

Prints one JSON line, {"outcome": "..."}, and exits 0 for each of these outcomes:
  not-running    No build of that moment is running with a live process.
  requested      The build was asked to stop; it ends on its own within seconds.
  needs-force    The build holds a lease but was started by a build.py that reads
                 no stop request; only --force can stop it.
  ended          The process tree was ended and the build recorded as cancelled.
"""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import subprocess
import sys
import time
from typing import Any, Final

sys.path.insert(0, os.path.dirname(__file__))
from build import (  # noqa: E402
    STOP_REQUEST_FILENAME,
    kill_process_tree,
    parse_moment,
    read_result_file,
    result_paths,
    timestamp_now,
    write_result_file,
)

# No build of the given moment is running with a live process.
OUTCOME_NOT_RUNNING: Final = 'not-running'

# The build was asked to stop itself.
OUTCOME_REQUESTED: Final = 'requested'

# The build holds a lease and reads no stop request.
OUTCOME_NEEDS_FORCE: Final = 'needs-force'

# The process tree was ended from outside.
OUTCOME_ENDED: Final = 'ended'

# Schema version of the stop request file.
STOP_REQUEST_SCHEMA: Final = 1

# How long a build gets to disappear after its process tree was ended.
KILL_SETTLE_SECONDS: Final = 5.0

# How often the process is looked at while waiting for it to disappear.
SETTLE_POLL_SECONDS: Final = 0.25

# Who stops the build when the caller does not say.
DEFAULT_REQUESTER: Final = 'stop_build.py'

# Windows access right that is enough to ask a process for its exit code.
_PROCESS_QUERY_LIMITED_INFORMATION: Final = 0x1000

# Exit code Windows reports for a process that has not exited.
_STILL_ACTIVE: Final = 259


def is_process_alive(pid: int) -> bool:
    """Return whether a process with this PID is running now."""
    if sys.platform == 'win32':
        # Signal 0 is no probe on Windows: os.kill() would end the process.
        kernel32 = ctypes.windll.kernel32
        process_handle = kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
        if not process_handle:
            return False

        try:
            exit_code = ctypes.c_ulong()
            has_exit_code = kernel32.GetExitCodeProcess(process_handle, ctypes.byref(exit_code))
            return bool(has_exit_code) and exit_code.value == _STILL_ACTIVE
        finally:
            kernel32.CloseHandle(process_handle)

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # The process exists but belongs to somebody this user cannot signal.
        return True

    # Signal 0 also reaches a zombie: a process that has ended but whose parent has
    # not collected it yet. It runs no more, so it counts as gone.
    return not is_zombie(pid)


def is_zombie(pid: int) -> bool:
    """Return whether a process has ended and only waits for its parent to collect it."""
    try:
        with open(f'/proc/{pid}/stat', encoding='utf-8') as stat_file:
            stat_text = stat_file.read()
    except OSError:
        return _is_zombie_by_ps(pid)

    # The command name sits in parentheses and may itself hold spaces or parentheses,
    # so the state is the first field after the last closing parenthesis.
    fields_after_name = stat_text[stat_text.rfind(')') + 1:].split()
    return bool(fields_after_name) and fields_after_name[0] == 'Z'


def _is_zombie_by_ps(pid: int) -> bool:
    """Ask ps for the state where there is no /proc (macOS). An unanswered question counts as no."""
    try:
        completed_process = subprocess.run(
            ['ps', '-o', 'stat=', '-p', str(pid)],
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return completed_process.stdout.strip().startswith('Z')


def holds_lease(record: dict[str, Any]) -> bool:
    """Return whether ending this build from outside risks stranding a lease.

    A build that holds the repository lease may have other sessions riding along,
    and one that holds or waits for the engine lease has other builds queued
    behind it.
    """
    return bool(record.get('coordinated') or record.get('engine_lease_held') or record.get('engine_wait'))


def running_record(result_path: str, started_at: str) -> dict[str, Any] | None:
    """Return the record of the build of `started_at` while it runs with a live process.

    A record left 'running' by a build that died is not a build to stop.
    """
    record = read_result_file(result_path)
    if (
        not isinstance(record, dict) or
        record.get('state') != 'running' or
        record.get('started_at') != started_at
    ):
        return None

    pid = record.get('pid')
    if not isinstance(pid, int) or isinstance(pid, bool) or not is_process_alive(pid):
        return None

    return record


def write_stop_request(stop_path: str, pid: int, requested_by: str) -> None:
    """Leave the request build.py polls for, through a sibling so it never reads half of it."""
    stop_request = {
        'schema': STOP_REQUEST_SCHEMA,
        'pid': pid,
        'requested_at': timestamp_now(),
        'requested_by': requested_by,
    }
    temporary_path = stop_path + '.tmp'
    with open(temporary_path, 'w', encoding='utf-8') as temporary_file:
        json.dump(stop_request, temporary_file, ensure_ascii=False, indent=2)
    os.replace(temporary_path, stop_path)


def wait_for_process_to_end(pid: int, timeout_seconds: float) -> None:
    """Wait until the process is gone, or the time runs out."""
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline and is_process_alive(pid):
        time.sleep(SETTLE_POLL_SECONDS)


def record_cancelled(result_path: str, started_at: str, requested_by: str) -> bool:
    """Record a build ended from outside as cancelled rather than leaving it 'running'.

    A record left 'running' with no process reads as a crash. Only the record of
    that very build is touched, and only once its process is gone. Returns whether
    the record was rewritten.
    """
    record = read_result_file(result_path)
    if (
        not isinstance(record, dict) or
        record.get('state') != 'running' or
        record.get('started_at') != started_at
    ):
        return False

    pid = record.get('pid')
    if isinstance(pid, int) and not isinstance(pid, bool) and is_process_alive(pid):
        return False

    finished_at = timestamp_now()
    started_moment = parse_moment(started_at)
    finished_moment = parse_moment(finished_at)
    duration_seconds = (
        None
        if started_moment is None or finished_moment is None
        else round((finished_moment - started_moment).total_seconds(), 1)
    )

    # A build that waited for the engine is no longer waiting once it is gone.
    payload = {key: value for key, value in record.items() if key != 'engine_wait'}
    payload.update({
        'state': 'completed',
        'exit_code': None,
        'succeeded': False,
        'finished_at': finished_at,
        'duration_seconds': duration_seconds,
        'error_count': 0,
        'errors': [],
        'warning_count': 0,
        'failure_stage': 'cancelled',
        'cancelled': True,
        'cancelled_by': f'{requested_by} (process tree ended)',
        'post_build_hooks': [],
    })
    return write_result_file(result_path, payload)


def stop_build(project_root: str, started_at: str, is_forced: bool, requested_by: str) -> str:
    """Stop the build of `started_at` in a project and return the outcome.

    A build that holds a lease is asked to stop unless `is_forced`; the caller
    offers a forced stop when the build has not ended in time.
    """
    result_directory, result_path, _ = result_paths(project_root)
    record = running_record(result_path, started_at)
    if record is None:
        return OUTCOME_NOT_RUNNING

    build_pid: int = record['pid']
    if not is_forced and holds_lease(record):
        if not record.get('stop_request_path'):
            # A build.py from before stop requests existed never reads one.
            return OUTCOME_NEEDS_FORCE

        write_stop_request(os.path.join(result_directory, STOP_REQUEST_FILENAME), build_pid, requested_by)
        return OUTCOME_REQUESTED

    kill_process_tree(build_pid)
    wait_for_process_to_end(build_pid, KILL_SETTLE_SECONDS)
    record_cancelled(result_path, started_at, requested_by)
    return OUTCOME_ENDED


def main() -> None:
    """Stop the build the arguments name and print the outcome as one JSON line."""
    parser = argparse.ArgumentParser(description='Stop a running UE build of the project in the current directory.')
    parser.add_argument(
        '--started-at',
        required=True,
        metavar='MOMENT',
        help="The 'started_at' of the build to stop, as its record gives it.",
    )
    parser.add_argument(
        '--force',
        action='store_true',
        help='End the process tree even when the build holds a lease.',
    )
    parser.add_argument(
        '--requested-by',
        default=DEFAULT_REQUESTER,
        metavar='NAME',
        help='Who asks, recorded in the stop request and in the cancelled record.',
    )
    arguments = parser.parse_args()

    try:
        outcome = stop_build(os.path.abspath('.'), arguments.started_at, arguments.force, arguments.requested_by)
    except OSError as error:
        print(f'ERROR: Could not stop the build: {error}', file=sys.stderr)
        sys.exit(1)

    print(json.dumps({'outcome': outcome}))


if __name__ == '__main__':
    main()
