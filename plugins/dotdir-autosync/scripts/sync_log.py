"""Keep a line for everything the sync did that somebody may want to find later.

The sync runs unattended, inside a hook that prints nothing. Whatever it held
back, and whatever failed, would otherwise be invisible. Each line holds the
time, the repository's folder name, what happened, and a short detail: paths and
exit codes, never the content of a file and never what git printed (which can
hold a remote's address).

The log lives in the user data area, outside every repository the sync keeps.
"""

from __future__ import annotations

from datetime import datetime
from pathlib import Path
from typing import Final

from sync_settings import user_data_directory

# The log, relative to the user data area.
LOG_FILE: Final = "state/dotdir-autosync/autosync.log"

# Size at which the log is cut back to its newer half, in bytes.
MAXIMUM_LOG_BYTES: Final = 256 * 1024

# Seconds for which a state that lasts is not written again in the same words.
_CONDITION_REPEAT_SECONDS: Final = 24 * 60 * 60

# Most characters of a detail. A sync that holds back hundreds of paths names the first ones.
_DETAIL_LIMIT: Final = 2000


def log_path() -> Path:
    """Return where the log is kept."""
    return user_data_directory() / LOG_FILE


def detail_of_paths(paths: list[str]) -> str:
    """Return the given paths as one detail, with their number first."""
    return f"{len(paths)}: {', '.join(paths)}"


def _shown_detail(detail: str) -> str:
    """Return a detail as it is written: on one line, cut to the limit, with bytes that are not text spelled out."""
    one_line = " ".join(detail.split())[:_DETAIL_LIMIT]
    return one_line.encode("utf-8", "backslashreplace").decode("utf-8")


def _is_recently_logged(repository_name: str, event: str, shown_detail: str, moment: datetime) -> bool:
    """Return whether the newest line of the repository with this event says the same and is recent."""
    try:
        logged_lines = log_path().read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return False

    for logged_line in reversed(logged_lines):
        fields = logged_line.split("\t")
        if len(fields) != 4 or fields[1] != repository_name or fields[2] != event:
            continue

        try:
            age_seconds = (moment - datetime.fromisoformat(fields[0])).total_seconds()
        except (ValueError, TypeError):
            return False

        return fields[3] == shown_detail and age_seconds < _CONDITION_REPEAT_SECONDS

    return False


def append_line(repository_name: str, event: str, detail: str = "") -> None:
    """Add one line to the log. A log that cannot be written is not worth failing the sync for."""
    moment = datetime.now().astimezone().isoformat(timespec="seconds")
    line = "\t".join((moment, repository_name, event, _shown_detail(detail))) + "\n"
    try:
        log_file = log_path()
        log_file.parent.mkdir(parents=True, exist_ok=True)
        if log_file.is_file() and log_file.stat().st_size > MAXIMUM_LOG_BYTES:
            kept_lines = log_file.read_text(encoding="utf-8", errors="replace").splitlines(keepends=True)
            log_file.write_text("".join(kept_lines[len(kept_lines) // 2:]), encoding="utf-8")

        with log_file.open("a", encoding="utf-8") as log_stream:
            log_stream.write(line)
    except OSError:
        return


def append_condition(repository_name: str, event: str, detail: str = "") -> None:
    """Add a line for a state that lasts, unless the repository's newest line with this event says the same.

    A file that is held back stays held back at every sync until somebody deals with it. One line a
    day says so; a line per turn would bury everything else.
    """
    if _is_recently_logged(repository_name, event, _shown_detail(detail), datetime.now().astimezone()):
        return

    append_line(repository_name, event, detail)
