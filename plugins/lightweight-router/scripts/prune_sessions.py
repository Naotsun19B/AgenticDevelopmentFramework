"""Remove the status files of sessions that are long gone.

Each session whose turns were judged leaves one status file in the user data area
(the directory named by ADF_HOME, by default .adf below the home directory).
Nothing removes a file when its session ends, because a display still shows
what it says for a while. This script removes the files nobody has written for
two weeks. It is run by whoever writes the files, never by a display.

Prints one JSON line: {"removed": <number of files removed>}.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from pathlib import Path
from typing import Final

# Environment variable that moves the user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# Folder of the status files, relative to the user data area.
SESSION_STATUS_DIRECTORY: Final = "state/lightweight-router/sessions"

# Ending of the name of a status file.
STATUS_FILE_SUFFIX: Final = ".json"

# How old a file may grow before it is removed, in days, when the command line does not say.
DEFAULT_MAXIMUM_AGE_DAYS: Final = 14.0

# Seconds in one day.
_SECONDS_PER_DAY: Final = 24 * 60 * 60


def session_status_directory() -> Path:
    """Return the folder the status files are kept in."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    user_data_directory = (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)
    return user_data_directory / SESSION_STATUS_DIRECTORY


def prune_sessions(status_directory: Path, maximum_age_seconds: float, now_seconds: float) -> int:
    """Remove every status file last written longer ago than the given age, and return how many were removed.

    A file that cannot be read or removed is left where it is: another process may hold it.
    """
    if not status_directory.is_dir():
        return 0

    removed_count = 0
    for status_file in sorted(status_directory.iterdir()):
        if status_file.suffix != STATUS_FILE_SUFFIX or not status_file.is_file():
            continue

        try:
            is_stale = (now_seconds - status_file.stat().st_mtime > maximum_age_seconds)
            if is_stale:
                status_file.unlink()
                removed_count += 1
        except OSError:
            continue

    return removed_count


def main() -> None:
    """Remove the stale status files and print how many were removed."""
    argument_parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    argument_parser.add_argument(
        "--maximum-age-days",
        type=float,
        default=DEFAULT_MAXIMUM_AGE_DAYS,
        help="remove files last written longer ago than this many days",
    )
    arguments = argument_parser.parse_args()

    removed_count = prune_sessions(
        session_status_directory(),
        arguments.maximum_age_days * _SECONDS_PER_DAY,
        time.time(),
    )
    print(json.dumps({"removed": removed_count}))


if __name__ == "__main__":
    main()
