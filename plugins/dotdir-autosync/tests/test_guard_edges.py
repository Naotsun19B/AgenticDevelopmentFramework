"""Tests of the guards where a repository gives them the least to work with.

Two cases, both found by reading what a failing run left behind: a repository
that has no commit yet, in which the usual way of taking a path out of the index
does not exist, and a sync whose inspection failed with everything still staged.
"""

from __future__ import annotations

from typing import Final
from unittest import mock

from autosync_fixtures import (
    BYTES_PER_MEGABYTE,
    IsolatedTestCase,
    fake_github_token,
    initialize_repository,
    make_target,
)

import secret_guard
import sync_procedure
from git_repository import GitCommandError

# Size limit of the targets of these tests, in bytes.
_MAXIMUM_FILE_BYTES: Final = BYTES_PER_MEGABYTE


class RepositoryWithoutCommitTests(IsolatedTestCase):
    """A sync that makes the first commit of a repository."""

    def test_first_commit_leaves_out_what_the_guards_hold_back(self) -> None:
        """Credential material, runtime output and oversized files stay out of a repository's first commit."""
        scratch_repository = initialize_repository(self.scratch_directory / "dotdir")
        scratch_repository.write("settings.json", "{}\n")
        scratch_repository.write(".env", "NAME=value\n")
        scratch_repository.write("notes.json", f'{{"token": "{fake_github_token()}"}}\n')
        scratch_repository.write("run.log", "started\n")
        scratch_repository.write("large.bin", b"0" * (_MAXIMUM_FILE_BYTES + 1))
        target = make_target(scratch_repository.work_tree, is_pushed=False, maximum_file_bytes=_MAXIMUM_FILE_BYTES)

        report = sync_procedure.sync_repository(target)

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_COMMITTED)
        self.assertEqual(scratch_repository.tracked_names(), ["settings.json"])
        self.assertEqual(report.secret_paths, [".env", "notes.json"])
        self.assertEqual(report.runtime_output_paths, ["run.log"])
        self.assertEqual(report.oversized_paths, ["large.bin"])
        self.assertTrue((scratch_repository.work_tree / ".env").is_file())
        self.assertNotIn(fake_github_token(), self.read_log())


class FailedInspectionTests(IsolatedTestCase):
    """What a sync leaves behind when the staged content could not be inspected."""

    def test_nothing_stays_staged_after_a_failed_inspection(self) -> None:
        """A commit made by hand after a failed sync does not pick up what was never inspected."""
        scratch_repository = self.create_repository(has_remote=False)
        scratch_repository.write("notes.md", "changed\n")
        target = make_target(scratch_repository.work_tree, is_pushed=False)
        inspection_failure = GitCommandError(("diff", "--cached"), 128)

        with mock.patch.object(secret_guard, "sensitive_paths", side_effect=inspection_failure):
            report = sync_procedure.sync_repository(target)

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_GUARD_FAILED)
        self.assertEqual(scratch_repository.staged_names(), [])
        self.assertEqual(scratch_repository.commit_count(), 1)
        self.assertTrue((scratch_repository.work_tree / "notes.md").is_file())

    def test_rehearsal_that_cannot_inspect_leaves_the_index_alone(self) -> None:
        """A rehearsal never empties the real index, whatever went wrong in it."""
        scratch_repository = self.create_repository(has_remote=False)
        scratch_repository.write("staged.md", "staged by hand\n")
        scratch_repository.git("add", "staged.md")
        target = make_target(scratch_repository.work_tree, is_pushed=False)
        inspection_failure = GitCommandError(("diff", "--cached"), 128)

        with mock.patch.object(secret_guard, "sensitive_paths", side_effect=inspection_failure):
            report = sync_procedure.rehearse_repository(target)

        self.assertEqual(report.outcome, sync_procedure.OUTCOME_GUARD_FAILED)
        self.assertEqual(scratch_repository.staged_names(), ["staged.md"])
