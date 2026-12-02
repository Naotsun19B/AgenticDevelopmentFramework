"""Tests of the wait-loop guard. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import io
import json
import sys
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import wait_loop_guard  # noqa: E402


class CheckCommandTests(unittest.TestCase):
    """The decision itself, independent of how a harness delivers the command."""

    def test_guessed_path_is_blocked(self) -> None:
        """Waiting on the file outside its canonical location is blocked with both paths named."""
        reason = wait_loop_guard.check_command("until [ -f .cache/last-build.json ]; do sleep 5; done")
        self.assertIsNotNone(reason)
        self.assertIn(".cache/last-build.json", str(reason))
        self.assertIn("Saved/UnrealToolbox/last-build.json", str(reason))

    def test_canonical_path_is_allowed(self) -> None:
        """The canonical path passes, relative or absolute, with either separator."""
        self.assertIsNone(wait_loop_guard.check_command("cat Saved/UnrealToolbox/last-build.json"))
        self.assertIsNone(wait_loop_guard.check_command("cat ./Saved/UnrealToolbox/last-build.json"))
        self.assertIsNone(wait_loop_guard.check_command(r"cat D:\Project\Saved\UnrealToolbox\last-build.json"))

    def test_mention_without_access_is_allowed(self) -> None:
        """Prose that only names the file is not a command that waits on it."""
        self.assertIsNone(wait_loop_guard.check_command('git commit -m "explain last-build.json handling"'))

    def test_heredoc_body_is_ignored(self) -> None:
        """A heredoc body is data, even when it contains a command-like line."""
        command = "git commit -F - <<'MESSAGE'\ncat .cache/last-build.json was the mistake\nMESSAGE"
        self.assertIsNone(wait_loop_guard.check_command(command))

    def test_unrelated_command_is_allowed(self) -> None:
        """A command that does not mention a known output file passes."""
        self.assertIsNone(wait_loop_guard.check_command("ls -la"))


class HookContractTests(unittest.TestCase):
    """The standard-input and exit-code contract with the harness."""

    def _run(self, standard_input: str) -> tuple[int, str]:
        """Run the hook with the given standard input and return its exit code and standard error."""
        captured_error = io.StringIO()
        with (
            mock.patch.object(sys, "stdin", io.StringIO(standard_input)),
            mock.patch.object(sys, "stderr", captured_error),
        ):
            exit_code = wait_loop_guard.main()

        return (exit_code, captured_error.getvalue())

    def test_block_uses_exit_code_two_and_standard_error(self) -> None:
        """A blocked command exits with 2 and explains itself on standard error."""
        payload = {"tool_name": "Bash", "tool_input": {"command": "test -f .cache/last-build.json"}}
        exit_code, error_text = self._run(json.dumps(payload))
        self.assertEqual(exit_code, wait_loop_guard.EXIT_BLOCK)
        self.assertIn("was guessed", error_text)

    def test_allowed_command_exits_with_zero(self) -> None:
        """An allowed command exits with 0 and prints nothing."""
        exit_code, error_text = self._run(json.dumps({"tool_input": {"command": "ls"}}))
        self.assertEqual((exit_code, error_text), (wait_loop_guard.EXIT_ALLOW, ""))

    def test_argument_vector_is_accepted(self) -> None:
        """A command given as an argument vector is checked like a command line."""
        payload = {"tool_input": {"command": ["bash", "-lc", "cat .cache/last-build.json"]}}
        exit_code, _error_text = self._run(json.dumps(payload))
        self.assertEqual(exit_code, wait_loop_guard.EXIT_BLOCK)

    def test_unreadable_payload_does_not_block(self) -> None:
        """Input that is not JSON, or has no command, never blocks the agent."""
        self.assertEqual(self._run("not json")[0], wait_loop_guard.EXIT_ALLOW)
        self.assertEqual(self._run("[]")[0], wait_loop_guard.EXIT_ALLOW)
        self.assertEqual(self._run("{}")[0], wait_loop_guard.EXIT_ALLOW)


if __name__ == "__main__":
    unittest.main()
