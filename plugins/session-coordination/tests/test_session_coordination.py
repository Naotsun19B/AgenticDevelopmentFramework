"""Tests of the session-coordination pack.

The behaviour of the coordinator and its hooks is covered by scenario scripts
(``scenarios/``): each plays several sessions against one throwaway repository
through the real command line and exits with 0 only when every check held.
This module runs them in an environment of their own, and adds the checks for
what a scenario cannot see from outside: where the state root comes from and
how a hook names its session.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
import uuid
from unittest.mock import patch
from pathlib import Path
from typing import Final

# Scripts of the pack under test.
_SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

# Scenario scripts, each a program of its own.
_SCENARIOS_DIRECTORY: Final = Path(__file__).resolve().parent / "scenarios"

# Variable that names the directory all coordination state lives in.
_STATE_ROOT_VARIABLE: Final = "ADF_SESSION_COORDINATION_STATE"

# Variable that moves the framework's user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Variable that stands in for an agent's session identifier in these tests.
_TEST_SESSION_ID_VARIABLE: Final = "TEST_SESSION_ID"

# Variable that stands in for an agent's pid in these tests.
_TEST_SESSION_PID_VARIABLE: Final = "TEST_SESSION_PID"

# Seconds one scenario may take. The slowest one races several sessions many times over.
_SCENARIO_TIMEOUT_SECONDS: Final = 600

sys.path.insert(0, str(_SCRIPTS_DIRECTORY))

import coord  # noqa: E402
import coord_calls  # noqa: E402
import paseo_message  # noqa: E402


def _test_environment(state_root: Path) -> dict[str, str]:
    """Return an environment in which the scripts see no real agent and keep their state apart."""
    environment = {
        variable_name: value
        for variable_name, value in os.environ.items()
        if not variable_name.startswith("ADF_")
    }
    environment[_STATE_ROOT_VARIABLE] = str(state_root)
    environment[coord.SESSION_ID_VARIABLES_VARIABLE] = _TEST_SESSION_ID_VARIABLE
    environment[coord.SESSION_PID_VARIABLES_VARIABLE] = _TEST_SESSION_PID_VARIABLE
    environment.pop(_TEST_SESSION_ID_VARIABLE, None)
    environment.pop(_TEST_SESSION_PID_VARIABLE, None)
    environment.pop("PASEO_AGENT_ID", None)
    return environment


class _IsolatedTestCase(unittest.TestCase):
    """A test whose coordination state and user data area are throwaway directories."""

    def setUp(self) -> None:
        """Create the throwaway directories."""
        # Temporary directory that holds the state root and the user data area.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # Directory the scripts keep their state in.
        self.state_root = Path(self._temporary_directory.name) / "state"

        # Stand-in for the framework's user data area.
        self.user_data_root = Path(self._temporary_directory.name) / "user-data"

        # Environment for the scripts that are run as separate processes.
        self.environment = _test_environment(self.state_root)


class PaseoTests(_IsolatedTestCase):
    """Use separate native session and Paseo IDs for the same two participants."""

    def test_delivery(self) -> None:
        """An admission receipt is not an acknowledgement or a reply."""
        sender = str(uuid.uuid4())
        receiver = str(uuid.uuid4())
        with patch.dict(os.environ, self.environment), patch.object(paseo_message, "dispatch") as dispatch:
            os.environ["PASEO_AGENT_ID"] = sender
            dispatch.return_value = {"status": "queued"}
            message = paseo_message.exchange("send", receiver, "日本語\n二行目")
            identifier = message["id"]
            self.assertTrue(dispatch.call_args.args[1].endswith("日本語\n二行目"))
            self.assertEqual(paseo_message.exchange("status", identifier)["state"], "queued")
            with self.assertRaises(ValueError):
                paseo_message.exchange("ack", identifier)
            os.environ["PASEO_AGENT_ID"] = receiver
            paseo_message.exchange("ack", identifier)
            os.environ["PASEO_AGENT_ID"] = sender
            self.assertEqual(paseo_message.exchange("status", identifier)["state"], "received")
            os.environ["PASEO_AGENT_ID"] = receiver
            paseo_message.exchange("reply", identifier, "了解")
            self.assertEqual(dispatch.call_args.args[0], sender)
            os.environ["PASEO_AGENT_ID"] = sender
            self.assertEqual(paseo_message.exchange("status", identifier)["state"], "replied")
            dispatch.side_effect = FileNotFoundError()
            self.assertEqual(paseo_message.exchange("send", receiver, "test")["state"], "failed")
            dispatch.side_effect = subprocess.TimeoutExpired("paseo", 30)
            self.assertEqual(paseo_message.exchange("send", receiver, "test")["state"], "unknown")

    def test_window_route(self) -> None:
        """A recipient without a Claude name is reachable by its Paseo ID."""
        with patch.dict(os.environ, self.environment):
            receiver = str(uuid.uuid4())
            os.environ["PASEO_AGENT_ID"] = receiver
            coord.Coordinator(str(self.user_data_root), session="receiver").record_presence()
            os.environ["PASEO_AGENT_ID"] = str(uuid.uuid4())
            driver = coord.Coordinator(str(self.user_data_root), session="driver")
            driver.record_presence()
            self.assertEqual([peer["paseo_agent_id"] for peer in driver.peers()], [receiver])


class ScenarioTests(_IsolatedTestCase):
    """The scenario scripts, each run as the program it is."""

    def _run_scenario(self, scenario_name: str) -> None:
        """Run one scenario and fail with its output when any of its checks failed."""
        completed_process = subprocess.run(
            [sys.executable, str(_SCENARIOS_DIRECTORY / f"{scenario_name}.py")],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=self.environment,
            timeout=_SCENARIO_TIMEOUT_SECONDS,
            check=False,
        )
        failed_checks = [line for line in completed_process.stdout.splitlines() if line.startswith("FAIL")]
        report = "\n".join([*failed_checks, completed_process.stderr[-2000:]])
        self.assertEqual(completed_process.returncode, 0, report)

    def test_leases(self) -> None:
        """Acquiring, renewing, releasing and expiring leases, and who a caller is."""
        self._run_scenario("coord_scenario")

    def test_simultaneous_acquisition(self) -> None:
        """Several sessions acquiring at the same instant leave exactly one holder."""
        self._run_scenario("race_scenario")

    def test_shell_hook(self) -> None:
        """The hook before shell commands takes the index lease and refuses what would collide."""
        self._run_scenario("shell_hook_scenario")

    def test_shell_after_hook(self) -> None:
        """The hook after shell commands gives the index lease back once a raw commit has emptied the index."""
        self._run_scenario("shell_after_hook_scenario")

    def test_editor_hook(self) -> None:
        """The hook before editor tools holds the editor for the session that drives it."""
        self._run_scenario("editor_hook_scenario")

    def test_engine_windows(self) -> None:
        """Engine windows gather requests, run once and leave each requester its outcome."""
        self._run_scenario("window_scenario")

    def test_session_end_hook(self) -> None:
        """The hook at the end of a session gives back the ending session's leases and presence, and nothing else."""
        self._run_scenario("session_end_scenario")

    def test_overview_and_eviction(self) -> None:
        """A person's view lists every lease and how it stands; a person removes exactly the lease they saw."""
        self._run_scenario("overview_scenario")


