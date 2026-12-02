"""Tests for finding the agent session a process belongs to.

Run from the repository root:

    python -m unittest discover -s plugins/mcp-supervisor/tests
"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Folder of the scripts under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

# Imported after the path change above, which makes the scripts folder importable.
import session_process  # noqa: E402

# Name of a variable that stands for the one an agent sets for the processes of its shell tool.
_AGENT_PID_VARIABLE: Final = "FIXTURE_AGENT_PID"


def _parent_executable_name() -> str:
    """Return the executable name of the process that started the tests."""
    return session_process.read_process_table()[os.getppid()].executable_name


class FindSessionPidTests(unittest.TestCase):
    """The session is found from what the caller states about the agents, never from built-in names."""

    def _find(self, environment: dict[str, str], should_trust_pid_variables: bool) -> int | None:
        """Look the session up with exactly the given variables set."""
        cleared_names = (
            session_process.SESSION_PID_OVERRIDE_VARIABLE,
            session_process.SESSION_PROCESS_NAMES_VARIABLE,
            session_process.SESSION_PID_VARIABLES_VARIABLE,
            _AGENT_PID_VARIABLE,
        )
        base_environment = {name: value for name, value in os.environ.items() if name not in cleared_names}
        with mock.patch.dict(os.environ, {**base_environment, **environment}, clear=True):
            return session_process.find_session_pid(should_trust_pid_variables=should_trust_pid_variables)

    def test_no_agent_is_known_without_the_variables(self) -> None:
        """Without the names of the agent processes, no ancestor counts as a session."""
        self.assertIsNone(self._find({}, should_trust_pid_variables=True))

    def test_the_nearest_ancestor_with_a_listed_name_is_the_session(self) -> None:
        """The walk up the process tree stops at the first process whose name is listed."""
        environment = {session_process.SESSION_PROCESS_NAMES_VARIABLE: f"not-an-agent,{_parent_executable_name()}"}

        self.assertEqual(self._find(environment, should_trust_pid_variables=False), os.getppid())

    def test_a_listed_pid_variable_is_trusted_by_the_shell_side(self) -> None:
        """A script started from the shell tool takes the PID the agent states."""
        environment = {
            session_process.SESSION_PID_VARIABLES_VARIABLE: _AGENT_PID_VARIABLE,
            _AGENT_PID_VARIABLE: str(os.getpid()),
        }

        self.assertEqual(self._find(environment, should_trust_pid_variables=True), os.getpid())

    def test_a_listed_pid_variable_is_ignored_by_the_server_side(self) -> None:
        """An MCP server may see a value inherited from an outer session, so it does not use it."""
        environment = {
            session_process.SESSION_PID_VARIABLES_VARIABLE: _AGENT_PID_VARIABLE,
            _AGENT_PID_VARIABLE: str(os.getpid()),
        }

        self.assertIsNone(self._find(environment, should_trust_pid_variables=False))

    def test_the_override_wins(self) -> None:
        """A pinned session PID is returned as it is."""
        environment = {
            session_process.SESSION_PID_OVERRIDE_VARIABLE: "4242",
            session_process.SESSION_PROCESS_NAMES_VARIABLE: _parent_executable_name(),
        }

        self.assertEqual(self._find(environment, should_trust_pid_variables=False), 4242)


if __name__ == "__main__":
    unittest.main()
