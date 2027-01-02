"""Tests for the switch script: the order of its steps, and what it does when one of them fails."""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import switch_paseo  # noqa: E402
from switch_paseo import PaseoSwitch, SwitchError, SwitchPlan, load_plan, parse_json, working_chats  # noqa: E402


class FakeComputer:
    """Stands in for every program the switch runs, and remembers what it was asked."""

    def __init__(self, plan: SwitchPlan) -> None:
        # The plan under test, to recognize its command lines.
        self._plan = plan

        # Steps that change something, in order.
        self.steps: list[str] = []

        # Version the running daemon reports, or None while it is stopped.
        self.running_version: str | None = plan.previous_version

        # Version that is installed.
        self.installed_version = plan.previous_version

        # What each look at the chats finds; the last one repeats.
        self.chat_listings: list[list[dict[str, Any]]] = [[{"id": "a", "status": "idle"}]]

        # Plugins that run, by the checkout they were deployed from.
        self.plugins = {plan.worktree: {"one", "two"}, plan.repository: {"one", "two"}}

        # Checkout the plugins were deployed from last.
        self.deployed_from = plan.repository

        # Command names that fail.
        self.failing_steps: set[str] = set()

        # Whether the main checkout has commits the tested one lacks.
        self.has_diverged = False

        # Messages the chat received.
        self.messages: list[str] = []

    def execute(self, command_line: list[str]) -> tuple[int, str]:
        """Answer a command line the way the real program would."""
        program, *arguments = command_line
        if program == "git":
            return self._git(arguments)

        if program == self._plan.paseo_command:
            return self._paseo(arguments)

        if program == "powershell.exe":
            return 0, ("0" if ".Count" in arguments[-1] else "")

        if program == "robocopy":
            return self._step("copy", lambda: Path(arguments[1]).mkdir(parents=True))

        if command_line == self._plan.install_command:
            return self._step("install", lambda: setattr(self, "installed_version", self._plan.version))

        if command_line == self._plan.restore_command:
            return self._step("restore", lambda: setattr(self, "installed_version", self._plan.previous_version))

        checkout = str(Path(arguments[0]).parent.parent)
        return self._step(f"deploy {Path(checkout).name}", lambda: setattr(self, "deployed_from", checkout))

    def start(self, *_arguments: Any, **_options: Any) -> None:
        """Start the installed version."""
        self.steps.append("start")
        if "start" not in self.failing_steps or self.installed_version == self._plan.previous_version:
            self.running_version = self.installed_version

    def _step(self, name: str, effect: Any) -> tuple[int, str]:
        self.steps.append(name)
        if name in self.failing_steps:
            return 16, f"{name} broke"

        effect()
        return 0, ""

    def _git(self, arguments: list[str]) -> tuple[int, str]:
        if "rev-parse" in arguments:
            return 0, (self._plan.tested_commit if arguments[1] == self._plan.worktree else "main-commit")

        if "merge-base" in arguments:
            return (1 if self.has_diverged else 0), ""

        return (self._step("merge", lambda: None) if "merge" in arguments else (0, ""))

    def _paseo(self, arguments: list[str]) -> tuple[int, str]:
        if arguments[0] == "ls":
            listing = (self.chat_listings.pop(0) if len(self.chat_listings) > 1 else self.chat_listings[0])
            return 0, json.dumps(listing)

        if arguments[:2] == ["plugin", "ls"]:
            plugins = [{"id": plugin_id, "status": "running"} for plugin_id in self.plugins[self.deployed_from]]
            return 0, json.dumps(plugins)

        if arguments[:2] == ["daemon", "status"]:
            is_running = self.running_version is not None
            return 0, json.dumps(
                {"connectedDaemon": ("reachable" if is_running else "down"), "daemonVersion": self.running_version}
            )

        if arguments[:2] == ["daemon", "stop"]:
            self.steps.append("stop")
            self.running_version = None
            return 0, ""

        self.messages.append(Path(arguments[arguments.index("--prompt-file") + 1]).read_text(encoding="utf-8"))
        return 0, ""


