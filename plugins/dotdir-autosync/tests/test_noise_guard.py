"""Tests of finding newly staged runtime output and files too large to push."""

from __future__ import annotations

import unittest
from typing import Final

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import IsolatedTestCase, create_nested_repository

import noise_guard
from git_repository import GitRepository

# Largest newly added file the guard lets through in these tests, in bytes.
_MAXIMUM_FILE_BYTES: Final = 100


class RuntimeOutputNameTests(unittest.TestCase):
    """Which paths look like runtime output."""

    def test_runtime_output_names_are_flagged(self) -> None:
        """Log, temporary and cache file names are flagged, in any letter case."""
        for path in (
            "run.log",
            "events.jsonl",
            "draft.tmp",
            "settings.bak",
            "settings.old",
            ".notes.swp",
            "plugin-cache.json",
            "cache.json",
            "Model.Cache.Index.JSON",
            "nested/RUN.LOG",
        ):
            with self.subTest(path=path):
                self.assertTrue(noise_guard.is_runtime_output(path))

    def test_runtime_output_folders_are_flagged(self) -> None:
        """Anything below a log, temporary or cache folder is flagged, at any depth."""
        for path in (
            "log/notes.txt",
            "logs/notes.txt",
            "tmp/notes.txt",
            "temp/notes.txt",
            "cache/notes.txt",
            "caches/notes.txt",
            "agent/Logs/today.txt",
            "agent/sessions/cache/deep/notes.txt",
        ):
            with self.subTest(path=path):
                self.assertTrue(noise_guard.is_runtime_output(path))

    def test_ordinary_paths_pass(self) -> None:
        """Names and folders that only look alike are not flagged."""
        for path in (
            "settings.json",
            "catalog.json",
            "logbook.md",
            "templates/notes.md",
            "cached/notes.txt",
            "log",
            "notes/cache",
            "changelog.md",
        ):
            with self.subTest(path=path):
                self.assertFalse(noise_guard.is_runtime_output(path))


class NoiseFindingsTests(IsolatedTestCase):
    """Which staged paths of a real repository the guard returns."""

    def setUp(self) -> None:
        """Create a repository without a remote."""
        super().setUp()

        # Repository the files are staged in.
        self.repository = self.create_repository(has_remote=False)

    def _stage_and_inspect(self) -> noise_guard.NoiseFindings:
        """Stage everything and return what the guard holds back."""
        self.repository.git("add", "-A")
        return noise_guard.noise_findings(GitRepository(self.repository.work_tree), _MAXIMUM_FILE_BYTES)

    def test_new_runtime_output_is_held_back(self) -> None:
        """New files with runtime output names, or in runtime output folders, are returned; others are not."""
        self.repository.write("run.log", "line\n")
        self.repository.write("logs/today.txt", "line\n")
        self.repository.write("plugin-cache.json", "{}\n")
        self.repository.write("settings.json", "{}\n")

        noise_findings = self._stage_and_inspect()

        self.assertEqual(noise_findings.runtime_output_paths, ["logs/today.txt", "plugin-cache.json", "run.log"])
        self.assertEqual(noise_findings.oversized_paths, [])

    def test_change_of_a_tracked_runtime_output_file_passes(self) -> None:
        """A log that was committed on purpose keeps being committed."""
        self.repository.write("history.log", "first\n")
        self.repository.commit_all("Track the history by hand")
        self.repository.write("history.log", "first\nsecond\n")

        noise_findings = self._stage_and_inspect()

        self.assertEqual(noise_findings.runtime_output_paths, [])
        self.assertEqual(noise_findings.oversized_paths, [])

    def test_new_file_over_the_limit_is_held_back(self) -> None:
        """A new file larger than the limit is returned; one at the limit is not."""
        self.repository.write("at-limit.bin", b"x" * _MAXIMUM_FILE_BYTES)
        self.repository.write("over-limit.bin", b"x" * (_MAXIMUM_FILE_BYTES + 1))

        noise_findings = self._stage_and_inspect()

        self.assertEqual(noise_findings.oversized_paths, ["over-limit.bin"])
        self.assertEqual(noise_findings.runtime_output_paths, [])

    def test_growth_of_a_tracked_file_over_the_limit_passes(self) -> None:
        """Only new files are measured: a tracked file that grows is committed."""
        self.repository.write("data.bin", b"x")
        self.repository.commit_all("Track the data by hand")
        self.repository.write("data.bin", b"x" * (_MAXIMUM_FILE_BYTES * 2))

        self.assertEqual(self._stage_and_inspect().oversized_paths, [])

    def test_large_runtime_output_is_reported_once(self) -> None:
        """A new file that is both runtime output and too large is reported as runtime output only."""
        self.repository.write("big.log", b"x" * (_MAXIMUM_FILE_BYTES * 2))

        noise_findings = self._stage_and_inspect()

        self.assertEqual(noise_findings.runtime_output_paths, ["big.log"])
        self.assertEqual(noise_findings.oversized_paths, [])

    def test_nested_repository_is_not_measured(self) -> None:
        """A nested repository is staged as a commit of its own and has no size to measure."""
        create_nested_repository(self.repository, "nested-repository", "x" * (_MAXIMUM_FILE_BYTES * 2))

        noise_findings = self._stage_and_inspect()

        self.assertEqual(noise_findings.runtime_output_paths, [])
        self.assertEqual(noise_findings.oversized_paths, [])


if __name__ == "__main__":
    unittest.main()
