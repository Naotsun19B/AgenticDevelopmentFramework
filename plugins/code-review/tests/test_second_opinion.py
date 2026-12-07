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
    """The answer of "provider", read from the peer pack's choice for the use "opinion-code-review"."""

    def test_external_answer_is_kept(self) -> None:
        """An external reviewer chosen by the peer pack is named as it is, from a read-only choice."""
        self.answer({"choose": {"stdout": "external codex\n"}})
        finished_process = self.run_script(["provider", "--host", "claude"])
        self.assertEqual((finished_process.returncode, finished_process.stdout.decode().strip()), (0, "external codex"))
        self.assertEqual(
            self.peer_calls(),
            [["choose", "--use", "opinion-code-review", "--mode", "read", "--host", "claude"]],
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
            [["run", "--use", "opinion-code-review", "--mode", "read", "--host", "claude", "--project-root", "/work/project"]],
        )
        self.assertEqual(self.recorded_calls()[-1]["input"], prompt_text)

    def test_refusal_of_the_peer_pack_is_passed_through(self) -> None:
        """When the peer pack has nobody to run, its exit code is the script's."""
        self.answer({"run": {"stderr": "error: no peer to run: the use 'opinion-code-review' is off\n", "exit": 2}})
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
        self.assertIn("the use 'opinion-code-review' of the peer pack", output_text)
        self.assertIn("use      : opinion -> codex", output_text)
        self.assertEqual(self.peer_calls(), [["status"]])

    def test_status_without_the_peer_pack_names_the_role(self) -> None:
        """Without the peer pack the status says so and names the role that gives the second opinion."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["status"])
        self.assertEqual(finished_process.returncode, 0)
        self.assertIn("the peer pack is not installed", finished_process.stdout.decode())
        self.assertIn("adversarial-critic", finished_process.stdout.decode())

    def answer_routing(self, overrides: dict[str, object], choose_text: str) -> None:
        """Answer "routing" and "set-routing" with the use of reviews and its overrides, and "choose" as given."""
        routing_text = json.dumps(
            {"harnesses": ["claude", "codex"], "uses": [{"name": "opinion-code-review", "byHarness": overrides}]},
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

    def test_set_without_overrides_changes_the_use_only(self) -> None:
        """Without overrides, one write names the reviewer for the use, then each harness is checked."""
        self.answer_routing({}, "external codex\n")
        finished_process = self.run_script(["set", "codex"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertEqual(self.sent_changes(), [{"use": "opinion-code-review", "peer": ["codex"]}])
        self.assertEqual(
            self.peer_calls(),
            [
                ["routing"],
                ["set-routing"],
                ["status"],
                ["choose", "--use", "opinion-code-review", "--mode", "read", "--host", "claude"],
                ["choose", "--use", "opinion-code-review", "--mode", "read", "--host", "codex"],
            ],
        )
        self.assertIn("effective      : asked from claude -> external codex", output_text)
        self.assertNotIn("removed", output_text)
        self.assertNotIn("warning", output_text)

    def test_set_removes_the_peer_each_harness_names_for_itself(self) -> None:
        """The peer of every override goes in the same write; an override without a peer is left alone."""
        self.answer_routing(
            {
                "claude": {"peer": ["codex"], "allowSameHarness": False},
                "codex": {"peer": None, "allowSameHarness": True},
                "gemini": {"peer": [], "allowSameHarness": None},
            },
            "none (no peer is set for 'opinion-code-review')\n",
        )
        finished_process = self.run_script(["set", "role"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertEqual(
            self.sent_changes(),
            [
                {"use": "opinion-code-review", "peer": []},
                {"use": "opinion-code-review", "harness": "claude", "peer": None},
                {"use": "opinion-code-review", "harness": "gemini", "peer": None},
            ],
        )
        self.assertIn(
            "removed        : the peer 'opinion-code-review' asked from claude named for itself (codex)",
            output_text,
        )
        self.assertIn(
            "removed        : the peer 'opinion-code-review' asked from gemini named for itself (none)",
            output_text,
        )
        self.assertIn(
            "effective      : asked from claude -> role (no peer is set for 'opinion-code-review')",
            output_text,
        )

    def test_set_default_gives_the_peer_back_without_a_warning(self) -> None:
        """"default" sends a null peer for the use and each override, and no external answer is a failure."""
        self.answer_routing({"claude": {"peer": ["codex"], "allowSameHarness": None}}, "external claude\n")
        finished_process = self.run_script(["set", "default"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertEqual(
            self.sent_changes(),
            [
                {"use": "opinion-code-review", "peer": None},
                {"use": "opinion-code-review", "harness": "claude", "peer": None},
            ],
        )
        self.assertIn("effective      : asked from codex -> external claude", output_text)
        self.assertNotIn("warning", output_text)

    def test_set_warns_when_another_reviewer_still_answers(self) -> None:
        """A harness still answered by another external reviewer is named, and the exit code is 1."""
        for provider, choose_text in (("role", "external codex\n"), ("codex", "external claude\n")):
            with self.subTest(provider=provider):
                self.answer_routing({}, choose_text)
                finished_process = self.run_script(["set", provider])
                output_text = finished_process.stdout.decode()
                self.assertEqual(finished_process.returncode, 1)
                self.assertIn("warning        : the second opinion asked from claude, codex", output_text)

    def test_role_in_place_of_the_chosen_reviewer_is_not_a_failure(self) -> None:
        """The role answering for a reason of the peer pack is shown, without a warning."""
        self.answer_routing({}, "none (codex is the harness that is asking)\n")
        finished_process = self.run_script(["set", "codex"])
        output_text = finished_process.stdout.decode()
        self.assertEqual(finished_process.returncode, 0)
        self.assertIn("asked from codex -> role (codex is the harness that is asking)", output_text)
        self.assertNotIn("warning", output_text)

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

    def test_unreadable_routing_changes_nothing(self) -> None:
        """When the routing cannot be read, nothing is written."""
        self.answer({"routing": {"stdout": "not json"}})
        finished_process = self.run_script(["set", "codex"])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("did not print JSON", finished_process.stderr.decode())
        self.assertEqual(self.peer_calls(), [["routing"]])

    def test_set_without_the_peer_pack_fails(self) -> None:
        """There is nothing to store the choice in without the peer pack."""
        self.answer({}, is_peer_installed=False)
        finished_process = self.run_script(["set", "codex"])
        self.assertEqual(finished_process.returncode, 2)
        self.assertIn("the peer pack is not installed", finished_process.stderr.decode())


class PeerPackSettingTests(unittest.TestCase):
    """"set" followed by "provider", end to end through the peer pack of this repository.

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
            harness: {"harness": harness, "command": [sys.executable], "readArguments": ["-c", "pass"]}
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

    def providers(self) -> dict[str, str]:
        """Return the answer of "provider" from each harness."""
        answers: dict[str, str] = {}
        for harness in ("claude", "codex"):
            finished_process = self.run_script(["provider", "--host", harness])
            self.assertEqual(finished_process.returncode, 0)
            answers[harness] = finished_process.stdout.decode("utf-8").strip()

        return answers

    def set_provider(self, provider: str) -> str:
        """Run "set", require it to succeed, and return what it printed."""
        finished_process = self.run_script(["set", provider])
        self.assertEqual(
            finished_process.returncode,
            0,
            finished_process.stdout.decode("utf-8") + finished_process.stderr.decode("utf-8"),
        )
        return finished_process.stdout.decode("utf-8")

    def test_reviews_follow_the_general_second_opinion_until_set(self) -> None:
        """Without a setting of its own, a review asks whom "opinion" names; "set" changes reviews only."""
        self.write_uses({"opinion": {"peer": "codex"}})
        self.assertEqual(
            self.providers(),
            {"claude": "external codex", "codex": "role (codex is the harness that is asking)"},
        )

        self.set_provider("role")
        no_peer = "role (no peer is set for 'opinion-code-review')"
        self.assertEqual(self.providers(), {"claude": no_peer, "codex": no_peer})
        self.assertEqual(self.stored_uses(), {"opinion": {"peer": "codex"}, "opinion-code-review": {"peer": None}})

    def test_set_without_overrides(self) -> None:
        """Without overrides, each harness gets the chosen reviewer, or the role when it would ask itself."""
        self.write_uses({})
        self.set_provider("codex")
        self.assertEqual(
            self.providers(),
            {"claude": "external codex", "codex": "role (codex is the harness that is asking)"},
        )

        self.set_provider("role")
        no_peer = "role (no peer is set for 'opinion-code-review')"
        self.assertEqual(self.providers(), {"claude": no_peer, "codex": no_peer})

    def test_reviewer_wins_over_an_override_of_the_general_second_opinion(self) -> None:
        """A reviewer set for reviews applies even from a harness "opinion" sends nowhere, and "opinion" stays."""
        general_opinion = {"peer": None, "byHarness": {"claude": {"peer": None, "allowSameHarness": False}}}
        self.write_uses({"opinion": general_opinion})
        inherited_no_peer = "role (no peer is set for 'opinion-code-review' (inherited from 'opinion'))"
        self.assertEqual(self.providers(), {"claude": inherited_no_peer, "codex": inherited_no_peer})
        self.set_provider("codex")
        self.assertEqual(
            self.providers(),
            {"claude": "external codex", "codex": "role (codex is the harness that is asking)"},
        )
        self.assertEqual(self.stored_uses()["opinion"], general_opinion)

    def test_default_gives_reviews_back_to_the_general_second_opinion(self) -> None:
        """"default" removes the peers reviews name, keeping their permissions, so "opinion" answers again."""
        self.write_uses(
            {
                "opinion": {"peer": "claude"},
                "opinion-code-review": {
                    "peer": "codex",
                    "byHarness": {"codex": {"peer": "codex", "allowSameHarness": True}},
                },
            },
        )
        output_text = self.set_provider("default")
        self.assertEqual(
            self.providers(),
            {"claude": "role (claude is the harness that is asking)", "codex": "external claude"},
        )
        self.assertEqual(
            self.stored_uses()["opinion-code-review"],
            {"byHarness": {"codex": {"allowSameHarness": True}}},
        )
        self.assertNotIn("warning", output_text)

    def test_role_replaces_the_reviewer_a_harness_names_for_itself(self) -> None:
        """The role reaches a harness whose override named a reviewer, and its own permission stays."""
        self.write_uses(
            {
                "opinion-code-review": {
                    "peer": "codex",
                    "byHarness": {"claude": {"peer": "codex", "allowSameHarness": False}},
                },
            },
        )
        output_text = self.set_provider("role")
        no_peer = "role (no peer is set for 'opinion-code-review')"
        self.assertEqual(self.providers(), {"claude": no_peer, "codex": no_peer})
        self.assertEqual(
            self.stored_uses()["opinion-code-review"],
            {"peer": None, "byHarness": {"claude": {"allowSameHarness": False}}},
        )
        self.assertIn("asked from claude named for itself (codex)", output_text)
        self.assertNotIn("warning", output_text)

    def test_reviewer_replaces_the_reviewer_a_harness_names_for_itself(self) -> None:
        """A harness whose override named another reviewer gets the chosen one, and an override left empty goes."""
        self.write_uses({"opinion-code-review": {"byHarness": {"codex": {"peer": "claude"}, "claude": {"peer": []}}}})
        self.set_provider("codex")
        self.assertEqual(
            self.providers(),
            {"claude": "external codex", "codex": "role (codex is the harness that is asking)"},
        )
        self.assertEqual(self.stored_uses()["opinion-code-review"], {"peer": "codex"})


if __name__ == "__main__":
    unittest.main()