class SwitchTests(unittest.TestCase):
    """Runs the whole switch against the stand-in."""

    def setUp(self) -> None:
        """Create the folders of an installation and the plan for it."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Folder that holds everything a test creates.
        self.root = Path(temporary_directory.name).resolve()

        for directory in ("home", "run", "main", "tested"):
            (self.root / directory).mkdir()

        command_path = self.root / "application" / "resources" / "bin" / "paseo.cmd"
        command_path.parent.mkdir(parents=True)
        command_path.touch()
        (self.root / "tested" / "built.js").write_text("built", encoding="utf-8")

        # The plan each test starts from.
        self.plan = SwitchPlan(
            version="2.0.0",
            previous_version="1.0.0",
            application_directory=str(self.root / "application"),
            paseo_home=str(self.root / "home"),
            backup_directory=str(self.root / "run" / "paseo-home"),
            install_command=["new-installer"],
            restore_command=["old-installer"],
            start_command=["start"],
            repository=str(self.root / "main"),
            worktree=str(self.root / "tested"),
            tested_commit="tested-commit",
            built_files=["built.js"],
            python_command=["python"],
            agent_id="chat",
            state_path=str(self.root / "state.json"),
            cancel_path=str(self.root / "cancel.json"),
            idle_seconds=0,
            deadline_seconds=60,
            environment={"REHEARSAL": "1"},
        )

        # Stand-in for the programs.
        self.computer = FakeComputer(self.plan)

    def run_switch(self, plan: SwitchPlan | None = None) -> str:
        """Run the switch with the stand-in and without waiting."""
        switch = PaseoSwitch(plan or self.plan)
        # Time passes only when the switch sleeps, so that its limits are reached at once.
        clock = mock.Mock(now=0.0)
        clock.monotonic.side_effect = lambda: clock.now
        clock.sleep.side_effect = lambda seconds: setattr(clock, "now", clock.now + seconds)
        with (
            mock.patch.object(switch, "_execute", self.computer.execute),
            mock.patch.object(switch_paseo.subprocess, "Popen", self.computer.start),
            mock.patch.object(switch_paseo, "time", clock),
            self.assertLogs("switch_paseo"),
        ):
            switch_paseo._LOGGER.info("started by a test")
            return switch.run()

    def phase(self) -> dict[str, Any]:
        """Return the state file the switch left."""
        return json.loads((self.root / "state.json").read_text(encoding="utf-8"))

    def test_successful_switch_runs_every_step_in_order(self) -> None:
        """The home folder is copied before the installer runs, and the merge comes last."""
        self.assertEqual(self.run_switch(), "done")
        self.assertEqual(self.computer.steps, ["stop", "copy", "install", "start", "deploy tested", "merge"])
        self.assertEqual((self.root / "main" / "built.js").read_text(encoding="utf-8"), "built")
        self.assertEqual(self.phase()["phase"], "done")
        self.assertIn("v2.0.0 に更新しました", self.computer.messages[0])

    def test_switch_waits_for_working_chats(self) -> None:
        """Neither a running chat nor one with background work is interrupted."""
        running = [{"id": "a", "status": "running"}]
        in_background = [{"id": "a", "status": "idle", "backgroundWork": {"count": 1}}]
        idle = [{"id": "a", "status": "idle", "backgroundWork": None}]
        self.computer.chat_listings = [running, in_background, idle, idle]
        self.assertEqual(self.run_switch(), "done")
        self.assertEqual(len(self.computer.chat_listings), 1)

    def test_chat_that_starts_at_the_last_moment_is_waited_for(self) -> None:
        """Work that begins between the wait and the stop leads back to waiting, not to a stop."""
        idle = [{"id": "a", "status": "idle"}]
        running = [{"id": "a", "status": "running"}]
        self.computer.chat_listings = [idle, running, idle, idle]
        self.assertEqual(self.run_switch(), "done")
        self.assertEqual(self.computer.steps.count("stop"), 1)
        self.assertEqual(len(self.computer.chat_listings), 1)

    def test_endless_work_gives_up_without_touching_paseo(self) -> None:
        """The deadline ends the wait and nothing was stopped."""
        self.computer.chat_listings = [[{"id": "a", "status": "running"}]]
        self.assertEqual(self.run_switch(), "failed")
        self.assertEqual(self.computer.steps, [])
        self.assertIn("触れていません", self.computer.messages[0])

    def test_cancelled_wait_touches_nothing(self) -> None:
        """A cancel request ends the wait."""
        (self.root / "cancel.json").touch()
        self.assertEqual(self.run_switch(), "cancelled")
        self.assertEqual(self.computer.steps, [])

    def test_moved_main_checkout_is_refused(self) -> None:
        """A main checkout with commits of its own stops the switch before Paseo is stopped."""
        self.computer.has_diverged = True
        self.assertEqual(self.run_switch(), "failed")
        self.assertEqual(self.computer.steps, [])

    def test_failed_copy_starts_the_untouched_version_again(self) -> None:
        """Without a complete copy nothing is installed and nothing is put back."""
        self.computer.failing_steps = {"copy"}
        self.assertEqual(self.run_switch(), "failed")
        self.assertEqual(self.computer.steps, ["stop", "copy", "stop", "start"])
        self.assertEqual(self.computer.running_version, "1.0.0")

    def test_every_later_failure_restores_the_old_version(self) -> None:
        """A failed installer, start, deploy or plugin leads back to the old home folder and version."""
        for failing_step in ("install", "start", "deploy tested", "plugin"):
            with self.subTest(failing_step):
                self.setUp()
                if failing_step == "plugin":
                    self.computer.plugins[self.plan.worktree] = {"one"}
                else:
                    self.computer.failing_steps = {failing_step}

                self.assertEqual(self.run_switch(), "failed")
                self.assertEqual(
                    self.computer.steps[-5:], ["stop", "copy", "restore", "start", "deploy main"],
                )
                self.assertEqual(self.computer.running_version, "1.0.0")
                self.assertNotIn("merge", self.computer.steps)
                self.assertEqual(len(list(self.root.glob("home.failed-*"))), 1)
                self.assertIn("v1.0.0 に戻しました", self.computer.messages[0])

    def test_failed_restoration_is_reported_as_such(self) -> None:
        """When the old version does not come back either, the state says so."""
        self.computer.failing_steps = {"install", "restore"}
        self.assertEqual(self.run_switch(), "failed")
        self.assertIn("not fully restored", self.phase()["message"])

    def test_failed_merge_keeps_the_new_version(self) -> None:
        """The new version runs by then, so the problem is only reported."""
        self.computer.failing_steps = {"merge"}
        self.assertEqual(self.run_switch(), "done")
        self.assertEqual(self.computer.running_version, "2.0.0")
        self.assertIn("was not merged", self.phase()["message"])


class PlanTests(unittest.TestCase):
    """Reading the plan and the output of commands."""

    def test_plan_with_a_missing_or_unknown_field_is_refused(self) -> None:
        """A plan written by another version of the tool is not half understood."""
        with tempfile.TemporaryDirectory() as directory:
            plan_path = Path(directory) / "plan.json"
            plan_path.write_text('{"version": "1.0.0"}', encoding="utf-8")
            with self.assertRaises(SwitchError):
                load_plan(plan_path)

    def test_json_after_notices_is_found(self) -> None:
        """Paseo prints notices in front of its JSON."""
        self.assertEqual(parse_json('A notice\n[\n  {"id": 1}\n]\n'), [{"id": 1}])
        self.assertIsNone(parse_json("no JSON"))

    def test_unknown_chat_states_count_as_working(self) -> None:
        """A state this version does not know is not taken for rest."""
        chats = [{"id": "a", "status": "initializing"}, {"id": "b", "status": "closed"}]
        self.assertEqual(working_chats(chats), ["a"])


if __name__ == "__main__":
    unittest.main()
