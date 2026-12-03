"""Tests of the delegation script. They run without any harness or external worker.

Run from the repository root:

    python -m unittest discover -s plugins/workflow/tests
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import delegation  # noqa: E402


def _found(executable: str) -> str | None:
    """Pretend every command is on the search path."""
    return f"/bin/{executable}"


def _missing(_executable: str) -> str | None:
    """Pretend no command is on the search path."""
    return None


def _settings(worker: str, disabled_areas: tuple[str, ...] = ()) -> delegation.DelegationSettings:
    """Return settings that name a worker and turn the given areas off."""
    return delegation.DelegationSettings(worker=worker, disabled_areas=frozenset(disabled_areas))


class DecideTests(unittest.TestCase):
    """Who does the work of an area."""

    def test_nothing_is_handed_over_without_a_worker(self) -> None:
        """The asking session does the work when no external worker is chosen."""
        self.assertEqual(
            delegation.decide(_settings("self"), "build", "claude", _found),
            (False, "no external worker is configured"),
        )

    def test_external_worker_is_used_from_another_harness(self) -> None:
        """A chosen worker that can be started does the work of an area that is on."""
        self.assertEqual(delegation.decide(_settings("codex"), "build", "claude", _found), (True, "codex"))

    def test_area_that_is_off_stays_with_the_asking_session(self) -> None:
        """Turning one area off does not affect the others."""
        settings = _settings("codex", disabled_areas=("test",))
        self.assertEqual(delegation.decide(settings, "test", "claude", _found), (False, "the area 'test' is off"))
        self.assertEqual(delegation.decide(settings, "fix", "claude", _found), (True, "codex"))

    def test_worker_is_not_used_from_its_own_harness(self) -> None:
        """A session never hands work to an agent of its own kind."""
        is_external, reason = delegation.decide(_settings("codex"), "build", "codex", _found)
        self.assertFalse(is_external)
        self.assertIn("is the harness that is asking", reason)

    def test_missing_command_keeps_the_work(self) -> None:
        """A worker whose command is not installed is not selected."""
        is_external, reason = delegation.decide(_settings("codex"), "build", "claude", _missing)
        self.assertFalse(is_external)
        self.assertIn("was not found", reason)

    def test_unknown_worker_keeps_the_work(self) -> None:
        """A setting that names no known worker does not break a round."""
        is_external, reason = delegation.decide(_settings("nobody"), "build", "claude", _found)
        self.assertFalse(is_external)
        self.assertIn("unknown worker", reason)


class CommandLineTests(unittest.TestCase):
    """The commands, against a temporary user data area."""

    def setUp(self) -> None:
        """Point the user data area at a temporary directory."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Temporary user data area.
        self.user_data_directory = Path(temporary_directory.name)

        # Settings file of the pack inside the temporary user data area.
        self.settings_path = self.user_data_directory / "config" / "workflow.json"

        environment_patch = mock.patch.dict(os.environ, {"ADF_HOME": str(self.user_data_directory)})
        environment_patch.start()
        self.addCleanup(environment_patch.stop)

    def _run(self, arguments: list[str], find_executable: delegation.ExecutableFinder = _found) -> tuple[int, str]:
        """Run the command line with a fake search path and return its exit code and standard output."""
        captured_output = io.StringIO()
        with (
            mock.patch.object(delegation.shutil, "which", find_executable),
            contextlib.redirect_stdout(captured_output),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            exit_code = delegation.main(arguments)

        return (exit_code, captured_output.getvalue())

    def test_default_keeps_all_work(self) -> None:
        """Without settings no area is handed over."""
        for area in delegation.AREAS:
            with self.subTest(area=area):
                exit_code, output_text = self._run(["worker", area, "--host", "claude"])
                self.assertEqual((exit_code, output_text.strip()), (0, "self (no external worker is configured)"))

    def test_set_is_read_back_by_worker(self) -> None:
        """A stored worker decides the answer, and other settings of the file survive."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text(json.dumps({"other": 1, "delegation": {"note": "kept"}}), encoding="utf-8")
        self.assertEqual(self._run(["set", "codex"])[0], 0)
        stored_settings = json.loads(self.settings_path.read_text(encoding="utf-8"))
        self.assertEqual(stored_settings, {"other": 1, "delegation": {"note": "kept", "worker": "codex"}})

        self.assertEqual(self._run(["worker", "build", "--host", "claude"])[1].strip(), "external codex")
        self.assertTrue(self._run(["worker", "build", "--host", "codex"])[1].startswith("self ("))
        self.assertTrue(self._run(["worker", "build", "--host", "claude"], _missing)[1].startswith("self ("))

    def test_areas_are_switched_one_by_one(self) -> None:
        """Disabling an area keeps the worker and the other areas, and enabling brings it back."""
        self._run(["set", "codex"])
        self.assertEqual(self._run(["disable", "test", "fix"])[0], 0)
        self.assertEqual(self._run(["worker", "build", "--host", "claude"])[1].strip(), "external codex")
        self.assertEqual(self._run(["worker", "test", "--host", "claude"])[1].strip(), "self (the area 'test' is off)")

        self.assertEqual(self._run(["enable", "test"])[0], 0)
        self.assertEqual(self._run(["worker", "test", "--host", "claude"])[1].strip(), "external codex")
        self.assertEqual(self._run(["worker", "fix", "--host", "claude"])[1].strip(), "self (the area 'fix' is off)")

    def test_choices_per_area_survive_a_change_of_worker(self) -> None:
        """Keeping all work for a while and choosing a worker again restores the same combination."""
        self._run(["set", "codex"])
        self._run(["disable", "fix"])
        self._run(["set", "self"])
        self.assertTrue(self._run(["worker", "build", "--host", "claude"])[1].startswith("self ("))

        self._run(["set", "codex"])
        self.assertEqual(self._run(["worker", "build", "--host", "claude"])[1].strip(), "external codex")
        self.assertEqual(self._run(["worker", "fix", "--host", "claude"])[1].strip(), "self (the area 'fix' is off)")

    def test_unreadable_settings_keep_all_work(self) -> None:
        """Broken settings never stop a round: the asking session does the work."""
        self.settings_path.parent.mkdir(parents=True)
        self.settings_path.write_text("{ broken", encoding="utf-8")
        self.assertTrue(self._run(["worker", "build", "--host", "claude"])[1].startswith("self ("))

    def test_status_lists_the_worker_and_every_area(self) -> None:
        """The status names the chosen worker and shows each area with its switch."""
        self._run(["set", "codex"])
        self._run(["disable", "test"])
        output_text = self._run(["status"])[1]
        self.assertIn("worker   : codex", output_text)
        self.assertIn("area     : build (on;", output_text)
        self.assertIn("area     : test (off;", output_text)
        self.assertIn("external : codex (available;", output_text)

    def test_run_without_an_external_worker_is_refused(self) -> None:
        """Running is an error when the asking session does the work."""
        exit_code, _output_text = self._run(["run", "build", "--host", "claude", "--project-root", "."])
        self.assertEqual(exit_code, delegation.EXIT_USAGE)

    def test_run_starts_the_worker_in_the_project(self) -> None:
        """The worker is started on the project root, without lifting its sandbox, and its exit code is returned."""
        self._run(["set", "codex"])
        completed_process = mock.Mock(returncode=5)
        with mock.patch.object(delegation.subprocess, "run", return_value=completed_process) as run_mock:
            exit_code, _output_text = self._run(["run", "fix", "--host", "claude", "--project-root", "/work/project"])

        self.assertEqual(exit_code, 5)
        command_line = run_mock.call_args.args[0]
        self.assertEqual(command_line[0], "/bin/codex")
        self.assertEqual(command_line[command_line.index("-C") + 1], "/work/project")
        self.assertNotIn("--sandbox", command_line)

    def _store_command(self, command: object) -> None:
        """Choose the worker and name a command line for it in the settings."""
        self._run(["set", "codex"])
        stored_settings = json.loads(self.settings_path.read_text(encoding="utf-8"))
        stored_settings["delegation"]["commands"] = {"codex": command}
        self.settings_path.write_text(json.dumps(stored_settings), encoding="utf-8")

    def test_configured_command_starts_the_worker(self) -> None:
        """A command line named in the settings replaces the command from the search path."""
        self._store_command(["node", "/tools/codex.js"])
        completed_process = mock.Mock(returncode=0)
        with mock.patch.object(delegation.subprocess, "run", return_value=completed_process) as run_mock:
            exit_code, _output_text = self._run(["run", "fix", "--host", "claude", "--project-root", "/work/project"])

        self.assertEqual(exit_code, 0)
        self.assertEqual(run_mock.call_args.args[0][:3], ["/bin/node", "/tools/codex.js", "exec"])
        self.assertIn("is started with: node /tools/codex.js", self._run(["status"])[1])

    def test_configured_command_survives_a_change_of_settings(self) -> None:
        """Choosing a worker or switching an area keeps the command line."""
        self._store_command(["node", "/tools/codex.js"])
        self._run(["disable", "test"])
        self._run(["set", "codex"])
        stored_settings = json.loads(self.settings_path.read_text(encoding="utf-8"))
        self.assertEqual(stored_settings["delegation"]["commands"], {"codex": ["node", "/tools/codex.js"]})

    def test_configured_command_that_is_missing_keeps_the_work(self) -> None:
        """The program of a configured command line is the one that has to be found."""

        def _only_codex(executable: str) -> str | None:
            """Pretend only the worker's own command is on the search path."""
            return (f"/bin/{executable}" if executable == "codex" else None)

        self._store_command(["node", "/tools/codex.js"])
        self.assertEqual(
            self._run(["worker", "build", "--host", "claude"], _only_codex)[1].strip(),
            "self (the 'node' command was not found)",
        )

    def test_unusable_command_setting_is_ignored(self) -> None:
        """A command setting that is not a list of words leaves the command from the search path in use."""
        self._store_command("node codex.js")
        self.assertEqual(self._run(["worker", "build", "--host", "claude"])[1].strip(), "external codex")


if __name__ == "__main__":
    unittest.main()
