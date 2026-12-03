"""Tests of the lease that keeps work requests on one repository apart.

The session coordinator is replaced by a fake launcher that records its calls. Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import os
import unittest

from peer_fixtures import IsolatedTestCase, read_launcher_calls

import work_lease  # noqa: E402


class _FakeClock:
    """A clock the test moves by hand."""

    def __init__(self) -> None:
        """Start the clock at zero."""
        # Current time in seconds.
        self.current_time = 0.0

    def __call__(self) -> float:
        """Return the current time."""
        return self.current_time


class WorkLeaseTests(IsolatedTestCase):
    """Acquiring, renewing and releasing the lease."""

    def test_without_a_launcher_the_request_goes_on(self) -> None:
        """No coordinator means no lease, and releasing it does nothing."""
        lease = work_lease.WorkLease(self.temporary_root)
        self.assertEqual(lease.acquire(), work_lease.LEASE_UNAVAILABLE)
        lease.release()

    def test_lease_is_acquired_and_released_under_the_process_identity(self) -> None:
        """The coordinator is asked for the work resource of the repository, bound to this process."""
        log_path = self.install_fake_launcher()
        lease = work_lease.WorkLease(self.temporary_root)
        self.assertEqual(lease.acquire(), work_lease.LEASE_HELD)
        lease.release()
        lease.release()
        launcher_calls = read_launcher_calls(log_path)
        self.assertEqual(len(launcher_calls), 2, "a second release must not call the coordinator")
        acquire_call, release_call = launcher_calls
        self.assertEqual(acquire_call[:2], ["session-coordination", "scripts/coord.py"])
        self.assertEqual(acquire_call[acquire_call.index("--session-id") + 1], f"peer-{os.getpid()}")
        self.assertEqual(acquire_call[acquire_call.index("--repo") + 1], str(self.temporary_root))
        self.assertEqual(acquire_call[acquire_call.index("acquire") + 1], "peer-work")
        self.assertEqual(acquire_call[acquire_call.index("--ttl") + 1], str(work_lease.LEASE_SECONDS))
        self.assertEqual(acquire_call[acquire_call.index("--pid") + 1], str(os.getpid()))
        self.assertEqual(release_call[release_call.index("release") + 1], "peer-work")

    def test_lease_held_by_another_request_is_busy(self) -> None:
        """The coordinator's answer that somebody else holds the lease stops the request."""
        self.install_fake_launcher(acquire_exit_code=3)
        lease = work_lease.WorkLease(self.temporary_root)
        self.assertEqual(lease.acquire(), work_lease.LEASE_BUSY)

    def test_failing_coordinator_means_no_coordination(self) -> None:
        """Any other answer of the coordinator lets the request go on without a lease."""
        log_path = self.install_fake_launcher(acquire_exit_code=1)
        lease = work_lease.WorkLease(self.temporary_root)
        self.assertEqual(lease.acquire(), work_lease.LEASE_UNAVAILABLE)
        lease.release()
        self.assertEqual(len(read_launcher_calls(log_path)), 1)

    def test_lease_is_renewed_only_when_due(self) -> None:
        """Renewal waits for the interval since the last acquisition or renewal."""
        log_path = self.install_fake_launcher()
        fake_clock = _FakeClock()
        lease = work_lease.WorkLease(self.temporary_root, clock=fake_clock)
        lease.acquire()
        renew_interval = float(work_lease.RENEW_INTERVAL_SECONDS)
        for elapsed_time in (renew_interval - 1, renew_interval, renew_interval * 1.5, renew_interval * 2):
            fake_clock.current_time = elapsed_time
            lease.renew_when_due()
        commands = [
            next(word for word in call if word in ("acquire", "renew"))
            for call in read_launcher_calls(log_path)
        ]
        self.assertEqual(commands, ["acquire", "renew", "renew"])

    def test_lease_that_is_not_held_is_never_renewed(self) -> None:
        """A busy or missing lease is not renewed."""
        log_path = self.install_fake_launcher(acquire_exit_code=3)
        fake_clock = _FakeClock()
        lease = work_lease.WorkLease(self.temporary_root, clock=fake_clock)
        lease.acquire()
        fake_clock.current_time = 1000.0
        lease.renew_when_due()
        self.assertEqual(len(read_launcher_calls(log_path)), 1)


if __name__ == "__main__":
    unittest.main()