class StateRootTests(_IsolatedTestCase):
    """Where the state lives."""

    def _state_root(self, environment_changes: dict[str, str]) -> subprocess.CompletedProcess[str]:
        """Ask coord.py for its state root with the user data area pointed at the stand-in."""
        environment = dict(self.environment)
        del environment[_STATE_ROOT_VARIABLE]
        environment[_USER_DATA_VARIABLE] = str(self.user_data_root)
        environment.update(environment_changes)
        return subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "coord.py"), "state-root"],
            capture_output=True,
            text=True,
            env=environment,
            check=False,
        )

    def _write_configuration(self, configuration_text: str) -> None:
        """Write the user's configuration of the pack."""
        configuration_path = self.user_data_root / coord.CONFIG_RELATIVE_PATH
        configuration_path.parent.mkdir(parents=True)
        configuration_path.write_text(configuration_text, encoding="utf-8")

    def test_default_is_below_the_user_data_area(self) -> None:
        """With nothing configured, the state lives in the user data area."""
        completed_process = self._state_root({})
        expected_root = (self.user_data_root / coord.DEFAULT_STATE_RELATIVE_PATH).as_posix()
        self.assertEqual((completed_process.returncode, completed_process.stdout.strip()), (0, expected_root))

    def test_configuration_names_another_directory(self) -> None:
        """The user's configuration moves the state, and the environment variable outranks it."""
        configured_root = Path(self._temporary_directory.name) / "configured"
        self._write_configuration(json.dumps({coord.CONFIG_STATE_ROOT_KEY: str(configured_root)}))
        self.assertEqual(self._state_root({}).stdout.strip(), configured_root.as_posix())

        named_root = Path(self._temporary_directory.name) / "named"
        completed_process = self._state_root({_STATE_ROOT_VARIABLE: str(named_root)})
        self.assertEqual(completed_process.stdout.strip(), named_root.as_posix())

    def test_unusable_configuration_is_reported(self) -> None:
        """A configuration that cannot be used is said out loud instead of being skipped."""
        self._write_configuration(json.dumps({coord.CONFIG_STATE_ROOT_KEY: 7}))
        completed_process = self._state_root({})

        # Failing open: the caller may proceed, is told why, and is given no directory to use.
        self.assertEqual((completed_process.returncode, completed_process.stdout), (0, ""))
        self.assertIn("coordination unavailable", completed_process.stderr)
        self.assertIn(coord.CONFIG_STATE_ROOT_KEY, completed_process.stderr)


