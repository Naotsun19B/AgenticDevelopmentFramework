"""Tests of the second-opinion script. They run without any harness, external reviewer or peer pack.

The script reaches the peer pack only through the framework's launcher. These
tests point the launcher variable at a fake launcher in a temporary directory:
it records the arguments and standard input of every call, and answers as each
test tells it. Choosing the reviewer is the peer pack's work and is tested
there; these tests check the wrapper around it.

Run from the repository root:

    python -m unittest discover -s plugins/code-review/tests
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
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "second_opinion.py"

# Variable in which the launcher tells a script where the launcher is.
LAUNCHER_VARIABLE: Final = "ADF_LAUNCHER"

# Arguments with which the script asks the launcher whether the peer pack is installed.
LOCATE_ARGUMENTS: Final = ["--locate", "peer", "scripts/peer.py"]

# First arguments of every call the script makes to the peer pack's script.
PEER_SCRIPT_ARGUMENTS: Final = ["peer", "scripts/peer.py"]

# Seconds one run of the script may take.
RUN_TIMEOUT_SECONDS: Final = 120

# Source of the fake launcher. It answers from "answers.json" beside it, keyed by
# "--locate" or by the subcommand of the peer pack's script, and appends every
# call to "calls.jsonl". It reads standard input only for "run".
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
    standard_input = (sys.stdin.buffer.read().decode("utf-8") if answer_key == "run" else "")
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
        locate_answer = ({"stdout": "/packs/peer/scripts/peer.py\n", "exit": 0} if is_peer_installed else {"exit": 1})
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


class ProviderTests(WrapperTestCase):
    """The answer of "provider", read from the peer pack's choice for the use "opinion"."""

    def test_external_answer_is_kept(self) -> None:
        """An external reviewer chosen by the peer pack is named as it is, from a read-only choice."""
        self.answer({"choose": {"stdout": "external codex\n"}})
        finished_process = self.run_script(["provider", "--host", "claude"])
        self.assertEqual((finished_process.returncode, finished_process.stdout.decode().strip()), (0, "external codex"))
        self.assertEqual(
            self.peer_calls(),
            [["choose", "--use", "opinion", "--mode", "read", "--host", "claude"]],
        )

    def test_no_peer_becomes_the_role_with_the_same_reason(self) -> None:
        """The peer pack's reason for choosing nobody is passed on under the role."""
        self.answer({"choose": {"stdout": "none (codex is the harness that is asking)\n"}})
        finished_process = self.run_script(["provider", "--host", "codex"])
        self.assertEqual(
            (finished_process.returncode, finished_process.stdout.decode().strip()),
            (0, "role (codex is the harness that is asking)"),
        )

    def test_missing_peer_pack_means_the_role(self) -> None:
        """Without the peer pack the role gives the second opinion, and nothing else is called."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["provider", "--host", "claude"])
        self.assertEqual(
            (finished_process.returncode, finished_process.stdout.decode().strip()),
            (0, "role (the peer pack is not installed)"),
        )
        self.assertEqual(self.peer_calls(), [])

    def test_missing_launcher_means_the_role(self) -> None:
        """A script started without the launcher cannot reach the peer pack, and the role is used."""
        finished_process = self.run_script(["provider", "--host", "claude"], has_launcher=False)
        self.assertEqual(finished_process.returncode, 0)
        self.assertTrue(finished_process.stdout.decode().startswith("role ("))
        self.assertEqual(self.recorded_calls(), [])

    def test_failed_or_unusable_answer_means_the_role(self) -> None:
        """A peer pack that fails or answers something unknown never stops a review."""
        for choose_answer in ({"exit": 1, "stderr": "Traceback\n"}, {"stdout": "maybe\n"}, {"stdout": ""}):
            with self.subTest(choose_answer=choose_answer):
                self.answer({"choose": choose_answer})
                finished_process = self.run_script(["provider", "--host", "claude"])
                self.assertEqual(finished_process.returncode, 0)
                self.assertTrue(finished_process.stdout.decode().startswith("role ("))


class RunTests(WrapperTestCase):
    """The "run" command, which hands everything to the peer pack."""

    def test_streams_arguments_and_exit_code_are_passed_through(self) -> None:
        """The prompt reaches the peer pack unchanged, and its output and exit code come back unchanged."""
        peer_output = (
            "peer: codex (read, exit 5)\n"
            "log: /records/run-1\n"
            "--- last message ---\n"
            "指摘: なし\n"
        )
        self.answer({"run": {"stdout": peer_output, "stderr": "progress\n", "exit": 5}})
        prompt_text = "以下のコードをレビューしてください。\n対象ファイル: src/main.py\n"
        finished_process = self.run_script(
            ["run", "--host", "claude", "--project-root", "/work/project"],
            standard_input=prompt_text,
        )

        self.assertEqual(finished_process.returncode, 5)
        self.assertEqual(finished_process.stdout.decode("utf-8"), peer_output)
        self.assertIn("progress", finished_process.stderr.decode("utf-8"))
        self.assertEqual(
            self.peer_calls(),
            [["run", "--use", "opinion", "--mode", "read", "--host", "claude", "--project-root", "/work/project"]],
        )
        self.assertEqual(self.recorded_calls()[-1]["input"], prompt_text)

    def test_refusal_of_the_peer_pack_is_passed_through(self) -> None:
        """When the peer pack has nobody to run, its exit code is the script's."""
        self.answer({"run": {"stderr": "error: no peer to run: the use 'opinion' is off\n", "exit": 2}})
        finished_process = self.run_script(["run", "--host", "claude", "--project-root", "."])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("no peer to run", finished_process.stderr.decode())

    def test_run_without_the_peer_pack_is_refused(self) -> None:
        """Running is an error when no peer pack can run the reviewer."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["run", "--host", "claude", "--project-root", "."])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn(
            "error: no external reviewer to run: the peer pack is not installed",
            finished_process.stderr.decode(),
        )
        self.assertEqual(self.peer_calls(), [])


class SettingTests(WrapperTestCase):
    """The "status" and "set" commands."""

    def test_status_shows_the_peer_pack_status(self) -> None:
        """The status names the use behind the second opinion and passes the peer pack's status on."""
        self.answer({"status": {"stdout": "settings : /data/config/peer.json\nuse      : opinion -> codex\n"}})
        finished_process = self.run_script(["status"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertIn("the use 'opinion' of the peer pack", output_text)
        self.assertIn("use      : opinion -> codex", output_text)
        self.assertEqual(self.peer_calls(), [["status"]])

    def test_status_without_the_peer_pack_names_the_role(self) -> None:
        """Without the peer pack the status says so and names the role that gives the second opinion."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["status"])
        self.assertEqual(finished_process.returncode, 0)
        self.assertIn("the peer pack is not installed", finished_process.stdout.decode())
        self.assertIn("adversarial-critic", finished_process.stdout.decode())

    def test_set_chooses_the_peer_of_the_use(self) -> None:
        """Setting a reviewer names it as the peer of the use, and the role removes the peer."""
        self.assertEqual(self.run_script(["set", "codex"]).returncode, 0)
        self.assertEqual(self.run_script(["set", "role"]).returncode, 0)
        self.assertEqual(
            self.peer_calls(),
            [["use", "opinion", "codex"], ["status"], ["use", "opinion", "none"], ["status"]],
        )

    def test_refused_setting_is_passed_through(self) -> None:
        """A name the peer pack refuses ends with its exit code and its message."""
        self.answer({"use": {"stdout": "unknown peer 'nobody'\n", "exit": 2}})
        finished_process = self.run_script(["set", "nobody"])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("unknown peer 'nobody'", finished_process.stdout.decode())
        self.assertEqual(self.peer_calls(), [["use", "opinion", "nobody"]])

    def test_set_without_the_peer_pack_fails(self) -> None:
        """There is nothing to store the choice in without the peer pack."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["set", "codex"])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("the peer pack is not installed", finished_process.stderr.decode())


if __name__ == "__main__":
    unittest.main()
