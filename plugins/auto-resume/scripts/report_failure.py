"""Report that a turn died on an API error, for whoever resumes the work.

A harness runs this from its hook for a failed turn. The hook payload names the
failure with one word; a display outside the harness only learns that a turn
failed, in free text. So this script writes the word to a file named after the
session, in the user data area (the directory named by ADF_HOME, by default .adf
below the home directory), and whoever resumes the work reads it from there.

The report holds the session, the time, the harness's word for the failure, its
details, and the harness's own error line. It never holds the agent's words.

The script answers nothing and always exits with 0: a report that cannot be
written must not disturb the session.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Final

# Environment variable that moves the user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# Folder of the failure reports, relative to the user data area: one file per session.
FAILURE_REPORT_DIRECTORY: Final = "state/auto-resume/failures"

# Ending of the name of a report file.
REPORT_FILE_SUFFIX: Final = ".json"

# What a session identifier may consist of. It becomes a file name, so nothing else is accepted.
_SESSION_ID_PATTERN: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")

# How the harness's own error line starts. Any other final message is the agent's words and is left out.
_ERROR_LINE_PREFIX: Final = "API Error"

# Most characters kept of the details and of the error line.
_TEXT_LIMIT: Final = 300

# How old a report may grow before it is removed, in seconds. Reports of sessions nobody resumes
# (a session outside any display that does) would otherwise stay forever.
_MAXIMUM_AGE_SECONDS: Final = 14 * 24 * 60 * 60

# Exit code of the hook, whatever happened.
EXIT_SUCCESS: Final = 0


def failure_report_directory() -> Path:
    """Return the folder the failure reports are kept in."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    user_data_directory = (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)
    return user_data_directory / FAILURE_REPORT_DIRECTORY


def _short_text(value: object) -> str | None:
    """Return a text cut to the limit, or None when the value is not a non-empty text."""
    if not isinstance(value, str) or not value.strip():
        return None

    return value.strip()[:_TEXT_LIMIT]


def report_of(payload: dict[str, Any], now_seconds: float) -> dict[str, Any] | None:
    """Return the report for a hook payload, or None when the payload names no session or no failure."""
    session_id = payload.get("session_id")
    error = payload.get("error")
    if payload.get("hook_event_name") == "Stop":
        native_error = payload.get("native_stop_error")
        if isinstance(native_error, str):
            # Only a known upstream error code is retained, never free-form service text.
            error_match = re.search(r"\b(UNAVAILABLE|RESOURCE_EXHAUSTED|ECONNRESET|ECONNREFUSED)\b", native_error)
            error = (error_match.group(1) if error_match is not None else None)

    if not isinstance(session_id, str) or not _SESSION_ID_PATTERN.match(session_id):
        return None

    if not isinstance(error, str) or not error.strip():
        return None

    final_message = _short_text(payload.get("last_assistant_message"))
    is_error_line = (final_message is not None and final_message.startswith(_ERROR_LINE_PREFIX))
    reported_at = datetime.fromtimestamp(now_seconds, tz=timezone.utc).isoformat(timespec="milliseconds")

    return {
        "session_id": session_id,
        "reported_at": reported_at.replace("+00:00", "Z"),
        "error": error.strip()[:_TEXT_LIMIT],
        "details": _short_text(payload.get("error_details")),
        "message": (final_message if is_error_line else None),
    }


def write_report(report_directory: Path, report: dict[str, Any]) -> Path:
    """Write a report over the session's earlier one, and return its path.

    The text is written beside the file and moved over it, so a reader never sees half a report.
    """
    report_directory.mkdir(parents=True, exist_ok=True)
    report_path = report_directory / f"{report['session_id']}{REPORT_FILE_SUFFIX}"
    staging_path = report_path.with_name(f"{report_path.name}.{os.getpid()}.staging")
    staging_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    os.replace(staging_path, report_path)
    return report_path


def prune_reports(report_directory: Path, maximum_age_seconds: float, now_seconds: float) -> int:
    """Remove every report written longer ago than the given age, and return how many were removed.

    A file that cannot be read or removed is left where it is: another process may hold it.
    """
    if not report_directory.is_dir():
        return 0

    removed_count = 0
    for report_file in sorted(report_directory.iterdir()):
        if report_file.suffix != REPORT_FILE_SUFFIX or not report_file.is_file():
            continue

        try:
            is_stale = (now_seconds - report_file.stat().st_mtime > maximum_age_seconds)
            if is_stale:
                report_file.unlink()
                removed_count += 1
        except OSError:
            continue

    return removed_count


def main() -> int:
    """Write the report for the payload on standard input."""
    try:
        payload = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except ValueError:
        return EXIT_SUCCESS

    if not isinstance(payload, dict):
        return EXIT_SUCCESS

    now_seconds = time.time()
    report = report_of(payload, now_seconds)
    if report is None:
        return EXIT_SUCCESS

    try:
        report_directory = failure_report_directory()
        write_report(report_directory, report)
        prune_reports(report_directory, _MAXIMUM_AGE_SECONDS, now_seconds)
    except OSError:
        return EXIT_SUCCESS

    return EXIT_SUCCESS


if __name__ == "__main__":
    sys.exit(main())
