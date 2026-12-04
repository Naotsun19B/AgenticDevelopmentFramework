"""Tests of the delegation script. They run without any harness, external worker or peer pack.

The script reaches the peer pack only through the framework's launcher. These
tests point the launcher variable at a fake launcher in a temporary directory:
it records the arguments and standard input of every call, and answers as each
test tells it. Choosing the worker is the peer pack's work and is tested there;
these tests check the wrapper around it.

Run from the repository root:

    python -m unittest discover -s plugins/workflow/tests
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# The script under test, beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "delegation.py"

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Arguments with which the script asks the launcher whether the peer pack is installed.
LOCATE_ARGUMENTS: Final = ["--locate", "peer", "scripts/peer.py"]

# First arguments of every call the script makes to the peer pack's script.
PEER_SCRIPT_ARGUMENTS: Final = ["peer", "scripts/peer.py"]

# Areas of work, in the order the script handles them.
AREAS: Final = ("build", "test", "fix")

# Seconds one run of the script may take.
RUN_TIMEOUT_SECONDS: Final = 120

# The peer pack's entry script in this repository, which the end-to-end tests run.
PEER_SCRIPT_PATH: Final = Path(__file__).resolve().parents[2] / "peer" / "scripts" / "peer.py"

# Variable that moves the user data area, where the peer pack keeps its settings.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Source of a launcher that runs the real peer pack: "--locate" always finds it,
# and "peer scripts/peer.py <arguments>" runs it with the same streams.
PEER_PACK_LAUNCHER_SOURCE: Final = '''
"""A stand-in for the framework's launcher that runs the peer pack of the repository."""

from __future__ import annotations

import subprocess
import sys

# The peer pack's entry script.
PEER_SCRIPT = "{peer_script}"


def main(arguments: list[str]) -> int:
    """Answer "--locate", or run the peer pack's script with the arguments after the pack and script names."""
    if arguments[:1] == ["--locate"]:
        print(PEER_SCRIPT)
        return 0

    return subprocess.run([sys.executable, PEER_SCRIPT, *arguments[2:]], check=False).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
'''

# Source of the fake launcher. It answers from "answers.json" beside it, keyed by
# "--locate" or by the subcommand of the peer pack's script, and appends every
# call to "calls.jsonl". It reads standard input only for "run" and "set-routing".
FAKE_LAUNCHER_SOURCE: Final = '''
"""A stand-in for the framework's launcher that records its calls and answers as it is told."""

from __future__ import annotations

import json
import sys
from pathlib import Path

# Directory of this fake launcher, which also holds its answers and its record of calls.
DIRECTORY = Path(__file__).resolve().parent


