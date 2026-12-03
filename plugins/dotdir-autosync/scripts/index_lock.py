"""Deal with the lock file a killed git leaves on a repository's index.

git creates ``index.lock`` while it writes the index and removes it when it is
done. A git that is killed in between (a hook that ran out of time, a closed
window) leaves the file behind, and from then on every git command that writes
the index fails until somebody deletes it by hand. An unattended sync would fail
at every turn, in silence.

So a lock is removed here, but only when nothing can still be holding it: the
file is older than any git command of the sync could run, and no git process is
alive on the machine. Deleting a lock that is in use would corrupt the index, so
every doubt leaves the lock alone.
"""

from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path
from typing import Final

from git_repository import GitCommandError, GitRepository

# Seconds a lock must have been left untouched before it may be removed.
STALE_LOCK_SECONDS: Final = 300

# Seconds the question "is a git process alive" may take.
_PROCESS_LIST_TIMEOUT_SECONDS: Final = 15

# No lock is on the index.
LOCK_ABSENT: Final = "absent"

# A lock was on the index, nothing could be holding it, and it was removed.
LOCK_REMOVED: Final = "removed"

# A lock is on the index and was left alone.
LOCK_PRESENT: Final = "present"


def is_git_running() -> bool:
    """Return whether a git process is alive on this machine. Not being able to tell counts as alive."""
    is_windows = sys.platform.startswith("win")
    command = (
        ["tasklist", "/FI", "IMAGENAME eq git.exe", "/FO", "CSV", "/NH"] if is_windows else
        ["pgrep", "-x", "git"]
    )
    try:
        completed_process = subprocess.run(
            command,
            capture_output=True,
            check=False,
            timeout=_PROCESS_LIST_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.SubprocessError):
        return True

    if is_windows:
        return completed_process.returncode != 0 or b"git.exe" in completed_process.stdout.lower()

    # pgrep answers 0 when a process matched, 1 when none did, and anything else when it failed.
    return completed_process.returncode != 1


def index_lock_path(repository: GitRepository) -> Path | None:
    """Return where git puts the lock of the repository's index, or None when git cannot say."""
    try:
        lock_text = repository.output("rev-parse", "--git-path", "index.lock").decode("utf-8").strip()
    except (GitCommandError, UnicodeDecodeError):
        return None

    return (repository.path / lock_text if lock_text else None)


def clear_stale_lock(repository: GitRepository) -> str:
    """Remove the lock on the repository's index when nothing can be holding it, and return what was found."""
    lock_path = index_lock_path(repository)
    if lock_path is None or not lock_path.exists():
        return LOCK_ABSENT

    try:
        lock_age_seconds = time.time() - lock_path.stat().st_mtime
    except OSError:
        return LOCK_PRESENT

    if lock_age_seconds < STALE_LOCK_SECONDS or is_git_running():
        return LOCK_PRESENT

    try:
        lock_path.unlink()
    except OSError:
        return LOCK_PRESENT

    return LOCK_REMOVED
