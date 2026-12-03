"""Tests of the two ways the sync is started: the hook at the end of a turn, and the command run by hand."""

from __future__ import annotations

import json
import subprocess
import sys
import unittest
from typing import Final

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import SCRIPTS_DIRECTORY, IsolatedTestCase, make_target

import autosync

# The hook for the end of a turn.
_HOOK_SCRIPT: Final = SCRIPTS_DIRECTORY / "sync_on_stop.py"

# The command run by hand.
_COMMAND_SCRIPT: Final = SCRIPTS_DIRECTORY / "autosync.py"

# A payload of the kind the harness sends to the hook.
_HOOK_PAYLOAD: Final = json.dumps({"session_id": "test-session", "hook_event_name": "Stop"})


def _run_script(script_arguments: list[str], input_text: str = "") -> subprocess.CompletedProcess[bytes]:
    """Run a script of the pack in the test's environment, with the given text on standard input."""
    return subprocess.run(
        [sys.executable, *script_arguments],
        input=input_text.encode("utf-8"),
        capture_output=True,
        check=False,
    )


class SyncOnStopTests(IsolatedTestCase):
    """What the hook does, and that it never says anything."""

    def test_hook_syncs_silently(self) -> None:
        """The hook commits and pushes the configured repository and prints nothing."""
        kept_repository = self.create_repository()
        kept_repository.write("notes.txt", "notes\n")
        self.write_settings([{"path": str(kept_repository.work_tree), "push": True}])

        completed_run = _run_script([str(_HOOK_SCRIPT)], _HOOK_PAYLOAD)

        self.assertEqual((completed_run.returncode, completed_run.stdout, completed_run.stderr), (0, b"", b""))
        self.assertEqual(kept_repository.commit_count(), 2)
        self.assertEqual(kept_repository.remote_head(), kept_repository.head())

    def test_hook_without_settings_does_nothing(self) -> None:
        """Without settings the hook exits with 0 and prints nothing."""
        completed_run = _run_script([str(_HOOK_SCRIPT)], _HOOK_PAYLOAD)

        self.assertEqual((completed_run.returncode, completed_run.stdout, completed_run.stderr), (0, b"", b""))
        self.assertEqual(self.read_log(), "")

    def test_hook_ignores_a_payload_it_cannot_read(self) -> None:
        """A payload that is not JSON changes nothing: the hook still syncs, silently."""
        kept_repository = self.create_repository()
        kept_repository.write("notes.txt", "notes\n")
        self.write_settings([{"path": str(kept_repository.work_tree)}])
        for input_text in ("", "not json"):
            with self.subTest(input_text=input_text):
                completed_run = _run_script([str(_HOOK_SCRIPT)], input_text)
                self.assertEqual((completed_run.returncode, completed_run.stdout, completed_run.stderr), (0, b"", b""))

        self.assertEqual(kept_repository.commit_count(), 2)

    def test_missing_repository_does_not_stop_the_next(self) -> None:
        """A configured folder that does not exist is logged, and the next repository is still synced."""
        kept_repository = self.create_repository()
        kept_repository.write("notes.txt", "notes\n")
        self.write_settings(
            [
                {"path": str(self.scratch_directory / "missing"), "push": True},
                {"path": str(kept_repository.work_tree), "push": True},
            ],
        )

        completed_run = _run_script([str(_HOOK_SCRIPT)], _HOOK_PAYLOAD)

        self.assertEqual((completed_run.returncode, completed_run.stdout, completed_run.stderr), (0, b"", b""))
        self.assertEqual(kept_repository.remote_head(), kept_repository.head())
        self.assertIn("\tmissing\tnot-a-repository\t\n", self.read_log())


