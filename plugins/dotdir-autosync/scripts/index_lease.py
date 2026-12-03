"""Take turns on a repository's index with the sessions that share it.

The sync runs at the end of every turn, in every session, against a repository
that several sessions edit at once. Staging everything therefore stages whatever
another session happens to have half-staged for a commit of its own. When the
session-coordination pack is installed, the sync takes the same lease on the
index that a commit made through an agent's shell takes, and stands down when
somebody else holds it: the next sync picks the changes up.

The pack is optional. Without it, or when its coordinator cannot be reached, the
sync goes on uncoordinated: a skipped sync is a turn that was not saved, which
costs more than a rare collision.

The lease is held under an identity of the sync's own, not the session's. As the
session it would re-enter a lease the session is still using for a commit it is
in the middle of, and then release it from under that commit.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path
from typing import Final

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# The pack that coordinates sessions, and its coordinator.
_COORDINATOR_PACK: Final = "session-coordination"
_COORDINATOR_SCRIPT: Final = "scripts/coord.py"

# Name of the lease on a repository's index.
_INDEX_RESOURCE: Final = "index"

# Seconds the lease lasts when nobody releases it. Staging, committing and pushing take seconds,
# and a sync that was killed must not hold the index until somebody notices.
_LEASE_SECONDS: Final = 300

# Exit code with which the coordinator says that another live session holds the lease.
_HELD_BY_ANOTHER_EXIT_CODE: Final = 3

# Seconds the coordinator may take to answer.
_COORDINATOR_TIMEOUT_SECONDS: Final = 20

# The sync holds the lease and must release it.
LEASE_HELD: Final = "held"

# Another session holds the lease: the sync stands down.
LEASE_BUSY: Final = "busy"

# No coordinator answered: the sync goes on without a lease.
LEASE_UNAVAILABLE: Final = "unavailable"


def lease_holder() -> str:
    """Return the identity this process holds leases under."""
    return f"autosync-{os.getpid()}"


def _run_coordinator(repository_path: Path, holder: str, *arguments: str) -> int | None:
    """Call the coordinator for the repository, and return its exit code, or None when it could not be run."""
    launcher = os.environ.get(LAUNCHER_VARIABLE, "").strip()
    if not launcher or not os.path.isfile(launcher):
        return None

    command = [
        sys.executable,
        launcher,
        _COORDINATOR_PACK,
        _COORDINATOR_SCRIPT,
        "--session-id",
        holder,
        "--repo",
        str(repository_path),
        *arguments,
    ]
    try:
        completed_process = subprocess.run(
            command,
            cwd=repository_path,
            capture_output=True,
            check=False,
            timeout=_COORDINATOR_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.SubprocessError):
        return None

    return completed_process.returncode


def acquire_index(repository_path: Path, holder: str) -> str:
    """Ask for the lease on the repository's index, and return which of the three states the sync is in."""
    exit_code = _run_coordinator(
        repository_path,
        holder,
        "acquire",
        _INDEX_RESOURCE,
        "--ttl",
        str(_LEASE_SECONDS),
        "--purpose",
        f"auto-sync {repository_path.name}",
    )
    if exit_code == 0:
        return LEASE_HELD

    if exit_code == _HELD_BY_ANOTHER_EXIT_CODE:
        return LEASE_BUSY

    return LEASE_UNAVAILABLE


def release_index(repository_path: Path, holder: str) -> None:
    """Give the lease on the repository's index back."""
    _run_coordinator(repository_path, holder, "release", _INDEX_RESOURCE)