def main(arguments: list[str]) -> int:
    """Record one call and answer it from the answers file."""
    answers = json.loads((DIRECTORY / "answers.json").read_text(encoding="utf-8"))
    is_locate = (arguments[:1] == ["--locate"])
    answer_key = ("--locate" if is_locate else (arguments[2] if len(arguments) > 2 else ""))
    standard_input = (sys.stdin.buffer.read().decode("utf-8") if answer_key in ("run", "set-routing") else "")
    with (DIRECTORY / "calls.jsonl").open("a", encoding="utf-8") as record_file:
        record_file.write(json.dumps({"arguments": arguments, "input": standard_input}) + "\\n")

    answer = answers.get(answer_key, {})
    sys.stdout.buffer.write(answer.get("stdout", "").encode("utf-8"))
    sys.stdout.buffer.flush()
    sys.stderr.buffer.write(answer.get("stderr", "").encode("utf-8"))
    sys.stderr.buffer.flush()
    return int(answer.get("exit", 0))


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
'''


class WrapperTestCase(unittest.TestCase):
    """Runs the script as its own process, against a fake launcher in a temporary directory."""

    def setUp(self) -> None:
        """Write the fake launcher, which by default reports the peer pack as installed."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds the fake launcher, its answers and its record of calls.
        self.launcher_directory = Path(temporary_directory.name)

        # Path of the fake launcher.
        self.launcher_path = self.launcher_directory / "adf_launch.py"

        self.launcher_path.write_text(FAKE_LAUNCHER_SOURCE, encoding="utf-8")
        self.answer({})

    def answer(self, answers: dict[str, dict[str, object]], is_peer_installed: bool = True) -> None:
        """Tell the fake launcher how to answer each subcommand, and whether the peer pack is installed."""
        locate_answer = (
            {"stdout": "/packs/peer/scripts/peer.py\n", "exit": 0}
            if is_peer_installed
            else {"exit": 1}
        )
        all_answers = {"--locate": locate_answer, **answers}
        (self.launcher_directory / "answers.json").write_text(json.dumps(all_answers), encoding="utf-8")

    def run_script(
        self,
        arguments: list[str],
        standard_input: str = "",
        has_launcher: bool = True,
    ) -> subprocess.CompletedProcess[bytes]:
        """Run the script with the given arguments and standard input, and return the finished process."""
        environment = {name: value for name, value in os.environ.items() if name != LAUNCHER_VARIABLE}
        if has_launcher:
            environment[LAUNCHER_VARIABLE] = str(self.launcher_path)

        return subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *arguments],
            input=standard_input.encode("utf-8"),
            capture_output=True,
            env=environment,
            timeout=RUN_TIMEOUT_SECONDS,
            check=False,
        )

    def recorded_calls(self) -> list[dict[str, object]]:
        """Return every call the fake launcher received, in order."""
        record_path = self.launcher_directory / "calls.jsonl"
        if not record_path.is_file():
            return []

        return [json.loads(line) for line in record_path.read_text(encoding="utf-8").splitlines() if line]

    def peer_calls(self) -> list[list[str]]:
        """Return the arguments of every call to the peer pack's script, without the pack and script names."""
        peer_arguments: list[list[str]] = []
        for call in self.recorded_calls():
            arguments = call["arguments"]
            if arguments == LOCATE_ARGUMENTS:
                continue

            self.assertEqual(arguments[:2], PEER_SCRIPT_ARGUMENTS)
            peer_arguments.append(arguments[2:])

        return peer_arguments


class WorkerTests(WrapperTestCase):
    """The answer of "worker", read from the peer pack's choice for the use of the area."""

    def test_external_answer_is_kept(self) -> None:
        """An external worker chosen by the peer pack is named as it is, from a writing choice for the area."""
        self.answer({"choose": {"stdout": "external codex\n"}})
        finished_process = self.run_script(["worker", "build", "--host", "claude"])
        self.assertEqual((finished_process.returncode, finished_process.stdout.decode().strip()), (0, "external codex"))
        self.assertEqual(
            self.peer_calls(),
            [["choose", "--use", "workflow-build", "--mode", "write", "--host", "claude"]],
        )

    def test_no_peer_becomes_self_with_the_same_reason_in_every_area(self) -> None:
        """The peer pack's reason for choosing nobody is passed on, and every area asks for its own use."""
        self.answer({"choose": {"stdout": "none (the use 'workflow-test' is off)\n"}})
        for area in AREAS:
            with self.subTest(area=area):
                finished_process = self.run_script(["worker", area, "--host", "claude"])
                self.assertEqual(
                    (finished_process.returncode, finished_process.stdout.decode().strip()),
                    (0, "self (the use 'workflow-test' is off)"),
                )

        self.assertEqual(
            [peer_arguments[2] for peer_arguments in self.peer_calls()],
            [f"workflow-{area}" for area in AREAS],
        )

    def test_missing_peer_pack_keeps_the_work(self) -> None:
        """Without the peer pack the asking session does the work, and nothing else is called."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["worker", "fix", "--host", "claude"])
        self.assertEqual(
            (finished_process.returncode, finished_process.stdout.decode().strip()),
            (0, "self (the peer pack is not installed)"),
        )
        self.assertEqual(self.peer_calls(), [])

    def test_missing_launcher_keeps_the_work(self) -> None:
        """A script started without the launcher cannot reach the peer pack, and keeps the work."""
        finished_process = self.run_script(["worker", "build", "--host", "claude"], has_launcher=False)
        self.assertEqual(finished_process.returncode, 0)
        self.assertTrue(finished_process.stdout.decode().startswith("self ("))
        self.assertEqual(self.recorded_calls(), [])

    def test_failed_or_unusable_answer_keeps_the_work(self) -> None:
        """A peer pack that fails or answers something unknown never stops a round."""
        for choose_answer in ({"exit": 1, "stderr": "Traceback\n"}, {"stdout": "maybe\n"}, {"stdout": ""}):
            with self.subTest(choose_answer=choose_answer):
                self.answer({"choose": choose_answer})
                finished_process = self.run_script(["worker", "build", "--host", "claude"])
                self.assertEqual(finished_process.returncode, 0)
                self.assertTrue(finished_process.stdout.decode().startswith("self ("))


class RunTests(WrapperTestCase):
    """The "run" command, which hands everything to the peer pack."""

    def test_streams_arguments_and_exit_code_are_passed_through(self) -> None:
        """The work packet and the scopes reach the peer pack, and its output and exit code come back unchanged."""
        peer_output = (
            "peer: codex (write, exit 5)\n"
            "log: /records/run-1\n"
            "--- last message ---\n"
            "修正しました。\n"
            "--- changes ---\n"
            "changed: 1 file(s)\n"
            "  M src/main.py (+1/-1)\n"
        )
        self.answer({"run": {"stdout": peer_output, "stderr": "progress\n", "exit": 5}})
        work_packet = "## Goal\nビルドを通す。\n## Scope\nsrc/main.py\n"
        finished_process = self.run_script(
            [
                "run",
                "fix",
                "--host",
                "claude",
                "--project-root",
                "/work/project",
                "--scope",
                "src/main.py",
                "--scope",
                "tests",
            ],
            standard_input=work_packet,
        )

        self.assertEqual(finished_process.returncode, 5)
        self.assertEqual(finished_process.stdout.decode("utf-8"), peer_output)
        self.assertIn("progress", finished_process.stderr.decode("utf-8"))
        self.assertEqual(
            self.peer_calls(),
            [
                [
                    "run",
                    "--use",
                    "workflow-fix",
                    "--mode",
                    "write",
                    "--host",
                    "claude",
                    "--project-root",
                    "/work/project",
                    "--scope",
                    "src/main.py",
                    "--scope",
                    "tests",
                ],
            ],
        )
        self.assertEqual(self.recorded_calls()[-1]["input"], work_packet)

    def test_run_without_scope_passes_none(self) -> None:
        """Without scopes the peer pack is not told about any."""
        self.run_script(["run", "test", "--host", "claude", "--project-root", "/work/project"])
        request_arguments = ["--use", "workflow-test", "--mode", "write", "--host", "claude"]
        self.assertEqual(self.peer_calls(), [["run", *request_arguments, "--project-root", "/work/project"]])

    def test_refusal_of_the_peer_pack_is_passed_through(self) -> None:
        """When the peer pack has nobody to run, or another work request runs, its exit code is the script's."""
        for exit_code in (2, 3):
            with self.subTest(exit_code=exit_code):
                self.answer({"run": {"stderr": "error: refused\n", "exit": exit_code}})
                finished_process = self.run_script(["run", "build", "--host", "claude", "--project-root", "."])
                self.assertEqual(finished_process.returncode, exit_code)
                self.assertIn("error: refused", finished_process.stderr.decode())

    def test_run_without_the_peer_pack_is_refused(self) -> None:
        """Running is an error when no peer pack can run the worker."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["run", "build", "--host", "claude", "--project-root", "."])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("error: no external worker to run", finished_process.stderr.decode())
        self.assertEqual(self.peer_calls(), [])


class SettingTests(WrapperTestCase):
    """The "status", "set", "enable" and "disable" commands."""

    def test_status_lists_every_area_and_the_peer_pack_status(self) -> None:
        """The status shows each area with its use, followed by the peer pack's status."""
        self.answer({"status": {"stdout": "use      : workflow-build -> codex (on)\n"}})
        finished_process = self.run_script(["status"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        for area in AREAS:
            self.assertIn(f"area     : {area} (use 'workflow-{area}' of the peer pack;", output_text)

        self.assertIn("use      : workflow-build -> codex (on)", output_text)
        self.assertEqual(self.peer_calls(), [["status"]])

    def test_status_without_the_peer_pack_keeps_all_work(self) -> None:
        """Without the peer pack the status still lists the areas and says that nothing is handed over."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["status"])
        self.assertEqual(finished_process.returncode, 0)
        self.assertIn("area     : build", finished_process.stdout.decode())
        self.assertIn("the peer pack is not installed", finished_process.stdout.decode())

    def answer_routing(self, overrides_by_use: dict[str, dict[str, object]], choose_text: str) -> None:
        """Answer "routing" and "set-routing" with the areas' uses and their overrides, and "choose" as given."""
        routing_text = json.dumps(
            {
                "harnesses": ["claude", "codex"],
                "uses": [
                    {"name": f"workflow-{area}", "byHarness": overrides_by_use.get(f"workflow-{area}", {})}
                    for area in AREAS
                ],
            },
        )
        self.answer(
            {
                "routing": {"stdout": routing_text},
                "set-routing": {"stdout": routing_text},
                "choose": {"stdout": choose_text},
            },
        )

    def sent_changes(self) -> list[dict[str, object]]:
        """Return the changes the script sent to "set-routing"."""
        routing_calls = [call for call in self.recorded_calls() if call["arguments"][2:3] == ["set-routing"]]
        self.assertEqual(len(routing_calls), 1)
        return json.loads(routing_calls[0]["input"])["changes"]

    def test_set_without_overrides_changes_the_uses_only(self) -> None:
        """Without overrides, one write names the worker for every area, then each area and harness is checked."""
        self.answer_routing({}, "external codex\n")
        finished_process = self.run_script(["set", "codex"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertEqual(self.sent_changes(), [{"use": f"workflow-{area}", "peer": ["codex"]} for area in AREAS])
        self.assertEqual(
            self.peer_calls(),
            [
                ["routing"],
                ["set-routing"],
                ["status"],
                *(
                    ["choose", "--use", f"workflow-{area}", "--mode", "write", "--host", harness]
                    for area in AREAS
                    for harness in ("claude", "codex")
                ),
            ],
        )
        self.assertIn("effective: fix asked from claude -> external codex", output_text)
        self.assertNotIn("removed", output_text)
        self.assertNotIn("warning", output_text)

    def test_set_removes_the_peer_each_harness_names_for_itself(self) -> None:
        """The peer of every override goes in the same write; an override without a peer is left alone."""
        self.answer_routing(
            {
                "workflow-fix": {"claude": {"peer": ["codex"], "allowSameHarness": None}},
                "workflow-test": {"codex": {"peer": None, "allowSameHarness": True}},
            },
            "none (no peer is set for 'workflow-fix')\n",
        )
        finished_process = self.run_script(["set", "self"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertEqual(
            self.sent_changes(),
            [
                *({"use": f"workflow-{area}", "peer": []} for area in AREAS),
                {"use": "workflow-fix", "harness": "claude", "peer": None},
            ],
        )
        self.assertIn("removed  : the peer 'workflow-fix' asked from claude named for itself (codex)", output_text)
        self.assertNotIn("warning", output_text)

    def test_set_warns_when_another_worker_still_takes_an_area(self) -> None:
        """An area still handed to another external worker is named, and the exit code is 1."""
        for worker, choose_text in (("self", "external codex\n"), ("codex", "external claude\n")):
            with self.subTest(worker=worker):
                self.answer_routing({}, choose_text)
                finished_process = self.run_script(["set", worker])
                self.assertEqual(finished_process.returncode, 1)
                self.assertIn("warning  : build from claude, build from codex,", finished_process.stdout.decode())


    def test_areas_are_switched_one_by_one(self) -> None:
        """Enabling and disabling switch only the named areas, in one call to the peer pack."""
        self.assertEqual(self.run_script(["disable", "test", "fix", "test"]).returncode, 0)
        self.assertEqual(self.run_script(["enable", "test"]).returncode, 0)
        self.assertEqual(
            self.peer_calls(),
            [["disable", "workflow-test", "workflow-fix"], ["status"], ["enable", "workflow-test"], ["status"]],
        )

    def test_refused_setting_is_passed_through(self) -> None:
        """A change the peer pack refuses ends with exit code 2 and its message, and nothing else is asked."""
        self.answer(
            {
                "routing": {"stdout": json.dumps({"harnesses": [], "uses": []})},
                "set-routing": {"stderr": "error: unknown peer 'nobody'; nothing was written\n", "exit": 2},
            },
        )
        finished_process = self.run_script(["set", "nobody"])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("unknown peer 'nobody'", finished_process.stderr.decode())
        self.assertEqual(self.peer_calls(), [["routing"], ["set-routing"]])

    def test_changes_without_the_peer_pack_fail(self) -> None:
        """There is nothing to store a choice in without the peer pack."""
        self.answer({}, is_peer_installed=False)
        for arguments in (["set", "codex"], ["disable", "test"]):
            with self.subTest(arguments=arguments):
                finished_process = self.run_script(arguments)
                self.assertEqual(finished_process.returncode, 2)
                self.assertIn("the peer pack is not installed", finished_process.stderr.decode())


class PeerPackSettingTests(unittest.TestCase):
    """"set" followed by "worker", end to end through the peer pack of this repository.

    A launcher in a temporary directory runs the real peer.py, whose settings
    live in a temporary user data area. Both peers start this Python, so they
    are found on every machine.
    """

    def setUp(self) -> None:
        """Write the launcher and an empty user data area."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds the launcher and the user data area.
        self.work_directory = Path(temporary_directory.name)

        # Path of the launcher that runs the real peer pack.
        self.launcher_path = self.work_directory / "adf_launch.py"

        # Settings file of the peer pack in the temporary user data area.
        self.settings_path = self.work_directory / "adf" / "config" / "peer.json"

        self.launcher_path.write_text(
            PEER_PACK_LAUNCHER_SOURCE.replace("{peer_script}", PEER_SCRIPT_PATH.as_posix()),
            encoding="utf-8",
        )

    def write_uses(self, uses: dict[str, object]) -> None:
        """Write settings with the peers "claude" and "codex" and the given uses."""
        peers = {
            harness: {"harness": harness, "command": [sys.executable], "writeArguments": ["-c", "pass"]}
            for harness in ("claude", "codex")
        }
        self.settings_path.parent.mkdir(parents=True, exist_ok=True)
        self.settings_path.write_text(json.dumps({"peers": peers, "uses": uses}), encoding="utf-8")

    def stored_uses(self) -> dict[str, object]:
        """Return the uses as the settings file holds them."""
        return json.loads(self.settings_path.read_text(encoding="utf-8"))["uses"]

    def run_script(self, arguments: list[str]) -> subprocess.CompletedProcess[bytes]:
        """Run the script with the launcher and the temporary user data area."""
        environment = {
            **os.environ,
            LAUNCHER_VARIABLE: str(self.launcher_path),
            USER_DATA_VARIABLE: str(self.work_directory / "adf"),
        }
        return subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *arguments],
            stdin=subprocess.DEVNULL,
            capture_output=True,
            env=environment,
            timeout=RUN_TIMEOUT_SECONDS,
            check=False,
        )

    def workers(self) -> dict[tuple[str, str], str]:
        """Return the answer of "worker" for each area from each harness."""
        answers: dict[tuple[str, str], str] = {}
        for area in AREAS:
            for harness in ("claude", "codex"):
                finished_process = self.run_script(["worker", area, "--host", harness])
                self.assertEqual(finished_process.returncode, 0)
                answers[(area, harness)] = finished_process.stdout.decode("utf-8").strip()

        return answers

    def set_worker(self, worker: str) -> str:
        """Run "set", require it to succeed, and return what it printed."""
        finished_process = self.run_script(["set", worker])
        self.assertEqual(
            finished_process.returncode,
            0,
            finished_process.stdout.decode("utf-8") + finished_process.stderr.decode("utf-8"),
        )
        return finished_process.stdout.decode("utf-8")

    def test_set_without_overrides(self) -> None:
        """Without overrides, every area goes to the chosen worker from each harness that is not the worker."""
        self.write_uses({})
        self.set_worker("codex")
        self.assertEqual(
            self.workers(),
            {
                (area, harness): (
                    "external codex"
                    if harness == "claude"
                    else "self (codex is the harness that is asking)"
                )
                for area in AREAS
                for harness in ("claude", "codex")
            },
        )

        self.set_worker("self")
        self.assertEqual(
            self.workers(),
            {
                (area, harness): f"self (no peer is set for 'workflow-{area}')"
                for area in AREAS
                for harness in ("claude", "codex")
            },
        )

    def test_self_replaces_the_worker_a_harness_names_for_itself(self) -> None:
        """The asking session keeps an area whose override named a worker, and the override's permission stays."""
        self.write_uses(
            {
                "workflow-fix": {
                    "peer": "codex",
                    "byHarness": {"claude": {"peer": "codex", "allowSameHarness": False}},
                },
            },
        )
        output_text = self.set_worker("self")
        self.assertEqual(self.workers()[("fix", "claude")], "self (no peer is set for 'workflow-fix')")
        self.assertEqual(
            self.stored_uses()["workflow-fix"],
            {"peer": None, "byHarness": {"claude": {"allowSameHarness": False}}},
        )
        self.assertIn("asked from claude named for itself (codex)", output_text)
        self.assertNotIn("warning", output_text)

    def test_switches_of_the_areas_survive_a_change_of_worker(self) -> None:
        """Keeping all work for a while and choosing a worker again leaves the switches of the areas alone."""
        self.write_uses({})
        self.set_worker("codex")
        self.assertEqual(self.run_script(["disable", "fix"]).returncode, 0)
        self.set_worker("self")
        self.set_worker("codex")
        self.assertEqual(
            {area_use: use_values.get("enabled") for area_use, use_values in self.stored_uses().items()},
            {"workflow-build": None, "workflow-test": None, "workflow-fix": False},
        )
        self.assertEqual(self.workers()[("fix", "claude")], "self (the use 'workflow-fix' is off)")
        self.assertEqual(self.workers()[("build", "claude")], "external codex")


if __name__ == "__main__":
    unittest.main()