class SelectedTargetsTests(IsolatedTestCase):
    """Which repositories the command works on."""

    def setUp(self) -> None:
        """Create two folders, one of them configured."""
        super().setUp()

        # Folder the settings name, pushed with a message of its own.
        self.configured_path = self.scratch_directory / "configured"
        self.configured_path.mkdir()

        # Folder the settings do not name.
        self.unconfigured_path = self.scratch_directory / "unconfigured"
        self.unconfigured_path.mkdir()

        # The settings, as targets.
        self.configured = [make_target(self.configured_path, is_pushed=True, message="Save configured")]

    def test_no_argument_keeps_the_settings(self) -> None:
        """Without --repo the configured repositories are worked on, as configured."""
        self.assertEqual(autosync.selected_targets([], self.configured), self.configured)

    def test_configured_repository_keeps_its_handling(self) -> None:
        """A repository the settings name is handled as its entry says."""
        self.assertEqual(autosync.selected_targets([str(self.configured_path)], self.configured), self.configured)

    def test_unconfigured_repository_is_committed_and_not_pushed(self) -> None:
        """A repository the settings do not name is committed and not pushed."""
        targets = autosync.selected_targets([str(self.unconfigured_path)], self.configured)

        self.assertEqual(len(targets), 1)
        self.assertEqual(targets[0].path, self.unconfigured_path)
        self.assertFalse(targets[0].is_pushed)
        self.assertEqual(targets[0].message, "Auto-sync unconfigured")


class AutosyncCommandTests(IsolatedTestCase):
    """What the command prints and how it exits."""

    def test_dry_run_prints_paths_and_changes_nothing(self) -> None:
        """The rehearsal prints what would be committed and held back, and leaves the repository as it is."""
        kept_repository = self.create_repository()
        kept_repository.write("notes.txt", "notes\n")
        kept_repository.write(".env", "VALUE=1\n")
        self.write_settings([{"path": str(kept_repository.work_tree), "push": True}])

        completed_run = _run_script([str(_COMMAND_SCRIPT), "--dry-run"])

        output_text = completed_run.stdout.decode("utf-8")
        self.assertEqual(completed_run.returncode, 0)
        self.assertIn(f"{kept_repository.work_tree}: rehearsed [pushed]", output_text)
        self.assertIn("would commit: 1", output_text)
        self.assertIn("notes.txt", output_text)
        self.assertIn("held back as credential material: 1", output_text)
        self.assertIn(".env", output_text)
        self.assertEqual(kept_repository.staged_names(), [])
        self.assertEqual(kept_repository.commit_count(), 1)

    def test_repository_argument_without_settings_is_committed(self) -> None:
        """A repository given with --repo is synced without settings, and not pushed."""
        kept_repository = self.create_repository()
        kept_repository.write("notes.txt", "notes\n")

        completed_run = _run_script([str(_COMMAND_SCRIPT), "--repo", str(kept_repository.work_tree)])

        self.assertEqual(completed_run.returncode, 0)
        self.assertIn(": committed [not pushed]", completed_run.stdout.decode("utf-8"))
        self.assertEqual(kept_repository.commit_count(), 2)
        self.assertNotEqual(kept_repository.remote_head(), kept_repository.head())

    def test_no_repository_named_fails(self) -> None:
        """Without settings and without --repo the command exits with 1."""
        completed_run = _run_script([str(_COMMAND_SCRIPT)])

        self.assertEqual(completed_run.returncode, 1)
        self.assertEqual(completed_run.stdout, b"")
        self.assertNotEqual(completed_run.stderr, b"")

    def test_folder_that_is_not_a_repository_fails(self) -> None:
        """A named folder that is not a repository makes the command exit with 1."""
        plain_folder = self.scratch_directory / "plain"
        plain_folder.mkdir()

        completed_run = _run_script([str(_COMMAND_SCRIPT), "--repo", str(plain_folder)])

        self.assertEqual(completed_run.returncode, 1)
        self.assertIn(": not-a-repository [not pushed]", completed_run.stdout.decode("utf-8"))


if __name__ == "__main__":
    unittest.main()
