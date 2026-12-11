"""Start a peer, keep what it said, and stop it when it falls silent.

Every run gets a folder of its own in the user data area. The prompt is saved
there and given to the peer as its standard input; the peer's standard output
and standard error go to one log beside it. The asking session gets back only
the peer's last message and the folder's path, so a long run does not fill its
context, and everything can be read again later.

A peer runs as long as it keeps writing. When neither its log nor its file of
the last message grows for the configured number of seconds, the peer and every
process it started are stopped.

A request that is killed from outside (the asking tool is cancelled) cannot
close its own record. So a running request writes a heartbeat into its record,
and the next request closes every record that never ended and has shown no
heartbeat for a while, marking it as interrupted.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import signal
import subprocess
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Final

from peer_settings import LAST_MESSAGE_FILE, LAST_MESSAGE_STREAM_JSON

# Exit code of a run that was stopped for being silent, as the timeout command of POSIX systems uses.
STOPPED_EXIT_CODE: Final = 124

# Names of the files of one run.
PROMPT_FILE_NAME: Final = "prompt.md"
OUTPUT_FILE_NAME: Final = "output.log"
LAST_MESSAGE_FILE_NAME: Final = "last-message.md"
RECORD_FILE_NAME: Final = "run.json"

# Shown in place of the last message when none could be taken out of the run.
NO_LAST_MESSAGE: Final = "(no last message; see output.log)"

# Seconds between two looks at the output of a running peer.
POLL_INTERVAL_SECONDS: Final = 1.0

# Seconds between two heartbeats written into the record of a running request.
HEARTBEAT_INTERVAL_SECONDS: Final = 30.0

# Seconds without a heartbeat after which a record that never ended is closed as interrupted.
ABANDONED_AFTER_SECONDS: Final = 300.0

# Keys of a record that the heartbeat and the closing of abandoned runs read and write.
_KEY_STARTED_AT: Final = "startedAt"
_KEY_ENDED_AT: Final = "endedAt"
_KEY_HEARTBEAT_AT: Final = "heartbeatAt"

# Seconds a process group is given to end after the polite signal, before it is killed.
_TERMINATE_GRACE_SECONDS: Final = 5.0

# Seconds to wait for a stopped peer to be reaped.
_REAP_TIMEOUT_SECONDS: Final = 10.0

# Format of the time at the start of the name of a run's folder.
_FOLDER_TIME_FORMAT: Final = "%Y%m%d-%H%M%S"

# Name of a run's folder: the time it started, then anything. Only such folders are ever removed.
_RUN_FOLDER_PATTERN: Final = re.compile(r"^\d{8}-\d{6}-")

# Characters that may not appear in a part of a folder name.
_UNSAFE_NAME_CHARACTERS: Final = re.compile(r"[^A-Za-z0-9._-]")

# Called once per look at a running peer.
TickCallback = Callable[[], None]


@dataclass(frozen=True)
class RunOutcome:
    """How the peer's process ended."""

    # Exit code of the peer's process.
    process_exit_code: int

    # Whether the peer was stopped for being silent.
    is_stopped: bool


def create_run_folder(runs_directory: Path, use_name: str, peer_name: str) -> Path:
    """Create the folder of a new run and return it."""
    runs_directory.mkdir(parents=True, exist_ok=True)
    started_text = datetime.now(timezone.utc).strftime(_FOLDER_TIME_FORMAT)
    base_name = f"{started_text}-{_safe_name(use_name)}-{_safe_name(peer_name)}-{os.getpid()}"
    attempt_number = 1
    while True:
        folder_name = (base_name if attempt_number == 1 else f"{base_name}-{attempt_number}")
        run_folder = runs_directory / folder_name
        try:
            run_folder.mkdir()
        except FileExistsError:
            attempt_number += 1
            continue

        return run_folder


def utc_timestamp() -> str:
    """Return the current time in UTC, in the ISO 8601 form."""
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def write_record(run_folder: Path, record: dict[str, object]) -> None:
    """Write the record of a run."""
    record_text = json.dumps(record, ensure_ascii=False, indent=2) + "\n"
    (run_folder / RECORD_FILE_NAME).write_text(record_text, encoding="utf-8", newline="\n")


