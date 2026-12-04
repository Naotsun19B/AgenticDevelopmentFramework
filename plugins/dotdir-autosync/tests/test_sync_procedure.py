"""Tests of committing and pushing one repository, of the lease and the lock on its index, and of the rehearsal."""

from __future__ import annotations

import json
import os
import re
import time
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import (
    BYTES_PER_MEGABYTE,
    DEFAULT_MAXIMUM_FILE_BYTES,
    IsolatedTestCase,
    fake_github_token,
    make_target,
)

import index_lease
import index_lock
import noise_guard
import secret_guard
import sync_procedure
from git_repository import GitCommandError, GitRepository

# Shape of a sync's commit message: the target's text, then the local time with its offset.
_COMMIT_MESSAGE_PATTERN: Final = re.compile(
    r"^Auto-sync dotdir \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}\)$",
)

# Seconds by which a lock is made older than the sync's limit for a stale one.
_STALE_LOCK_AGE_SECONDS: Final = 10 * 60

# Exit codes the fake coordinator gives for "acquire": held, held by another session, failed.
_LEASE_GRANTED_EXIT_CODE: Final = 0
_LEASE_BUSY_EXIT_CODE: Final = 3
_LEASE_FAILED_EXIT_CODE: Final = 1

# Exit codes the fake launcher gives when asked where the coordinator is: installed, not installed,
# and an ending the real launcher never gives to that question.
_COORDINATOR_INSTALLED_EXIT_CODE: Final = 0
_COORDINATOR_ABSENT_EXIT_CODE: Final = 1
_LOCATE_BROKEN_EXIT_CODE: Final = 2

# Arguments with which the sync asks the launcher whether the coordinator is installed.
_LOCATE_ARGUMENTS: Final = ["--locate", "session-coordination", "scripts/coord.py"]


class SyncTestCase(IsolatedTestCase):
    """A test with a repository that tracks a bare remote."""

    def setUp(self) -> None:
        """Create the repository and its remote."""
        super().setUp()

        # Repository the sync keeps.
        self.repository = self.create_repository()

        # Commit the remote's branch was at before the test.
        self.initial_head = self.repository.head()

    def sync(
        self,
        is_pushed: bool = True,
        maximum_file_bytes: int = DEFAULT_MAXIMUM_FILE_BYTES,
    ) -> sync_procedure.SyncReport:
        """Sync the repository with the given handling."""
        target = make_target(self.repository.work_tree, is_pushed=is_pushed, maximum_file_bytes=maximum_file_bytes)
        return sync_procedure.sync_repository(target)


