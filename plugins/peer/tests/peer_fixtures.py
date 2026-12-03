"""Shared fixtures of the tests of the peer pack: an isolated environment, fake peers and throwaway repositories.

Every test runs with the user data area in a temporary folder and without the
launcher's variable, so nothing a test does reaches the real user data area or a
session coordinator that is running. No real agent is ever started: a peer is a
small Python script that reads the prompt and behaves as its arguments say.

Importing this module puts the pack's scripts on the import path, so a test module
imports it before any script.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final
from unittest import mock

# Scripts of the pack under test.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import peer  # noqa: E402
import peer_run  # noqa: E402

# Variables that would point git or the scripts at something outside the test, removed from every test.
_REMOVED_VARIABLES: Final = ("ADF_LAUNCHER", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_CEILING_DIRECTORIES")

# Identity and line-ending settings written into every test repository.
_LOCAL_GIT_SETTINGS: Final = (
    ("user.name", "Tester"),
    ("user.email", "tester@example.com"),
    ("commit.gpgsign", "false"),
    ("core.autocrlf", "false"),
)

# Seconds between two looks at a running peer in the tests, so a silent peer is stopped quickly.
TEST_POLL_INTERVAL_SECONDS: Final = 0.1

# Source of the fake peer. It reads the prompt, reports what it received, and behaves as told.
_FAKE_PEER_SOURCE: Final = '''"""A stand-in for a peer, for the tests of the peer pack."""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path


def main() -> int:
    """Read the prompt, report it, and behave as the arguments say."""
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--behaviour", required=True)
    parser.add_argument("--root", default="")
    parser.add_argument("--out", default="")
    parser.add_argument("--exit-code", type=int, default=0)
    parser.add_argument("--ticks", default="")
    parser.add_argument("--write", action="append", default=[])
    parser.add_argument("--delete", action="append", default=[])
    parser.add_argument("--commit", action="store_true")
    parsed_arguments = parser.parse_args()
    prompt = sys.stdin.buffer.read().decode("utf-8")
    report = {"cwd": os.getcwd(), "root": parsed_arguments.root, "prompt": prompt, "argv": sys.argv[1:]}
    print(json.dumps(report), flush=True)
    behaviour = parsed_arguments.behaviour
    if behaviour == "file":
        Path(parsed_arguments.out).write_text("answer from file: " + prompt.strip(), encoding="utf-8")
    elif behaviour == "stream-json":
        print(json.dumps({"type": "system", "subtype": "init"}), flush=True)
        print(json.dumps({"type": "result", "result": "an earlier result"}), flush=True)
        print("not a JSON line", flush=True)
        print(json.dumps({"type": "result", "result": "final answer: " + prompt.strip()}), flush=True)
    elif behaviour == "stdout":
        print("plain answer: " + prompt.strip(), flush=True)
    elif behaviour == "silent":
        time.sleep(60)
    elif behaviour == "silent-with-child":
        child_source = (
            "import sys, time\\n"
            "while True:\\n"
            "    with open(sys.argv[1], 'a') as ticks:\\n"
            "        ticks.write('x')\\n"
            "    time.sleep(0.1)\\n"
        )
        subprocess.Popen([sys.executable, "-c", child_source, parsed_arguments.ticks])
        time.sleep(60)
    elif behaviour == "talking":
        for _ in range(10):
            print("still working", flush=True)
            time.sleep(0.25)
    elif behaviour == "file-talking":
        for _ in range(10):
            with open(parsed_arguments.out, "a", encoding="utf-8") as last_message_file:
                last_message_file.write("more ")
            time.sleep(0.25)
    elif behaviour == "edit":
        for instruction in parsed_arguments.write:
            relative_path, text = instruction.split("=", 1)
            target_path = Path(relative_path)
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_text(text.replace("|", "\\n"), encoding="utf-8", newline="\\n")
        for relative_path in parsed_arguments.delete:
            Path(relative_path).unlink()
        if parsed_arguments.commit:
            subprocess.run(["git", "add", "-A"], check=True)
            subprocess.run(["git", "commit", "--quiet", "-m", "made by the peer"], check=True)
    sys.stderr.write("fake peer done\\n")
    return parsed_arguments.exit_code


sys.exit(main())
'''

# Source of the fake launcher. It records each call and answers acquire with the exit code it is told.
_FAKE_LAUNCHER_SOURCE: Final = '''"""A stand-in for the launcher, recording the calls of the session coordinator."""

import json
import os
import sys

with open(os.environ["PEER_TEST_LAUNCHER_LOG"], "a", encoding="utf-8") as log_file:
    log_file.write(json.dumps(sys.argv[1:]) + "\\n")

if "acquire" in sys.argv:
    sys.exit(int(os.environ.get("PEER_TEST_ACQUIRE_EXIT_CODE", "0")))

sys.exit(0)
'''


def run_git(directory: Path, *git_arguments: str) -> str:
    """Run git in the given folder, fail the test when it fails, and return what it printed."""
    completed_process = subprocess.run(["git", *git_arguments], cwd=directory, capture_output=True, check=False)
    if completed_process.returncode != 0:
        error_text = completed_process.stderr.decode("utf-8", "replace")
        raise AssertionError(f"git {' '.join(git_arguments)} failed ({completed_process.returncode}): {error_text}")

    return completed_process.stdout.decode("utf-8", "replace")


def initialize_repository(work_tree: Path, files: dict[str, str]) -> None:
    """Create a repository with the given files committed, with the test identity and no signing."""
    work_tree.mkdir(parents=True, exist_ok=True)
    run_git(work_tree, "init", "--quiet")
    for setting_name, setting_value in _LOCAL_GIT_SETTINGS:
        run_git(work_tree, "config", setting_name, setting_value)

    if not files:
        return

    for relative_path, text in files.items():
        file_path = work_tree / relative_path
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_path.write_text(text, encoding="utf-8", newline="\n")

    run_git(work_tree, "add", "-A")
    run_git(work_tree, "commit", "--quiet", "-m", "initial")


class IsolatedTestCase(unittest.TestCase):
    """A test with its own user data area, its own fake peer, and no launcher."""

    def setUp(self) -> None:
        """Create the temporary folders and point the environment at them."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Root of everything the test writes.
        self.temporary_root = Path(temporary_directory.name).resolve()

        # User data area of the test.
        self.user_data_directory = self.temporary_root / "adf-home"

        # Settings file of the pack inside the user data area.
        self.settings_path = self.user_data_directory / "config" / "peer.json"

        # Folder that holds the run records.
        self.runs_directory = self.user_data_directory / "state" / "peer" / "runs"

        # Script that stands in for a peer.
        self.fake_peer_path = self.temporary_root / "fake_peer.py"
        self.fake_peer_path.write_text(_FAKE_PEER_SOURCE, encoding="utf-8")

        environment = {name: value for name, value in os.environ.items() if name not in _REMOVED_VARIABLES}
        environment["ADF_HOME"] = str(self.user_data_directory)
        environment_patch = mock.patch.dict(os.environ, environment, clear=True)
        environment_patch.start()
        self.addCleanup(environment_patch.stop)

        poll_patch = mock.patch.object(peer_run, "POLL_INTERVAL_SECONDS", TEST_POLL_INTERVAL_SECONDS)
        poll_patch.start()
        self.addCleanup(poll_patch.stop)

    def fake_peer(
        self,
        behaviour: str,
        last_message: str = "stdout",
        harness: str | None = "fake",
        extra_arguments: tuple[str, ...] = (),
    ) -> dict[str, object]:
        """Return the definition of a fake peer that behaves as told, for reading and for writing."""
        arguments = [
            "--behaviour",
            behaviour,
            "--root",
            "{project_root}",
            "--out",
            "{last_message_file}",
            *extra_arguments,
        ]
        return {
            "harness": harness,
            "command": [sys.executable, str(self.fake_peer_path)],
            "readArguments": arguments,
            "writeArguments": arguments,
            "lastMessage": last_message,
        }

    def write_settings(self, content: dict[str, object]) -> None:
        """Write the settings file of the test."""
        self.settings_path.parent.mkdir(parents=True, exist_ok=True)
        self.settings_path.write_text(json.dumps(content), encoding="utf-8")

    def read_settings(self) -> dict[str, object]:
        """Read the settings file of the test."""
        return json.loads(self.settings_path.read_text(encoding="utf-8"))

    def install_fake_launcher(self, acquire_exit_code: int = 0) -> Path:
        """Point the launcher's variable at a fake that records its calls, and return the path of its log."""
        launcher_path = self.temporary_root / "fake_launcher.py"
        launcher_path.write_text(_FAKE_LAUNCHER_SOURCE, encoding="utf-8")
        log_path = self.temporary_root / "launcher-calls.jsonl"
        os.environ["ADF_LAUNCHER"] = str(launcher_path)
        os.environ["PEER_TEST_LAUNCHER_LOG"] = str(log_path)
        os.environ["PEER_TEST_ACQUIRE_EXIT_CODE"] = str(acquire_exit_code)
        return log_path

    def run_peer_command(self, arguments: list[str], prompt: str = "") -> tuple[int, str, str]:
        """Run the command line of peer.py with a prompt on standard input; return the exit code and both outputs."""
        captured_output = io.StringIO()
        captured_error = io.StringIO()
        standard_input = io.TextIOWrapper(io.BytesIO(prompt.encode("utf-8")), encoding="utf-8")
        with (
            mock.patch.object(sys, "stdin", standard_input),
            contextlib.redirect_stdout(captured_output),
            contextlib.redirect_stderr(captured_error),
        ):
            exit_code = peer.main(arguments)

        return (exit_code, captured_output.getvalue(), captured_error.getvalue())

    def run_folders(self) -> list[Path]:
        """Return the run folders that exist, oldest first."""
        if not self.runs_directory.is_dir():
            return []

        return sorted(entry for entry in self.runs_directory.iterdir() if entry.is_dir())


def read_launcher_calls(log_path: Path) -> list[list[str]]:
    """Return the argument lists the fake launcher was called with, in order."""
    if not log_path.is_file():
        return []

    return [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
