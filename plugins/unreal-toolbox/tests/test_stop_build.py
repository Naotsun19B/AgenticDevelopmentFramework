"""Tests of stopping a running build from outside.

A real process stands in for the build: the script under test looks at whether
the recorded process is alive and ends its process tree, and neither is worth
faking. Nothing here needs an engine or a project; the project is an empty
temporary folder holding only the build's record.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import stop_build  # noqa: E402

# Where the build's record lies below a project.
_RESULT_DIRECTORY: Final = Path("Saved") / "UnrealToolbox"

# Moment the stand-in build says it started at.
_STARTED_AT: Final = "2026-01-01T12:00:00+09:00"

# Who asks for the stop in these tests.
_REQUESTER: Final = "test stop button"

# Seconds the stand-in build would run when nobody stopped it.
_STAND_IN_LIFETIME_SECONDS: Final = 120

# Seconds a stopped stand-in gets to be reaped.
_REAP_TIMEOUT_SECONDS: Final = 10


class StopBuildTests(unittest.TestCase):
    """The outcomes of a stop, and what each leaves in the project."""

    def setUp(self) -> None:
        """Create an empty project with the folder a build records itself in."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Project the stand-in build belongs to.
        self.project_root = Path(temporary_directory.name)

        # File the build records itself in.
        self.result_path = self.project_root / _RESULT_DIRECTORY / "last-build.json"

        # File a stop request is left in.
        self.stop_path = self.project_root / _RESULT_DIRECTORY / "stop-request.json"

        self.result_path.parent.mkdir(parents=True)

    def _start_stand_in(self) -> subprocess.Popen[bytes]:
        """Start the process that stands in for a build, ended with the test when still running."""
        stand_in = subprocess.Popen(
            [sys.executable, "-c", f"import time; time.sleep({_STAND_IN_LIFETIME_SECONDS})"],
        )
        self.addCleanup(self._end_stand_in, stand_in)
        return stand_in

    def _end_stand_in(self, stand_in: subprocess.Popen[bytes]) -> None:
        """End the stand-in when the test left it running."""
        if stand_in.poll() is None:
            stand_in.kill()
        stand_in.wait(timeout=_REAP_TIMEOUT_SECONDS)

    def _write_record(self, pid: int, **fields: Any) -> None:
        """Write the record of a running build, with `fields` over the basic ones."""
        record = {
            "schema": 1,
            "state": "running",
            "pid": pid,
            "started_at": _STARTED_AT,
            "build_target": "SampleEditor",
            "stop_request_path": "Saved/UnrealToolbox/stop-request.json",
            **fields,
        }
        self.result_path.write_text(json.dumps(record), encoding="utf-8")

    def _read_record(self) -> dict[str, Any]:
        """Return the build's record as it lies in the project now."""
        return json.loads(self.result_path.read_text(encoding="utf-8"))

    def _stop(self, started_at: str = _STARTED_AT, is_forced: bool = False) -> str:
        """Stop the build of `started_at` and return the outcome."""
        return stop_build.stop_build(str(self.project_root), started_at, is_forced, _REQUESTER)

    def test_project_without_a_record_has_nothing_to_stop(self) -> None:
        """A project no build ever ran in is answered, not treated as an error."""
        self.assertEqual(self._stop(), stop_build.OUTCOME_NOT_RUNNING)

    def test_record_of_a_dead_process_is_not_a_build_to_stop(self) -> None:
        """A record left running by a build that died is left as it is."""
        stand_in = self._start_stand_in()
        stand_in.kill()
        stand_in.wait(timeout=_REAP_TIMEOUT_SECONDS)
        self._write_record(stand_in.pid)

        self.assertEqual(self._stop(), stop_build.OUTCOME_NOT_RUNNING)
        self.assertEqual(self._read_record()["state"], "running")

    def test_build_of_another_moment_is_left_alone(self) -> None:
        """A stop meant for an earlier build never ends the one running now."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid)

        self.assertEqual(self._stop(started_at="2026-01-01T11:00:00+09:00"), stop_build.OUTCOME_NOT_RUNNING)
        self.assertIsNone(stand_in.poll())

    def test_build_without_a_lease_is_ended_and_recorded_as_cancelled(self) -> None:
        """Nobody waits on such a build, so its process tree is ended and its record says who did it."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid, engine_lease_held=False, coordinated=False)

        self.assertEqual(self._stop(), stop_build.OUTCOME_ENDED)

        stand_in.wait(timeout=_REAP_TIMEOUT_SECONDS)
        record = self._read_record()
        self.assertEqual(record["state"], "completed")
        self.assertTrue(record["cancelled"])
        self.assertFalse(record["succeeded"])
        self.assertIsNone(record["exit_code"])
        self.assertEqual(record["failure_stage"], "cancelled")
        self.assertEqual(record["cancelled_by"], f"{_REQUESTER} (process tree ended)")
        self.assertEqual(record["build_target"], "SampleEditor")
        self.assertGreater(record["duration_seconds"], 0)
        self.assertFalse(self.stop_path.exists())

    def test_cancelled_record_keeps_whether_its_end_is_announced(self) -> None:
        """A build ended from outside keeps its 'notify', so a display still announces its end as asked."""
        for is_notify_requested in (True, False):
            with self.subTest(is_notify_requested=is_notify_requested):
                stand_in = self._start_stand_in()
                self._write_record(stand_in.pid, coordinated=False, notify=is_notify_requested)

                self.assertEqual(self._stop(), stop_build.OUTCOME_ENDED)

                stand_in.wait(timeout=_REAP_TIMEOUT_SECONDS)
                record = self._read_record()
                self.assertTrue(record["cancelled"])
                self.assertIs(record["notify"], is_notify_requested)

    def test_build_holding_a_lease_is_asked_to_stop_itself(self) -> None:
        """A build others may wait on gets a request naming its process, and keeps running until it reads it."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid, coordinated=True)

        self.assertEqual(self._stop(), stop_build.OUTCOME_REQUESTED)

        self.assertIsNone(stand_in.poll())
        self.assertEqual(self._read_record()["state"], "running")
        stop_request = json.loads(self.stop_path.read_text(encoding="utf-8"))
        self.assertEqual(stop_request["pid"], stand_in.pid)
        self.assertEqual(stop_request["requested_by"], _REQUESTER)

    def test_build_waiting_for_the_engine_counts_as_holding_a_lease(self) -> None:
        """A build queued for the engine has others queued behind it."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid, engine_wait={"since": _STARTED_AT})

        self.assertEqual(self._stop(), stop_build.OUTCOME_REQUESTED)

    def test_build_that_reads_no_stop_request_needs_force(self) -> None:
        """A request nobody reads is not written; the caller is told only a forced stop is left."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid, engine_lease_held=True, stop_request_path="")

        self.assertEqual(self._stop(), stop_build.OUTCOME_NEEDS_FORCE)
        self.assertIsNone(stand_in.poll())
        self.assertFalse(self.stop_path.exists())

    def test_forced_stop_ends_a_build_that_holds_a_lease(self) -> None:
        """Forcing ends the process tree whatever the build holds, and the record stops saying it waits."""
        stand_in = self._start_stand_in()
        self._write_record(stand_in.pid, coordinated=True, engine_wait={"since": _STARTED_AT})

        self.assertEqual(self._stop(is_forced=True), stop_build.OUTCOME_ENDED)

        stand_in.wait(timeout=_REAP_TIMEOUT_SECONDS)
        record = self._read_record()
        self.assertTrue(record["cancelled"])
        self.assertNotIn("engine_wait", record)

    def test_command_line_prints_the_outcome_as_one_json_line(self) -> None:
        """Run as a program from the project root, the script answers with one line a caller can parse."""
        completed_process = subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "stop_build.py"), "--started-at", _STARTED_AT],
            cwd=self.project_root,
            capture_output=True,
            text=True,
            check=False,
        )

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        self.assertEqual(json.loads(completed_process.stdout), {"outcome": stop_build.OUTCOME_NOT_RUNNING})


if __name__ == "__main__":
    unittest.main()