class SyncRepositoryTests(SyncTestCase):
    """What a sync commits, pushes and holds back."""

    def test_clean_repository_is_left_alone(self) -> None:
        """Without changes nothing is committed, pushed or logged."""
        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_CLEAN)
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.remote_head(), self.initial_head)
        self.assertEqual(self.read_log(), "")

    def test_changes_are_committed_and_pushed(self) -> None:
        """New and changed files reach the remote in one commit with the time in its message."""
        self.repository.write("settings.json", "{}\n")
        self.repository.write("README.md", "Changed.\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.committed_paths, ["README.md", "settings.json"])
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertEqual(self.repository.remote_head(), self.repository.head())
        self.assertRegex(self.repository.remote_subject(), _COMMIT_MESSAGE_PATTERN)
        self.assertEqual(self.repository.git("status", "--porcelain"), "")

    def test_repository_not_set_to_push_keeps_its_commit(self) -> None:
        """Without pushing the commit is made and the remote stays where it was."""
        self.repository.write("settings.json", "{}\n")

        sync_report = self.sync(is_pushed=False)

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_COMMITTED)
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertEqual(self.repository.remote_head(), self.initial_head)

    def test_credential_file_is_held_back_and_the_rest_committed(self) -> None:
        """A credential file stays in the working tree, untracked, while the other changes are pushed."""
        self.repository.write(".env", "VALUE=1\n")
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.committed_paths, ["notes.txt"])
        self.assertEqual(sync_report.secret_paths, [".env"])
        self.assertEqual(self.repository.tracked_names(), ["README.md", "notes.txt"])
        self.assertTrue((self.repository.work_tree / ".env").is_file())
        self.assertEqual(self.repository.git("status", "--porcelain"), "?? .env\n")

    def test_everything_held_back_commits_nothing(self) -> None:
        """When every change is held back no commit is made."""
        self.repository.write(".env", "VALUE=1\n")
        self.repository.write("run.log", "line\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_NOTHING_STAGED)
        self.assertEqual(sync_report.secret_paths, [".env"])
        self.assertEqual(sync_report.runtime_output_paths, ["run.log"])
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.staged_names(), [])

    def test_runtime_output_and_oversized_files_are_held_back(self) -> None:
        """New runtime output and new files over the limit stay out of the commit."""
        self.repository.write("logs/today.txt", "line\n")
        self.repository.write("large.bin", b"x" * 200)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync(maximum_file_bytes=100)

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.runtime_output_paths, ["logs/today.txt"])
        self.assertEqual(sync_report.oversized_paths, ["large.bin"])
        self.assertEqual(self.repository.tracked_names(), ["README.md", "notes.txt"])

    def test_credential_in_a_file_over_one_megabyte_is_held_back(self) -> None:
        """Content is read to its end at every size up to the limit, not only in small files."""
        token = fake_github_token().encode("ascii")
        self.repository.write("history.dat", b"x" * (2 * BYTES_PER_MEGABYTE) + token)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.secret_paths, ["history.dat"])
        self.assertEqual(self.repository.tracked_names(), ["README.md", "notes.txt"])

    def test_tracked_file_over_the_limit_is_held_back_uninspected(self) -> None:
        """A change of a tracked file over the limit stays out of the commit and is logged with the oversized."""
        self.repository.write("data.bin", b"x" * 10)
        self.repository.commit_all("Track a small file")
        self.repository.write("data.bin", b"x" * 200)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync(maximum_file_bytes=100)

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.committed_paths, ["notes.txt"])
        self.assertEqual(sync_report.oversized_paths, ["data.bin"])
        self.assertEqual(self.repository.git("show", "HEAD:data.bin"), "x" * 10)
        self.assertRegex(self.read_log(), r"\tdotdir\theld-back-oversized\tover \d+ MB, 1: data\.bin\n")

    def test_failed_credential_inspection_commits_nothing(self) -> None:
        """When the staged content cannot be inspected nothing is committed."""
        self.repository.write("notes.txt", "notes\n")

        with mock.patch.object(secret_guard, "secret_findings", side_effect=GitCommandError(("diff",), 128)):
            sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_GUARD_FAILED)
        self.assertEqual(sync_report.detail, "git diff exit 128")
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.remote_head(), self.initial_head)

    def test_credential_that_stays_staged_commits_nothing(self) -> None:
        """When a flagged path is still staged after it was taken out, nothing is committed."""
        self.repository.write(".env", "VALUE=1\n")
        self.repository.write("notes.txt", "notes\n")

        with mock.patch.object(GitRepository, "unstage", autospec=True, return_value=None):
            sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_GUARD_FAILED)
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.remote_head(), self.initial_head)

    def test_failed_noise_inspection_still_commits(self) -> None:
        """When runtime output cannot be inspected the sync goes on, and the log says so."""
        self.repository.write("run.log", "line\n")
        self.repository.write("notes.txt", "notes\n")

        with mock.patch.object(noise_guard, "noise_findings", side_effect=GitCommandError(("diff",), 128)):
            sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(sync_report.committed_paths, ["notes.txt", "run.log"])
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertIn("\tnoise-guard-failed\tgit diff exit 128\n", self.read_log())

    def test_failed_push_keeps_the_commit(self) -> None:
        """A branch without an upstream cannot be pushed; the commit stays for a later push."""
        unpushed_repository = self.create_repository(name="unpushed", has_remote=False)
        unpushed_repository.write("notes.txt", "notes\n")

        sync_report = sync_procedure.sync_repository(make_target(unpushed_repository.work_tree, is_pushed=True))

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSH_FAILED)
        self.assertTrue(sync_report.detail.startswith("git push exit "))
        self.assertEqual(unpushed_repository.commit_count(), 2)
        self.assertEqual(unpushed_repository.tracked_names(), ["README.md", "notes.txt"])

    def test_folder_that_is_not_the_top_of_a_repository_is_refused(self) -> None:
        """A plain folder, a missing folder, and a folder inside a repository are not synced."""
        plain_folder = self.scratch_directory / "plain"
        plain_folder.mkdir()
        (plain_folder / "notes.txt").write_text("notes\n", encoding="utf-8")
        sub_folder = self.repository.write("sub/notes.txt", "notes\n").parent
        for folder_path in (plain_folder, self.scratch_directory / "missing", sub_folder):
            with self.subTest(folder_path=folder_path):
                sync_report = sync_procedure.sync_repository(make_target(folder_path))
                self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_NOT_A_REPOSITORY)

        self.assertEqual(self.repository.commit_count(), 1)
        self.assertFalse((plain_folder / ".git").exists())

    def test_log_names_held_back_paths_and_never_their_content(self) -> None:
        """The log names the paths held back, and the value that got them held back appears nowhere in it."""
        token = fake_github_token()
        self.repository.write("settings.json", json.dumps({"token": token}))
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        log_text = self.read_log()
        self.assertEqual(sync_report.secret_paths, ["settings.json"])
        self.assertIn("\tdotdir\theld-back-secret\t1: settings.json\n", log_text)
        self.assertIn("\tdotdir\tpushed\t1 paths\n", log_text)
        self.assertNotIn(token, log_text)
        self.assertNotIn(token[:12], log_text)