class HookIdentityTests(_IsolatedTestCase):
    """Who a hook says it is, and what the hook after an edit leaves behind."""

    def setUp(self) -> None:
        """Create a throwaway repository beside the state."""
        super().setUp()

        # Repository the hooks are run in.
        self._repository = Path(self._temporary_directory.name) / "repository"
        self._repository.mkdir()
        subprocess.run(["git", "init", "-q"], cwd=self._repository, check=True)

    def _identity(self, hook_input: object, environment: dict[str, str]) -> str | None:
        """Return the identity a hook derives when its own environment is the given one."""
        saved_environment = dict(os.environ)
        os.environ.clear()
        os.environ.update(environment)
        try:
            return coord_calls.session_identity(hook_input)
        finally:
            os.environ.clear()
            os.environ.update(saved_environment)

    def test_environment_outranks_the_hook_input(self) -> None:
        """The session variable the launcher names wins; the agent's pid comes next; the input is last."""
        hook_input = {"session_id": "from-input"}
        self.assertEqual(self._identity(hook_input, self.environment), "from-input")

        with_pid = {**self.environment, _TEST_SESSION_PID_VARIABLE: "4242"}
        self.assertEqual(self._identity(hook_input, with_pid), "4242")

        with_session = {**with_pid, _TEST_SESSION_ID_VARIABLE: "from-environment"}
        self.assertEqual(self._identity(hook_input, with_session), "from-environment")
        self.assertIsNone(self._identity("not an object", self.environment))

    def test_edit_hook_records_the_session_named_by_its_input(self) -> None:
        """Without a session variable, the hook after an edit records the session its input names."""
        completed_process = subprocess.run(
            [sys.executable, str(_SCRIPTS_DIRECTORY / "hook_after_edit.py")],
            input=json.dumps({"session_id": "input-session", "cwd": str(self._repository)}),
            capture_output=True,
            text=True,
            cwd=self._repository,
            env=self.environment,
            check=False,
        )
        self.assertEqual((completed_process.returncode, completed_process.stdout), (0, ""))

        session_files = sorted(self.state_root.glob("*/sessions/*.json"))
        self.assertEqual([session_file.stem for session_file in session_files], ["input-session"])
        session_document = json.loads(session_files[0].read_text(encoding="utf-8"))
        self.assertTrue(session_document.get("last_edit"))


if __name__ == "__main__":
    unittest.main()
