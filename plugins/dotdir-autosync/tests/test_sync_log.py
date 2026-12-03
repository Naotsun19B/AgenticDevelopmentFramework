"""Tests of the sync's log: the shape of a line, lasting states, and cutting the log back."""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import IsolatedTestCase

import sync_log


class SyncLogTests(IsolatedTestCase):
    """What the log holds after lines are added."""

    def _logged_lines(self) -> list[str]:
        """Return the lines of the log."""
        return sync_log.log_path().read_text(encoding="utf-8").splitlines()

    def test_log_is_kept_in_the_user_data_area(self) -> None:
        """The log lives below the user data area of the environment."""
        self.assertTrue(sync_log.log_path().is_relative_to(self.user_data_directory))

    def test_line_holds_four_fields_separated_by_tabs(self) -> None:
        """A line holds the time, the repository, the event and the detail, with the detail on one line."""
        sync_log.append_line("dotdir", "pushed", "3 paths\nand\tmore")

        logged_lines = self._logged_lines()
        self.assertEqual(len(logged_lines), 1)
        fields = logged_lines[0].split("\t")
        self.assertEqual(fields[1:], ["dotdir", "pushed", "3 paths and more"])
        self.assertIsNotNone(datetime.fromisoformat(fields[0]).tzinfo)

    def test_line_without_a_detail_ends_with_an_empty_field(self) -> None:
        """An event without a detail still has four fields."""
        sync_log.append_line("dotdir", "index-lock-removed")

        self.assertEqual(self._logged_lines()[0].split("\t")[1:], ["dotdir", "index-lock-removed", ""])

    def test_detail_of_paths_counts_them(self) -> None:
        """Paths are written with their number first."""
        self.assertEqual(sync_log.detail_of_paths([".env", "auth.json"]), "2: .env, auth.json")

    def test_same_condition_is_written_once(self) -> None:
        """A lasting state that says the same is not written again; a change of it is."""
        sync_log.append_condition("dotdir", "held-back-secret", "1: .env")
        sync_log.append_condition("dotdir", "held-back-secret", "1: .env")
        self.assertEqual(len(self._logged_lines()), 1)

        sync_log.append_condition("dotdir", "held-back-secret", "2: .env, auth.json")
        sync_log.append_condition("dotdir", "held-back-secret", "2: .env, auth.json")
        self.assertEqual(len(self._logged_lines()), 2)

    def test_condition_is_judged_per_repository_and_event(self) -> None:
        """The same detail under another repository or another event is written."""
        sync_log.append_condition("dotdir", "held-back-secret", "1: .env")
        sync_log.append_condition("other", "held-back-secret", "1: .env")
        sync_log.append_condition("dotdir", "held-back-runtime-output", "1: .env")
        sync_log.append_line("dotdir", "pushed", "1 paths")
        sync_log.append_condition("dotdir", "held-back-secret", "1: .env")

        self.assertEqual(len(self._logged_lines()), 4)

    def test_old_condition_is_written_again(self) -> None:
        """A lasting state last written more than a day ago is written again."""
        old_moment = (datetime.now().astimezone() - timedelta(days=2)).isoformat(timespec="seconds")
        log_file = sync_log.log_path()
        log_file.parent.mkdir(parents=True)
        log_file.write_text(f"{old_moment}\tdotdir\theld-back-secret\t1: .env\n", encoding="utf-8")

        sync_log.append_condition("dotdir", "held-back-secret", "1: .env")

        self.assertEqual(len(self._logged_lines()), 2)

    def test_log_over_the_limit_keeps_its_newer_half(self) -> None:
        """A log larger than the limit is cut to its newer half before the next line is added."""
        log_file = sync_log.log_path()
        log_file.parent.mkdir(parents=True)
        old_lines: list[str] = []
        written_bytes = 0
        while written_bytes <= sync_log.MAXIMUM_LOG_BYTES:
            old_lines.append(f"line-{len(old_lines):06d}\n")
            written_bytes += len(old_lines[-1])

        log_file.write_text("".join(old_lines), encoding="utf-8", newline="\n")

        sync_log.append_line("dotdir", "pushed", "1 paths")

        logged_lines = self._logged_lines()
        self.assertEqual(logged_lines[0], old_lines[len(old_lines) // 2].rstrip("\n"))
        self.assertEqual(logged_lines[-2], old_lines[-1].rstrip("\n"))
        self.assertTrue(logged_lines[-1].endswith("\tdotdir\tpushed\t1 paths"))
        self.assertLess(log_file.stat().st_size, sync_log.MAXIMUM_LOG_BYTES)


if __name__ == "__main__":
    unittest.main()
