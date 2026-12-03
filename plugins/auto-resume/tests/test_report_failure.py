"""Tests of reporting a failed turn to whoever resumes the work."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import report_failure  # noqa: E402

# File of a payload and the report it leads to, which the reader's tests read as well.
_SAMPLE_PATH: Final = Path(__file__).resolve().parent / "failure-report-sample.json"

# The payload and the report of that file.
_SAMPLE: Final = json.loads(_SAMPLE_PATH.read_text(encoding="utf-8"))

# Moment the tests take as now, in seconds since the epoch.
_NOW_SECONDS: Final = 1_800_000_000.0

# Age past which a report is removed in these tests.
_MAXIMUM_AGE_SECONDS: Final = 14 * 24 * 60 * 60


def _payload(**changed_fields: Any) -> dict[str, Any]:
    """Return the sample payload with the given fields replaced."""
    return {**_SAMPLE["payload"], **changed_fields}


class ReportOfTests(unittest.TestCase):
    """What a payload is reported as."""

    def test_sample_payload_gives_the_sample_report(self) -> None:
        """The report the reader's tests parse is the one this script writes."""
        self.assertEqual(report_failure.report_of(_SAMPLE["payload"], _SAMPLE["now_seconds"]), _SAMPLE["report"])

    def test_details_are_kept_and_cut(self) -> None:
        """The harness's details are kept, up to the limit."""
        report = report_failure.report_of(_payload(error_details="x" * 1000), _NOW_SECONDS)
        assert report is not None
        self.assertEqual(report["details"], "x" * 300)

    def test_final_message_that_is_not_an_error_line_is_left_out(self) -> None:
        """The agent's own words never reach the report."""
        report = report_failure.report_of(_payload(last_assistant_message="I changed the file."), _NOW_SECONDS)
        assert report is not None
        self.assertIsNone(report["message"])

    def test_payload_without_a_usable_session_or_word_gives_no_report(self) -> None:
        """A session that cannot name a file, or a failure without its word, is not reported."""
        for changed_fields in (
            {"session_id": None},
            {"session_id": ""},
            {"session_id": "../outside"},
            {"session_id": "a/b"},
            {"error": None},
            {"error": "  "},
        ):
            with self.subTest(changed_fields=changed_fields):
                self.assertIsNone(report_failure.report_of(_payload(**changed_fields), _NOW_SECONDS))


class ReportFileTests(unittest.TestCase):
    """Where a report is written and which reports are removed."""

    def setUp(self) -> None:
        """Create an empty user data area."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # User data area the reports are kept in.
        self.user_data_directory = Path(temporary_directory.name)

        # Folder the reports are written to.
        self.report_directory = self.user_data_directory / "state" / "auto-resume" / "failures"

    def _run_hook(self, payload_text: str) -> subprocess.CompletedProcess[bytes]:
        """Run the script as a hook would, with the given text on standard input."""
        environment = {**os.environ, "ADF_HOME": str(self.user_data_directory)}
        return subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "report_failure.py")],
            input=payload_text.encode("utf-8"),
            capture_output=True,
            env=environment,
            check=False,
        )

    def test_hook_writes_one_report_per_session(self) -> None:
        """A second failure of a session replaces its first report."""
        first_run = self._run_hook(json.dumps(_payload(error="overloaded")))
        second_run = self._run_hook(json.dumps(_payload(error="server_error")))

        self.assertEqual((first_run.returncode, first_run.stdout), (0, b""))
        self.assertEqual((second_run.returncode, second_run.stdout), (0, b""))
        report_files = sorted(self.report_directory.iterdir())
        self.assertEqual([report_file.name for report_file in report_files], [f"{_payload()['session_id']}.json"])
        report = json.loads(report_files[0].read_text(encoding="utf-8"))
        self.assertEqual(report["error"], "server_error")
        self.assertEqual(sorted(report), ["details", "error", "message", "reported_at", "session_id"])

    def test_hook_ignores_what_it_cannot_read(self) -> None:
        """An unreadable payload writes nothing and still exits with 0."""
        for payload_text in ("", "not json", "[]", json.dumps(_payload(session_id="../outside"))):
            with self.subTest(payload_text=payload_text):
                completed_run = self._run_hook(payload_text)
                self.assertEqual((completed_run.returncode, completed_run.stdout), (0, b""))

        self.assertFalse(self.report_directory.exists())

    def test_prune_removes_only_old_reports(self) -> None:
        """A report nobody wrote for two weeks is removed; a newer one and other files stay."""
        self.report_directory.mkdir(parents=True)
        old_report = self.report_directory / "old.json"
        new_report = self.report_directory / "new.json"
        other_file = self.report_directory / "notes.txt"
        for file_path in (old_report, new_report, other_file):
            file_path.write_text("{}", encoding="utf-8")

        os.utime(old_report, (_NOW_SECONDS - _MAXIMUM_AGE_SECONDS - 60, _NOW_SECONDS - _MAXIMUM_AGE_SECONDS - 60))
        os.utime(new_report, (_NOW_SECONDS - 60, _NOW_SECONDS - 60))
        os.utime(other_file, (_NOW_SECONDS - _MAXIMUM_AGE_SECONDS - 60, _NOW_SECONDS - _MAXIMUM_AGE_SECONDS - 60))

        removed_count = report_failure.prune_reports(self.report_directory, _MAXIMUM_AGE_SECONDS, _NOW_SECONDS)

        self.assertEqual(removed_count, 1)
        remaining_names = sorted(file_path.name for file_path in self.report_directory.iterdir())
        self.assertEqual(remaining_names, ["new.json", "notes.txt"])

    def test_prune_of_a_missing_folder_removes_nothing(self) -> None:
        """A user data area without reports is left as it is."""
        self.assertEqual(report_failure.prune_reports(self.report_directory, _MAXIMUM_AGE_SECONDS, _NOW_SECONDS), 0)


if __name__ == "__main__":
    unittest.main()