class RecordHeartbeat:
    """Keeps the record of a running request showing that the request is still alive."""

    def __init__(self, run_folder: Path, record: dict[str, object]) -> None:
        # Folder of the run whose record is written.
        self._run_folder = run_folder

        # Record of the run; the heartbeat is set in it before each write.
        self._record = record

        # Monotonic time of the last attempt to write the heartbeat, or None before the first.
        self._last_beat_time: float | None = None

    def beat(self) -> None:
        """Write the current time into the record as its heartbeat."""
        self._last_beat_time = time.monotonic()
        self._record[_KEY_HEARTBEAT_AT] = utc_timestamp()
        write_record(self._run_folder, self._record)

    def beat_when_due(self) -> None:
        """Write the heartbeat when the interval has passed. A record that cannot be written does not stop the run."""
        if (
            self._last_beat_time is not None and
            time.monotonic() - self._last_beat_time < HEARTBEAT_INTERVAL_SECONDS
        ):
            return

        try:
            self.beat()
        except OSError:
            return


def close_abandoned_runs(runs_directory: Path, current_time: datetime | None = None) -> list[Path]:
    """Close the records of runs that never ended and have shown no heartbeat for long. Return their folders.

    Such a run was killed from outside before it could close its own record.
    Its end is set to the last time it was seen alive (its heartbeat, or its
    start when it wrote none). A record that cannot be read is left alone.
    """
    now = (current_time if current_time is not None else datetime.now(timezone.utc))
    closed_folders: list[Path] = []
    for run_folder in _run_folders(runs_directory):
        record = _read_record(run_folder)
        if record is None or record.get(_KEY_ENDED_AT) is not None:
            continue

        last_seen_time = (_parse_time(record.get(_KEY_HEARTBEAT_AT)) or _parse_time(record.get(_KEY_STARTED_AT)))
        if last_seen_time is None or (now - last_seen_time).total_seconds() < ABANDONED_AFTER_SECONDS:
            continue

        record.update(
            {
                _KEY_ENDED_AT: last_seen_time.isoformat(timespec="seconds"),
                "interrupted": True,
                "abandoned": True,
                "closedAt": utc_timestamp(),
            }
        )
        try:
            write_record(run_folder, record)
        except OSError:
            continue

        closed_folders.append(run_folder)

    return closed_folders


def run_and_wait(
    command_line: list[str],
    project_root: Path,
    run_folder: Path,
    idle_timeout_seconds: float,
    watches_last_message: bool,
    on_tick: TickCallback | None = None,
) -> RunOutcome:
    """Start the peer on the saved prompt, wait while it writes, and stop it when it falls silent.

    Raises OSError when the peer cannot be started. When this process is
    interrupted, the peer is stopped before the interruption goes on.
    """
    output_path = run_folder / OUTPUT_FILE_NAME
    last_message_path = run_folder / LAST_MESSAGE_FILE_NAME
    with (
        (run_folder / PROMPT_FILE_NAME).open("rb") as prompt_file,
        output_path.open("wb") as output_file,
    ):
        process = subprocess.Popen(
            command_line,
            cwd=project_root,
            stdin=prompt_file,
            stdout=output_file,
            stderr=subprocess.STDOUT,
            start_new_session=(os.name != "nt"),
        )
        try:
            is_stopped = _wait_while_writing(
                process,
                output_path,
                (last_message_path if watches_last_message else None),
                idle_timeout_seconds,
                on_tick,
            )
        except BaseException:
            # Interrupted (or failed) while the peer runs: the peer must not outlive this process.
            stop_process_tree(process)
            raise

    if is_stopped:
        with output_path.open("a", encoding="utf-8", newline="\n") as output_text_file:
            output_text_file.write(f"\n[peer] stopped after {format_seconds(idle_timeout_seconds)} s without output\n")

    process_exit_code = (process.returncode if process.returncode is not None else -1)
    return RunOutcome(process_exit_code=process_exit_code, is_stopped=is_stopped)