class LeaseTests(SyncTestCase):
    """How the sync takes turns on the index with a session coordinator."""

    def setUp(self) -> None:
        """Pick where the fake coordinator records its calls."""
        super().setUp()

        # File the fake coordinator appends each call's arguments to, one call per line.
        self.call_record = self.scratch_directory / "coordinator-calls.jsonl"

    def _install_launcher(
        self,
        acquire_exit_code: int = _LEASE_GRANTED_EXIT_CODE,
        locate_exit_code: int = _COORDINATOR_INSTALLED_EXIT_CODE,
    ) -> None:
        """Write a fake launcher that records its arguments, and point the sync at it.

        Asked where the coordinator is, it answers with the given locate exit code; the coordinator's
        "acquire" ends with the given acquire exit code, and every other command with 0.
        """
        launcher = self.scratch_directory / "fake_launcher.py"
        launcher_lines = (
            "import json",
            "import sys",
            f"with open({json.dumps(str(self.call_record))}, \"a\", encoding=\"utf-8\") as record_stream:",
            "    record_stream.write(json.dumps(sys.argv[1:]) + \"\\n\")",
            "if sys.argv[1:2] == [\"--locate\"]:",
            f"    sys.exit({locate_exit_code})",
            f"sys.exit({acquire_exit_code} if \"acquire\" in sys.argv[1:] else 0)",
        )
        launcher.write_text("\n".join(launcher_lines) + "\n", encoding="utf-8")
        os.environ[index_lease.LAUNCHER_VARIABLE] = str(launcher)

    def _recorded_calls(self) -> list[list[str]]:
        """Return the arguments of every call the fake launcher received, in order."""
        if not self.call_record.is_file():
            return []

        return [json.loads(record_line) for record_line in self.call_record.read_text(encoding="utf-8").splitlines()]

    def _commands_of(self, recorded_calls: list[list[str]]) -> list[str]:
        """Return what each recorded call asked for: "locate", or the coordinator's command."""
        commands: list[str] = []
        for call_arguments in recorded_calls:
            if call_arguments == _LOCATE_ARGUMENTS:
                commands.append("locate")
                continue

            commands.extend(command for command in ("acquire", "release") if command in call_arguments)

        return commands

    def _log_lines_of(self, event: str) -> list[str]:
        """Return the lines of the log with the given event."""
        return [log_line for log_line in self.read_log().splitlines() if f"\t{event}\t" in log_line]

    def _assert_stood_down(self, sync_report: sync_procedure.SyncReport) -> None:
        """Assert that the sync did nothing to the repository: no commit, nothing staged, the change kept."""
        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_LEASE_FAILED)
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.remote_head(), self.initial_head)
        self.assertEqual(self.repository.staged_names(), [])
        self.assertEqual(self.repository.git("status", "--porcelain"), "?? notes.txt\n")

    def test_lease_held_by_another_session_stands_down(self) -> None:
        """When another session holds the index nothing is committed and nothing is released."""
        self._install_launcher(acquire_exit_code=_LEASE_BUSY_EXIT_CODE)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_BUSY)
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.staged_names(), [])
        self.assertEqual(self._commands_of(self._recorded_calls()), ["locate", "acquire"])

    def test_granted_lease_is_released_under_the_same_identity(self) -> None:
        """A granted lease is given back after the commit, by the identity that took it."""
        self._install_launcher(acquire_exit_code=_LEASE_GRANTED_EXIT_CODE)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(self.repository.commit_count(), 2)
        recorded_calls = self._recorded_calls()
        self.assertEqual(self._commands_of(recorded_calls), ["locate", "acquire", "release"])
        coordinator_calls = [
            call_arguments for call_arguments in recorded_calls if call_arguments != _LOCATE_ARGUMENTS
        ]
        session_identities = [
            call_arguments[call_arguments.index("--session-id") + 1] for call_arguments in coordinator_calls
        ]
        self.assertEqual(session_identities[0], session_identities[1])
        self.assertEqual(session_identities[0], f"autosync-{os.getpid()}")
        for call_arguments in coordinator_calls:
            self.assertEqual(Path(call_arguments[call_arguments.index("--repo") + 1]), self.repository.work_tree)

    def test_failed_coordinator_stands_down_and_logs_once_a_day(self) -> None:
        """An installed coordinator that fails stops the sync before staging; the same failure is logged once."""
        self._install_launcher(acquire_exit_code=_LEASE_FAILED_EXIT_CODE)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()
        repeated_report = self.sync()

        self._assert_stood_down(sync_report)
        self.assertEqual(sync_report.detail, "coordinator acquire exit 1")
        self.assertEqual(repeated_report.outcome, sync_procedure.OUTCOME_LEASE_FAILED)
        lease_failure_lines = self._log_lines_of(sync_procedure.OUTCOME_LEASE_FAILED)
        self.assertEqual(len(lease_failure_lines), 1)
        self.assertTrue(lease_failure_lines[0].endswith("\tdotdir\tlease-failed\tcoordinator acquire exit 1"))
        self.assertEqual(self._commands_of(self._recorded_calls()), ["locate", "acquire", "locate", "acquire"])

    def test_coordinator_that_does_not_answer_stands_down(self) -> None:
        """An installed coordinator that runs out of time is a failure too, and nothing is released."""
        self._install_launcher()
        self.repository.write("notes.txt", "notes\n")
        original_run = index_lease.subprocess.run

        def timing_out_run(command: list[str], **keyword_arguments: object) -> object:
            """Let every call through except the coordinator's "acquire", which runs out of time."""
            if "acquire" in command:
                raise index_lease.subprocess.TimeoutExpired(command, 20)

            return original_run(command, **keyword_arguments)

        with mock.patch.object(index_lease.subprocess, "run", side_effect=timing_out_run):
            sync_report = self.sync()

        self._assert_stood_down(sync_report)
        self.assertEqual(sync_report.detail, "coordinator acquire no answer in 20 s")
        self.assertEqual(len(self._log_lines_of(sync_procedure.OUTCOME_LEASE_FAILED)), 1)
        self.assertEqual(self._commands_of(self._recorded_calls()), ["locate"])

    def test_launcher_that_cannot_say_where_the_coordinator_is_stands_down(self) -> None:
        """When the launcher gives neither answer, whether sessions are coordinated is unknown: no sync."""
        self._install_launcher(locate_exit_code=_LOCATE_BROKEN_EXIT_CODE)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self._assert_stood_down(sync_report)
        self.assertEqual(sync_report.detail, "launcher --locate exit 2")
        self.assertEqual(self._commands_of(self._recorded_calls()), ["locate"])

    def test_coordinator_that_is_not_installed_goes_on_without_a_lease(self) -> None:
        """A launcher that says the coordinator is not installed lets the sync commit without asking for a lease."""
        self._install_launcher(locate_exit_code=_COORDINATOR_ABSENT_EXIT_CODE)
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertEqual(self._commands_of(self._recorded_calls()), ["locate"])
        self.assertEqual(self._log_lines_of(sync_procedure.OUTCOME_LEASE_FAILED), [])

    def test_missing_launcher_goes_on_without_a_lease(self) -> None:
        """Without a launcher the sync commits without asking anybody."""
        self.repository.write("notes.txt", "notes\n")

        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertEqual(self._recorded_calls(), [])

    def test_launcher_that_is_not_a_file_goes_on_without_a_lease(self) -> None:
        """A launcher variable that names nothing is treated as no launcher."""
        os.environ[index_lease.LAUNCHER_VARIABLE] = str(self.scratch_directory / "missing_launcher.py")
        self.repository.write("notes.txt", "notes\n")

        self.assertEqual(self.sync().outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertEqual(self.repository.commit_count(), 2)


class IndexLockTests(SyncTestCase):
    """What the sync does with a lock left on the index."""

    def setUp(self) -> None:
        """Change a file and put a lock on the index."""
        super().setUp()

        # The lock git keeps on the repository's index.
        self.lock_path = self.repository.work_tree / ".git" / "index.lock"
        self.repository.write("notes.txt", "notes\n")
        self.lock_path.write_bytes(b"")

    def _age_lock(self) -> None:
        """Make the lock look as if it had been left long ago."""
        old_moment = time.time() - _STALE_LOCK_AGE_SECONDS
        os.utime(self.lock_path, (old_moment, old_moment))

    def test_new_lock_is_left_alone(self) -> None:
        """A lock that may be in use stops the sync and stays."""
        sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_INDEX_LOCKED)
        self.assertTrue(self.lock_path.exists())
        self.assertEqual(self.repository.commit_count(), 1)

    def test_stale_lock_without_git_running_is_removed(self) -> None:
        """An old lock nobody can hold is removed, the removal is logged, and the sync goes on."""
        self._age_lock()

        with mock.patch.object(index_lock, "is_git_running", return_value=False):
            sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_PUSHED)
        self.assertFalse(self.lock_path.exists())
        self.assertEqual(self.repository.commit_count(), 2)
        self.assertIn("\tdotdir\tindex-lock-removed\t\n", self.read_log())

    def test_stale_lock_while_git_runs_is_left_alone(self) -> None:
        """An old lock stays while some git process could still be holding it."""
        self._age_lock()

        with mock.patch.object(index_lock, "is_git_running", return_value=True):
            sync_report = self.sync()

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_INDEX_LOCKED)
        self.assertTrue(self.lock_path.exists())
        self.assertEqual(self.repository.commit_count(), 1)


