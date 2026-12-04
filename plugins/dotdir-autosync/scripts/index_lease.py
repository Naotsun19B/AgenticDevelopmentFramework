"""Take turns on a repository's index with the sessions that share it.

The sync runs at the end of every turn, in every session, against a repository
that several sessions edit at once. Staging everything therefore stages whatever
another session happens to have half-staged for a commit of its own. When the
session-coordination pack is installed, the sync takes the same lease on the
index that a commit made through an agent's shell takes, and stands down when
somebody else holds it: the next sync picks the changes up.

The pack is optional. Without it - no launcher, or a launcher that says the
coordinator is not installed - the sync goes on uncoordinated. When the pack is
installed and its coordinator cannot be asked (it fails, ends in an unforeseen
way, or does not answer in time), the sync stands down as well: going on would
bring back the collision the pack is there to prevent, and the next sync tries
again. The coordinator decides for itself when coordination is unavailable, and
then answers that the caller may proceed; that answer is taken as given.

The lease is held under an identity of the sync's own, not the session's. As the
session it would re-enter a lease the session is still using for a commit it is
in the middle of, and then release it from under that commit.
"""

from __future__ import annotations

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# First argument that asks the launcher where a script is instead of running it.
_LOCATE_OPTION: Final = "--locate"

# Exit code with which the launcher, asked where a script is, says that it is not installed.
_NOT_INSTALLED_EXIT_CODE: Final = 1

# Seconds the launcher may take to say where a script is. It runs nothing, so the answer is quick.
_LOCATE_TIMEOUT_SECONDS: Final = 10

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

# Sessions are not coordinated here: the sync goes on without a lease.
LEASE_UNAVAILABLE: Final = "unavailable"

# The coordinator is, or may be, installed and could not be asked: the sync stands down this time.
LEASE_FAILED: Final = "failed"


@dataclass(frozen=True)
class IndexLease:
    """Where the sync stands with the lease on a repository's index."""

    # One of the lease states above.
    state: str

    # Why the lease could not be had, for the log: what was called and how it ended. Empty otherwise.
    detail: str = ""


@dataclass(frozen=True)
class _LauncherRun:
    """How one call of the launcher ended."""

    # Exit code of the call, or None when it could not be started or ran out of time.
    exit_code: int | None

    # What went wrong when there is no exit code. Empty otherwise.
    failure: str = ""

    def description(self) -> str:
        """Return how the call ended, in a few words for the log."""
        return (f"exit {self.exit_code}" if self.exit_code is not None else self.failure)


def lease_holder() -> str:
    """Return the identity this process holds leases under."""
    return f"autosync-{os.getpid()}"


def _launcher_path() -> str | None:
    """Return the launcher this process was started by, or None when it was started some other way."""
    launcher = os.environ.get(LAUNCHER_VARIABLE, "").strip()
    return (launcher if launcher and os.path.isfile(launcher) else None)


def _run_launcher(
    launcher: str,
    repository_path: Path,
    launcher_arguments: tuple[str, ...],
    timeout_seconds: int,
) -> _LauncherRun:
    """Call the launcher with the given arguments in the repository, and return how the call ended."""
    try:
        completed_process = subprocess.run(
            [sys.executable, launcher, *launcher_arguments],
            cwd=repository_path,
            capture_output=True,
            check=False,
            timeout=timeout_seconds,
        )
    except subprocess.TimeoutExpired:
        return _LauncherRun(exit_code=None, failure=f"no answer in {timeout_seconds} s")
    except (OSError, subprocess.SubprocessError):
        return _LauncherRun(exit_code=None, failure="could not be started")

    return _LauncherRun(exit_code=completed_process.returncode)


def _coordinator_arguments(repository_path: Path, holder: str, *arguments: str) -> tuple[str, ...]:
    """Return the launcher's arguments that run one command of the coordinator for the repository."""
    return (
        _COORDINATOR_PACK,
        _COORDINATOR_SCRIPT,
        "--session-id",
        holder,
        "--repo",
        str(repository_path),
        *arguments,
    )


def acquire_index(repository_path: Path, holder: str) -> IndexLease:
    """Ask for the lease on the repository's index, and return where the sync stands with it.

    Whether the coordinator is installed is the launcher's knowledge, so the launcher is asked first.
    Asked where a script is, it answers 0 when it is installed and 1 when it is not, and runs nothing.
    Any other ending of that question leaves it unknown whether sessions are coordinated, and counts
    as a failure: only a known absence lets the sync go on without a lease.
    """
    launcher = _launcher_path()
    if launcher is None:
        return IndexLease(state=LEASE_UNAVAILABLE)

    locate_run = _run_launcher(
        launcher,
        repository_path,
        (_LOCATE_OPTION, _COORDINATOR_PACK, _COORDINATOR_SCRIPT),
        _LOCATE_TIMEOUT_SECONDS,
    )
    if locate_run.exit_code == _NOT_INSTALLED_EXIT_CODE:
        return IndexLease(state=LEASE_UNAVAILABLE)

    if locate_run.exit_code != 0:
        return IndexLease(state=LEASE_FAILED, detail=f"launcher {_LOCATE_OPTION} {locate_run.description()}")

    acquire_run = _run_launcher(
        launcher,
        repository_path,
        _coordinator_arguments(
            repository_path,
            holder,
            "acquire",
            _INDEX_RESOURCE,
            "--ttl",
            str(_LEASE_SECONDS),
            "--purpose",
            f"auto-sync {repository_path.name}",
        ),
        _COORDINATOR_TIMEOUT_SECONDS,
    )
    if acquire_run.exit_code == 0:
        return IndexLease(state=LEASE_HELD)

    if acquire_run.exit_code == _HELD_BY_ANOTHER_EXIT_CODE:
        return IndexLease(state=LEASE_BUSY)

    return IndexLease(state=LEASE_FAILED, detail=f"coordinator acquire {acquire_run.description()}")


def release_index(repository_path: Path, holder: str) -> None:
    """Give the lease on the repository's index back. A release that fails is left to the lease's expiry."""
    launcher = _launcher_path()
    if launcher is None:
        return

    _run_launcher(
        launcher,
        repository_path,
        _coordinator_arguments(repository_path, holder, "release", _INDEX_RESOURCE),
        _COORDINATOR_TIMEOUT_SECONDS,
    )