def stop_process_tree(process: subprocess.Popen[bytes]) -> None:
    """Stop a process and every process it started, and reap it."""
    if process.poll() is not None:
        return

    if os.name == "nt":
        subprocess.run(
            ["taskkill", "/T", "/F", "/PID", str(process.pid)],
            capture_output=True,
            check=False,
        )
    else:
        _signal_group(process.pid, signal.SIGTERM)
        try:
            process.wait(timeout=_TERMINATE_GRACE_SECONDS)
        except subprocess.TimeoutExpired:
            _signal_group(process.pid, signal.SIGKILL)

    try:
        process.wait(timeout=_REAP_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


def extract_last_message(run_folder: Path, last_message_mode: str) -> str | None:
    """Take the peer's last message out of a finished run, and keep it in the run's file of the last message.

    Returns None when the run has no last message.
    """
    last_message_path = run_folder / LAST_MESSAGE_FILE_NAME
    if last_message_mode == LAST_MESSAGE_FILE:
        last_message = _read_text(last_message_path)
        return (last_message if last_message and last_message.strip() else None)

    output_text = _read_text(run_folder / OUTPUT_FILE_NAME) or ""
    last_message = (
        _last_stream_result(output_text)
        if last_message_mode == LAST_MESSAGE_STREAM_JSON
        else output_text
    )
    if last_message is None or not last_message.strip():
        return None

    last_message_path.write_text(last_message, encoding="utf-8", newline="\n")
    return last_message


def prune_runs(runs_directory: Path, keep_count: int, current_run_folder: Path) -> None:
    """Remove the oldest run folders beyond the number to keep. The current run is never removed."""
    run_folders = _run_folders(runs_directory)
    surplus_count = len(run_folders) - keep_count
    for run_folder in run_folders:
        if surplus_count <= 0:
            break

        if run_folder == current_run_folder:
            continue

        shutil.rmtree(run_folder, ignore_errors=True)
        surplus_count -= 1


def format_seconds(seconds: float) -> str:
    """Return a number of seconds without a needless fraction."""
    return f"{seconds:g}"


def _run_folders(runs_directory: Path) -> list[Path]:
    """Return the folders of the runs, oldest first, or none when the directory cannot be read."""
    try:
        return sorted(
            entry
            for entry in runs_directory.iterdir()
            if entry.is_dir() and _RUN_FOLDER_PATTERN.match(entry.name)
        )
    except OSError:
        return []


def _read_record(run_folder: Path) -> dict[str, object] | None:
    """Return the record of a run, or None when it is missing or is not a JSON object."""
    try:
        record = json.loads((run_folder / RECORD_FILE_NAME).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None

    return (record if isinstance(record, dict) else None)


def _parse_time(value: object) -> datetime | None:
    """Return a time written by utc_timestamp, or None when the value is not one. A time without a zone is UTC."""
    if not isinstance(value, str):
        return None

    try:
        parsed_time = datetime.fromisoformat(value)
    except ValueError:
        return None

    return (parsed_time if parsed_time.tzinfo is not None else parsed_time.replace(tzinfo=timezone.utc))


def _wait_while_writing(
    process: subprocess.Popen[bytes],
    output_path: Path,
    last_message_path: Path | None,
    idle_timeout_seconds: float,
    on_tick: TickCallback | None,
) -> bool:
    """Wait for the process to end, and stop it when its output stops growing. Return whether it was stopped."""
    last_sizes = _output_sizes(output_path, last_message_path)
    last_growth_time = time.monotonic()
    while True:
        try:
            process.wait(timeout=POLL_INTERVAL_SECONDS)
            return False
        except subprocess.TimeoutExpired:
            pass

        if on_tick is not None:
            on_tick()

        current_sizes = _output_sizes(output_path, last_message_path)
        current_time = time.monotonic()
        if current_sizes != last_sizes:
            last_sizes = current_sizes
            last_growth_time = current_time
            continue

        if current_time - last_growth_time >= idle_timeout_seconds:
            stop_process_tree(process)
            return True


def _output_sizes(output_path: Path, last_message_path: Path | None) -> tuple[int, int]:
    """Return the sizes of the log and of the file of the last message, a missing file counting as empty."""
    return (_file_size(output_path), (_file_size(last_message_path) if last_message_path is not None else 0))


def _file_size(path: Path) -> int:
    """Return the size of a file, or 0 when it cannot be read."""
    try:
        return path.stat().st_size
    except OSError:
        return 0


def _signal_group(process_id: int, signal_number: int) -> None:
    """Send a signal to the process group a process leads, ignoring a group that is gone."""
    try:
        os.killpg(process_id, signal_number)
    except (OSError, AttributeError):
        return


def _last_stream_result(output_text: str) -> str | None:
    """Return the text of the last JSON line that reports the result, or None when there is none.

    Two forms are read: {"type": "result", "result": "<text>"}, and
    {"event": "result", "result": {"response": "<text>"}}.
    """
    last_result: str | None = None
    for line in output_text.splitlines():
        stripped_line = line.strip()
        if not stripped_line.startswith("{"):
            continue

        try:
            event = json.loads(stripped_line)
        except json.JSONDecodeError:
            continue

        if not isinstance(event, dict):
            continue

        result = event.get("result")
        if event.get("type") == "result" and isinstance(result, str):
            last_result = result
        elif event.get("event") == "result" and isinstance(result, dict) and isinstance(result.get("response"), str):
            last_result = result["response"]

    return last_result


def _read_text(path: Path) -> str | None:
    """Return the text of a file, decoded leniently, or None when it cannot be read."""
    try:
        return path.read_bytes().decode("utf-8", "replace")
    except OSError:
        return None


def _safe_name(name: str) -> str:
    """Return a name made safe to be part of a folder name."""
    return (_UNSAFE_NAME_CHARACTERS.sub("_", name) or "_")