class RehearsalTests(SyncTestCase):
    """What a rehearsal reports, and what it leaves untouched."""

    def _write_mixed_changes(self) -> None:
        """Change files of every kind: committed, credential, runtime output."""
        self.repository.write("notes.txt", "notes\n")
        self.repository.write(".env", "VALUE=1\n")
        self.repository.write("run.log", "line\n")

    def test_rehearsal_reports_without_committing(self) -> None:
        """The rehearsal names what would be committed and held back, and leaves the index empty."""
        self._write_mixed_changes()

        sync_report = sync_procedure.rehearse_repository(make_target(self.repository.work_tree))

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_REHEARSED)
        self.assertEqual(sync_report.committed_paths, ["notes.txt"])
        self.assertEqual(sync_report.secret_paths, [".env"])
        self.assertEqual(sync_report.runtime_output_paths, ["run.log"])
        self.assertEqual(self.repository.staged_names(), [])
        self.assertEqual(self.repository.commit_count(), 1)
        self.assertEqual(self.repository.remote_head(), self.initial_head)
        self.assertEqual(self.read_log(), "")

    def test_rehearsal_keeps_what_was_staged_before(self) -> None:
        """A change somebody staged before the rehearsal is still staged after it."""
        self._write_mixed_changes()
        self.repository.write("staged.txt", "staged\n")
        self.repository.git("add", "staged.txt")

        sync_report = sync_procedure.rehearse_repository(make_target(self.repository.work_tree))

        self.assertEqual(sync_report.committed_paths, ["notes.txt", "staged.txt"])
        self.assertEqual(self.repository.staged_names(), ["staged.txt"])
        self.assertEqual(self.repository.commit_count(), 1)

    def test_rehearsal_of_a_plain_folder_is_refused(self) -> None:
        """A folder that is not a repository cannot be rehearsed."""
        plain_folder = self.scratch_directory / "plain"
        plain_folder.mkdir()

        sync_report = sync_procedure.rehearse_repository(make_target(plain_folder))

        self.assertEqual(sync_report.outcome, sync_procedure.OUTCOME_NOT_A_REPOSITORY)


if __name__ == "__main__":
    unittest.main()
