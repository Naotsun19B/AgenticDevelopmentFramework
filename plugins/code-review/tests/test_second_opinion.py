"""Tests of the second-opinion script. They run without any harness or external reviewer.

Run from the repository root:

    python -m unittest discover -s plugins/code-review/tests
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

import second_opinion  # noqa: E402


def _found(executable: str) -> str | None:
    """Pretend every command is on the search path."""
    return f"/bin/{executable}"


def _missing(_executable: str) -> str | None:
    """Pretend no command is on the search path."""
    return None


class DecideTests(unittest.TestCase):
    """Who gives the second opinion."""

    def test_role_is_used_when_configured(self) -> None:
        """The role setting never selects an external reviewer."""
        self.assertEqual(second_opinion.decide("role", "claude", _found), (False, "the role is configured"))

    def test_external_reviewer_is_used_from_another_harness(self) -> None:
        """A configured reviewer that can be started gives the second opinion."""
        self.assertEqual(second_opinion.decide("codex", "claude", _found), (True, "codex"))

    def test_reviewer_is_not_used_from_its_own_harness(self) -> None:
        """A session never asks an agent of its own kind for the second opinion."""
        is_external, reason = second_opinion.decide("codex", "codex", _found)
        self.assertFalse(is_external)
        self.assertIn("is the harness that is asking", reason)

    def test_missing_command_falls_back_to_the_role(self) -> None:
        """A reviewer whose command is not installed is not selected."""
        is_external, reason = second_opinion.decide("codex", "claude", _missing)
        self.assertFalse(is_external)
        self.assertIn("was not found", reason)

    def test_unknown_reviewer_falls_back_to_the_role(self) -> None:
        """A setting that names no known reviewer does not break the review."""
        is_external, reason = second_opinion.decide("nobody", "claude", _found)
        self.assertFalse(is_external)
        self.assertIn("unknown reviewer", reason)


class CommandLineTests(unittest.TestCase):
    """The commands, against a temporary user data area."""

    def setUp(self) -> None:
        """Point the user data area at a temporary directory."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Temporary user data area.
        self.user_data_directory = Path(temporary_directory.name)

        environment_patch = mock.patch.dict(os.environ, {"ADF_HOME": str(self.user_data_directory)})
        environment_patch.start()
        self.addCleanup(environment_patch.stop)

    def _run(self, arguments: list[str], find_executable: second_opinion.ExecutableFinder = _found) -> tuple[int, str]:
        """Run the command line with a fake search path and return its exit code and standard output."""
        captured_output = io.StringIO()
        with (
            mock.patch.object(second_opinion.shutil, "which", find_executable),
            contextlib.redirect_stdout(captured_output),
            contextlib.redirect_stderr(io.StringIO()),
        ):
            exit_code = second_opinion.main(arguments)

        return (exit_code, captured_output.getvalue())

    def test_default_is_the_role(self) -> None:
        """Without settings the role gives the second opinion."""
        exit_code, output_text = self._run(["provider", "--host", "claude"])
        self.assertEqual((exit_code, output_text.strip()), (0, "role (the role is configured)"))

    def test_set_is_read_back_by_provider(self) -> None:
        """A stored choice decides the answer, and other settings of the file survive."""
        settings_path = self.user_data_directory / "config" / "code-review.json"
        settings_path.parent.mkdir(parents=True)
        settings_path.write_text(json.dumps({"other": 1, "secondOpinion": {"note": "kept"}}), encoding="utf-8")
        self.assertEqual(self._run(["set", "codex"])[0], 0)
        stored_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        self.assertEqual(stored_settings, {"other": 1, "secondOpinion": {"note": "kept", "provider": "codex"}})

        self.assertEqual(self._run(["provider", "--host", "claude"])[1].strip(), "external codex")
        self.assertTrue(self._run(["provider", "--host", "codex"])[1].startswith("role ("))
        self.assertTrue(self._run(["provider", "--host", "claude"], _missing)[1].startswith("role ("))

    def test_unreadable_settings_mean_the_role(self) -> None:
        """Broken settings never stop a review: the role is used."""
        settings_path = self.user_data_directory / "config" / "code-review.json"
        settings_path.parent.mkdir(parents=True)
        settings_path.write_text("{ broken", encoding="utf-8")
        self.assertTrue(self._run(["provider", "--host", "claude"])[1].startswith("role ("))

    def test_run_without_an_external_reviewer_is_refused(self) -> None:
        """Running is an error when the role gives the second opinion."""
        exit_code, _output_text = self._run(["run", "--host", "claude", "--project-root", "."])
        self.assertEqual(exit_code, second_opinion.EXIT_USAGE)

    def test_run_starts_the_reviewer_in_the_project(self) -> None:
        """The reviewer is started read-only on the project root and its exit code is returned."""
        self._run(["set", "codex"])
        completed_process = mock.Mock(returncode=5)
        with mock.patch.object(second_opinion.subprocess, "run", return_value=completed_process) as run_mock:
            exit_code, _output_text = self._run(["run", "--host", "claude", "--project-root", "/work/project"])

        self.assertEqual(exit_code, 5)
        command_line = run_mock.call_args.args[0]
        self.assertEqual(command_line[0], "/bin/codex")
        self.assertIn("read-only", command_line)
        self.assertEqual(command_line[command_line.index("-C") + 1], "/work/project")

    def test_configured_command_starts_the_reviewer(self) -> None:
        """A command line named in the settings replaces the command from the search path."""
        self._run(["set", "codex"])
        settings_path = self.user_data_directory / "config" / "code-review.json"
        stored_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        stored_settings["secondOpinion"]["commands"] = {"codex": ["node", "/tools/codex.js"]}
        settings_path.write_text(json.dumps(stored_settings), encoding="utf-8")

        completed_process = mock.Mock(returncode=0)
        with mock.patch.object(second_opinion.subprocess, "run", return_value=completed_process) as run_mock:
            exit_code, _output_text = self._run(["run", "--host", "claude", "--project-root", "/work/project"])

        self.assertEqual(exit_code, 0)
        self.assertEqual(run_mock.call_args.args[0][:3], ["/bin/node", "/tools/codex.js", "exec"])
        self.assertIn("is started with: node /tools/codex.js", self._run(["status"])[1])

    def test_configured_command_that_is_missing_means_the_role(self) -> None:
        """The program of a configured command line is the one that has to be found."""

        def _only_codex(executable: str) -> str | None:
            """Pretend only the reviewer's own command is on the search path."""
            return (f"/bin/{executable}" if executable == "codex" else None)

        self._run(["set", "codex"])
        settings_path = self.user_data_directory / "config" / "code-review.json"
        stored_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        stored_settings["secondOpinion"]["commands"] = {"codex": ["node", "/tools/codex.js"]}
        settings_path.write_text(json.dumps(stored_settings), encoding="utf-8")

        self.assertEqual(
            self._run(["provider", "--host", "claude"], _only_codex)[1].strip(),
            "role (the 'node' command was not found)",
        )

    def test_unusable_command_setting_is_ignored(self) -> None:
        """A command setting that is not a list of words leaves the command from the search path in use."""
        self._run(["set", "codex"])
        settings_path = self.user_data_directory / "config" / "code-review.json"
        stored_settings = json.loads(settings_path.read_text(encoding="utf-8"))
        stored_settings["secondOpinion"]["commands"] = {"codex": "node codex.js"}
        settings_path.write_text(json.dumps(stored_settings), encoding="utf-8")

        self.assertEqual(self._run(["provider", "--host", "claude"])[1].strip(), "external codex")


if __name__ == "__main__":
    unittest.main()
