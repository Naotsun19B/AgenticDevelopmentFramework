"""Let one work request at a time write to a repository.

A work request starts a peer that writes to the same work tree the asking
session uses. Two requests at once in one repository would edit the same files
and mix their changes in each other's summaries. When the session-coordination
pack is installed, a request holds a lease on the repository for as long as the
peer runs, and a second request is refused while the first one holds it.

The pack is optional. Without it, or when its coordinator cannot be reached, the
request goes on uncoordinated: the coordination only ever keeps requests apart,
it is not what makes a request safe.

The lease is held under an identity of this process, not of the asking session,
so that it never re-enters a lease the session holds for something else. The
lease is tied to this process's id as well, but the coordinator cannot always
tell a dead process from a live one (on Windows it never can), so what ends the
lease of a request that was killed without releasing it is its short life: it
is renewed often while the peer runs, and lapses minutes after the renewals stop.
"""

from __future__ import annotations

import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Final

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# The pack that coordinates sessions, and its coordinator.
_COORDINATOR_PACK: Final = "session-coordination"
_COORDINATOR_SCRIPT: Final = "scripts/coord.py"

# Name of the lease on a repository for a work request.
WORK_RESOURCE: Final = "peer-work"

# Seconds the lease lasts when nobody renews or releases it. Short, because it is
# all that frees the repository after a request that was killed.
LEASE_SECONDS: Final = 180

# Seconds between two renewals while a peer runs. Well below the life of the lease.
RENEW_INTERVAL_SECONDS: Final = 60

# Exit code with which the coordinator says that another live session holds the lease.
_HELD_BY_ANOTHER_EXIT_CODE: Final = 3

# Seconds the coordinator may take to answer.
_COORDINATOR_TIMEOUT_SECONDS: Final = 20

# The request holds the lease and must release it.
LEASE_HELD: Final = "held"

# Another request holds the lease: this one does not start.
LEASE_BUSY: Final = "busy"

# No coordinator answered: the request goes on without a lease.
LEASE_UNAVAILABLE: Final = "unavailable"

# Returns the current time in seconds, on a clock that only moves forward.
Clock = Callable[[], float]


def lease_holder() -> str:
    """Return the identity this process holds the lease under."""
    return f"peer-{os.getpid()}"


class WorkLease:
    """The lease of one work request on one repository."""

    def __init__(self, repository_path: Path, clock: Clock = time.monotonic) -> None:
        """Prepare the lease of a request on the repository at the given path. Nothing is asked yet."""
        # Root of the repository the peer writes to.
        self._repository_path = repository_path

        # Identity the lease is held under.
        self._holder = lease_holder()

        # Clock that decides when the lease is renewed.
        self._clock = clock

        # State of the lease: held, busy or unavailable. Empty until it is asked for.
        self.state = ""

        # Time of the last acquisition or renewal.
        self._last_renewal_time = 0.0

    def acquire(self) -> str:
        """Ask for the lease, and return which of the three states the request is in."""
        exit_code = self._run_coordinator(
            "acquire",
            WORK_RESOURCE,
            "--ttl",
            str(LEASE_SECONDS),
            "--pid",
            str(os.getpid()),
            "--purpose",
            f"peer work request in {self._repository_path.name}",
        )
        if exit_code == 0:
            self.state = LEASE_HELD
        elif exit_code == _HELD_BY_ANOTHER_EXIT_CODE:
            self.state = LEASE_BUSY
        else:
            self.state = LEASE_UNAVAILABLE

        self._last_renewal_time = self._clock()
        return self.state

    def renew_when_due(self) -> None:
        """Renew a held lease when the renewal interval has passed since the last one."""
        if self.state != LEASE_HELD:
            return

        current_time = self._clock()
        if current_time - self._last_renewal_time < RENEW_INTERVAL_SECONDS:
            return

        self._last_renewal_time = current_time
        self._run_coordinator("renew", WORK_RESOURCE, "--ttl", str(LEASE_SECONDS))

    def release(self) -> None:
        """Give a held lease back. Releasing twice, or a lease that is not held, does nothing."""
        if self.state != LEASE_HELD:
            return

        self.state = ""
        self._run_coordinator("release", WORK_RESOURCE)

    def _run_coordinator(self, *arguments: str) -> int | None:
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
            self._holder,
            "--repo",
            str(self._repository_path),
            *arguments,
        ]
        try:
            completed_process = subprocess.run(
                command,
                cwd=self._repository_path,
                capture_output=True,
                check=False,
                timeout=_COORDINATOR_TIMEOUT_SECONDS,
            )
        except (OSError, subprocess.SubprocessError):
            return None

        return completed_process.returncode
