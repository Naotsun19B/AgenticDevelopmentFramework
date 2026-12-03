"""Tests of a sync in a repository that holds files git cannot read.

The case this exists for: a socket file in a tracked folder made staging fail as
a whole, and from then on nothing in that repository was ever committed again,
in silence.
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import sync_procedure  # noqa: E402
from git_repository import GitRepository  # noqa: E402
from sync_settings import default_target  # noqa: E402

# Variable in which the launcher tells a script where the launcher is.
_LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Variable that moves the user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# The staging command of the sync, as it reaches git.
_STAGING_ARGUMENTS: Final = ("add", "-A", "--ignore-errors")

# The run method of a repository, before any test replaces it.
_REAL_RUN: Final = GitRepository.run


def _git(repository_path: Path, *git_arguments: str) -> str:
    """Run a git command that must succeed in a test repository, and return what it printed."""
    completed_process = subprocess.run(
        ["git", "-C", str(repository_path), *git_arguments],
        capture_output=True,
        check=True,
        text=True,
    )
    return completed_process.stdout


class UnreadablePathsOfTests(unittest.TestCase):
    """Which paths are taken from what git printed while staging."""

    def test_every_file_git_could_not_index_is_named(self) -> None:
        """Each line about a file that could not be indexed gives its path, and nothing else does."""
        error_output = (
            b'error: open("run/control.sock"): Function not implemented\n'
            b"error: unable to index file 'run/control.sock'\n"
            b"warning: in the working copy of 'notes.md', LF will be replaced by CRLF\n"
            b"error: unable to index file 'daemon/updater.sock'\n"
        )
        self.assertEqual(
            sync_procedure.unreadable_paths_of(error_output),
            ["daemon/updater.sock", "run/control.sock"],
        )

    def test_output_without_such_a_file_names_nothing(self) -> None:
        """A staging that printed nothing, or only warnings, left nothing out."""
        self.assertEqual(sync_procedure.unreadable_paths_of(b""), [])
        self.assertEqual(sync_procedure.unreadable_paths_of(b"warning: something else\n"), [])


class UnreadableFileSyncTests(unittest.TestCase):
    """What a sync does when staging ends with a failing exit code."""

    def setUp(self) -> None:
        """Make a repository with one commit, and a user data area, in a scratch folder."""
        scratch = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(scratch.cleanup)
        scratch_path = Path(scratch.name)
        self.repository_path = scratch_path / "dotdir"
        self.repository_path.mkdir()
        self.user_data_path = scratch_path / "user-data"

        _git(self.repository_path, "init", "--quiet", "--initial-branch", "main")
        _git(self.repository_path, "config", "user.name", "Tester")
        _git(self.repository_path, "config", "user.email", "tester@example.com")
        _git(self.repository_path, "config", "commit.gpgsign", "false")
        (self.repository_path / "kept.md").write_text("first\n", encoding="utf-8")
        _git(self.repository_path, "add", "kept.md")
        _git(self.repository_path, "commit", "--quiet", "--message", "first")

        environment_patch = mock.patch.dict(os.environ, {_USER_DATA_VARIABLE: str(self.user_data_path)})
        environment_patch.start()
        self.addCleanup(environment_patch.stop)
        os.environ.pop(_LAUNCHER_VARIABLE, None)

    def _commit_count(self) -> int:
        """Return how many commits the repository has."""
        return int(_git(self.repository_path, "rev-list", "--count", "HEAD").strip())

    def _log_text(self) -> str:
        """Return the sync's log, or nothing when it was never written."""
        log_file = self.user_data_path / "state" / "dotdir-autosync" / "autosync.log"
        return (log_file.read_text(encoding="utf-8") if log_file.is_file() else "")

    def test_readable_files_are_committed_and_the_unreadable_one_is_reported(self) -> None:
        """A file git cannot read is left out, named in the report and the log, and the rest is committed."""

        def run_with_unreadable_file(
            repository: GitRepository,
            *git_arguments: str,
            input_bytes: bytes | None = None,
        ) -> subprocess.CompletedProcess[bytes]:
            """Run git for real, and end the staging the way git does when one file could not be read."""
            completed_process = _REAL_RUN(repository, *git_arguments, input_bytes=input_bytes)
            if git_arguments != _STAGING_ARGUMENTS:
                return completed_process

            return subprocess.CompletedProcess(
                completed_process.args,
                1,
                completed_process.stdout,
                b"error: unable to index file 'run/control.sock'\n",
            )

        (self.repository_path / "added.md").write_text("new\n", encoding="utf-8")
        with mock.patch.object(GitRepository, "run", run_with_unreadable_file):
            report = sync_procedure.sync_repository(default_target(self.repository_path))

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_COMMITTED)
        self.assertEqual(report.committed_paths, ["added.md"])
        self.assertEqual(report.unreadable_paths, ["run/control.sock"])
        self.assertEqual(self._commit_count(), 2)
        self.assertIn("\tadd-incomplete\texit 1, 1: run/control.sock", self._log_text())

    def test_staging_that_stages_nothing_and_names_no_file_is_a_failure(self) -> None:
        """A staging that failed as a whole commits nothing and is reported as failed, not as nothing to commit."""

        def run_with_failed_staging(
            repository: GitRepository,
            *git_arguments: str,
            input_bytes: bytes | None = None,
        ) -> subprocess.CompletedProcess[bytes]:
            """Run git for real, except the staging, which fails without staging anything."""
            if git_arguments != _STAGING_ARGUMENTS:
                return _REAL_RUN(repository, *git_arguments, input_bytes=input_bytes)

            return subprocess.CompletedProcess(["git", *git_arguments], 128, b"", b"fatal: something broke\n")

        (self.repository_path / "added.md").write_text("new\n", encoding="utf-8")
        with mock.patch.object(GitRepository, "run", run_with_failed_staging):
            report = sync_procedure.sync_repository(default_target(self.repository_path))

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_ADD_FAILED)
        self.assertEqual(self._commit_count(), 1)
        self.assertIn("\tadd-failed\tgit add exit 128", self._log_text())
        self.assertNotIn("something broke", self._log_text())

    def test_rehearsal_names_the_unreadable_file(self) -> None:
        """A rehearsal reports the file a sync would leave out."""

        def run_with_unreadable_file(
            repository: GitRepository,
            *git_arguments: str,
            input_bytes: bytes | None = None,
        ) -> subprocess.CompletedProcess[bytes]:
            """Run git for real, and end the staging the way git does when one file could not be read."""
            completed_process = _REAL_RUN(repository, *git_arguments, input_bytes=input_bytes)
            if git_arguments != _STAGING_ARGUMENTS:
                return completed_process

            return subprocess.CompletedProcess(
                completed_process.args,
                1,
                completed_process.stdout,
                b"error: unable to index file 'run/control.sock'\n",
            )

        (self.repository_path / "added.md").write_text("new\n", encoding="utf-8")
        with mock.patch.object(GitRepository, "run", run_with_unreadable_file):
            report = sync_procedure.rehearse_repository(default_target(self.repository_path))

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_REHEARSED)
        self.assertEqual(report.committed_paths, ["added.md"])
        self.assertEqual(report.unreadable_paths, ["run/control.sock"])
        self.assertEqual(self._commit_count(), 1)


if __name__ == "__main__":
    unittest.main()
