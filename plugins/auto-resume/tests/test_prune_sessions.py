"""Tests of removing the resume status files of sessions that are long gone."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import prune_sessions  # noqa: E402

# Moment the tests take as now, in seconds since the epoch.
_NOW_SECONDS: Final = 1_800_000_000.0

# Seconds in one day.
_SECONDS_PER_DAY: Final = 24 * 60 * 60

# Age past which a file is removed in these tests.
_MAXIMUM_AGE_SECONDS: Final = 14 * _SECONDS_PER_DAY


class PruneSessionsTests(unittest.TestCase):
    """Which files a prune removes and which it leaves."""

    def setUp(self) -> None:
        """Create an empty user data area."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # User data area the status files are kept in.
        self.user_data_directory = Path(temporary_directory.name)

        # Folder of the status files.
        self.status_directory = self.user_data_directory / prune_sessions.SESSION_STATUS_DIRECTORY

    def _write_file(self, name: str, age_days: float) -> Path:
        """Create a file in the status folder that was last written the given number of days ago."""
        self.status_directory.mkdir(parents=True, exist_ok=True)
        file_path = self.status_directory / name
        file_path.write_text("{}\n", encoding="utf-8")
        written_at = _NOW_SECONDS - age_days * _SECONDS_PER_DAY
        os.utime(file_path, (written_at, written_at))
        return file_path

    def test_only_files_older_than_the_age_are_removed(self) -> None:
        """A file nobody wrote for longer than the age goes, and a newer one stays."""
        stale_file = self._write_file("old-session.json", 15)
        fresh_file = self._write_file("new-session.json", 13)

        removed_count = prune_sessions.prune_sessions(self.status_directory, _MAXIMUM_AGE_SECONDS, _NOW_SECONDS)

        self.assertEqual(removed_count, 1)
        self.assertFalse(stale_file.exists())
        self.assertTrue(fresh_file.exists())

    def test_files_of_another_kind_are_left_alone(self) -> None:
        """Only status files are removed, however old anything else in the folder is."""
        other_file = self._write_file("notes.txt", 400)

        removed_count = prune_sessions.prune_sessions(self.status_directory, _MAXIMUM_AGE_SECONDS, _NOW_SECONDS)

        self.assertEqual(removed_count, 0)
        self.assertTrue(other_file.exists())

    def test_missing_folder_is_not_an_error(self) -> None:
        """Before any session has failed there is no folder, and nothing to remove."""
        removed_count = prune_sessions.prune_sessions(self.status_directory, _MAXIMUM_AGE_SECONDS, _NOW_SECONDS)

        self.assertEqual(removed_count, 0)

    def test_command_reports_what_it_removed_from_the_user_data_area(self) -> None:
        """Run as a command, the script works on the user data area the environment names."""
        self._write_file("old-session.json", 400)
        environment = {**os.environ, prune_sessions.USER_DATA_VARIABLE: str(self.user_data_directory)}

        completed_process = subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "prune_sessions.py")],
            capture_output=True,
            text=True,
            env=environment,
            check=True,
        )

        self.assertEqual(json.loads(completed_process.stdout), {"removed": 1})
        self.assertEqual(list(self.status_directory.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
