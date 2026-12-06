"""Tests of the private directory guard. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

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

import private_directory_guard  # noqa: E402

# Home directory the tests place paths against.
HOME_PARTS: Final = ("d:", "profiles", "someone")

# A project directory that contains no private directory.
PROJECT_PARTS: Final = ("f:", "projects", "game")

# Home directory of the tests that place paths below the POSIX root.
POSIX_HOME_PARTS: Final = ("/", "profiles", "someone")

# A project directory below the POSIX root that contains no private directory.
POSIX_PROJECT_PARTS: Final = ("/", "profiles", "someone", "projects", "game")

# Settings the tests use: the phone link folder and the whole cloud storage folder.
SETTINGS_TEXT: Final = json.dumps({"privateDirectories": ["~/CrossDevice", "~/OneDrive"]})


def private_directories() -> tuple[private_directory_guard.PrivateDirectory, ...]:
    """Return the private directories of the test settings."""
    return private_directory_guard.parse_private_directories(SETTINGS_TEXT, HOME_PARTS)


def check(command: str, working_parts: tuple[str, ...] | None = PROJECT_PARTS) -> str | None:
    """Check a command against the test settings."""
    return private_directory_guard.check_command(command, working_parts, private_directories(), HOME_PARTS)


class SettingsTests(unittest.TestCase):
    """Reading the list of private directories."""

    def test_home_relative_entries_resolve(self) -> None:
        """Entries below the home directory resolve to comparable parts."""
        self.assertEqual(
            [directory.parts for directory in private_directories()],
            [("d:", "profiles", "someone", "crossdevice"), ("d:", "profiles", "someone", "onedrive")],
        )

    def test_unusable_settings_list_nothing(self) -> None:
        """A missing, malformed or wrongly shaped settings text lists no directory, and a drive root is refused."""
        self.assertEqual(private_directory_guard.parse_private_directories(None, HOME_PARTS), ())
        self.assertEqual(private_directory_guard.parse_private_directories("{", HOME_PARTS), ())
        self.assertEqual(private_directory_guard.parse_private_directories('{"privateDirectories": "~"}', HOME_PARTS), ())

        relative_and_root = json.dumps({"privateDirectories": ["relative/dir", "C:/", 3]})
        self.assertEqual(private_directory_guard.parse_private_directories(relative_and_root, HOME_PARTS), ())

    def test_no_private_directory_allows_everything(self) -> None:
        """With nothing listed, even a sweep of the home directory passes."""
        self.assertIsNone(private_directory_guard.check_command("find ~ -name x", PROJECT_PARTS, (), HOME_PARTS))


class ReachTests(unittest.TestCase):
    """Commands that name a path inside a private directory."""

    def test_every_spelling_of_the_path_is_denied(self) -> None:
        """The home directory and drive spellings, separators and case all resolve to the same directory."""
        for command in (
            "cat ~/OneDrive/notes.txt",
            "ls $HOME/CrossDevice",
            'ls "${HOME}/CrossDevice/Phone/DCIM"',
            "ls /d/Profiles/someone/OneDrive",
            r"Get-Content D:\Profiles\Someone\OneDrive\a.txt",
            "type %USERPROFILE%/onedrive/a.txt",
            "ls /mnt/d/profiles/someone/onedrive",
            "ls ~/Documents/../OneDrive",
            "rg --files --glob=x ~/OneDrive",
            "cat ~/*/notes.txt",
        ):
            with self.subTest(command=command):
                self.assertIsNotNone(check(command))

    def test_relative_paths_follow_the_working_directory(self) -> None:
        """A relative path is placed against the working directory, also after a cd in the same command."""
        self.assertIsNotNone(check("ls CrossDevice", HOME_PARTS))
        self.assertIsNotNone(check("cd ~ && cat OneDrive/a.txt"))
        self.assertIsNotNone(check("cd /d/Profiles/someone; ls ./CrossDevice"))
        self.assertIsNone(check("ls CrossDevice"))

    def test_nested_shell_is_read(self) -> None:
        """The command text handed to a shell is checked like the outer command."""
        self.assertIsNotNone(check('bash -c "cat ~/OneDrive/a.txt"'))
        self.assertIsNotNone(check('powershell -NoProfile -Command "Get-ChildItem ~/CrossDevice"'))

    def test_denial_names_the_path_and_the_setting(self) -> None:
        """The reason names the path, the private directory as configured, and where the list is."""
        reason = str(check("cat ~/OneDrive/notes.txt"))
        self.assertIn("~/OneDrive/notes.txt", reason)
        self.assertIn("~/OneDrive", reason)
        self.assertIn("agent-guards.json", reason)

    def test_similar_names_and_prose_pass(self) -> None:
        """A sibling with a longer name, prose that mentions the path, and a heredoc body are not access."""
        for command in (
            "ls ~/OneDriveBackup",
            "ls ~/Documents",
            'git commit -m "Deny reads of ~/OneDrive in the guard"',
            "git commit -F - <<'MESSAGE'\ncat ~/OneDrive/notes.txt\nMESSAGE",
            "echo OneDrive",
        ):
            with self.subTest(command=command):
                self.assertIsNone(check(command))


class SweepTests(unittest.TestCase):
    """Recursive searches that start above a private directory."""

    def test_sweep_from_above_is_denied(self) -> None:
        """Searching recursively from the home directory or higher is denied."""
        for command in (
            "find ~ -name '*.uasset'",
            "find /d/Profiles -type f",
            "find / /d -name x",
            "grep -rn TODO ~",
            "grep --recursive TODO $HOME",
            "rg -t py pattern ~",
            "rg -c pattern ~",
            "ls -laR ~",
            "tree ~",
            "du -sh ~",
            "Get-ChildItem -Recurse -Filter *.md ~",
            "gci -r D:/Profiles/someone",
            "find . -name '*.txt' 2>/dev/null | head",
        ):
            with self.subTest(command=command):
                working_parts = (HOME_PARTS if command.startswith("find .") else PROJECT_PARTS)
                self.assertIsNotNone(check(command, working_parts))

    def test_sweep_without_a_path_starts_at_the_working_directory(self) -> None:
        """A recursive search with no starting directory starts where the command runs."""
        self.assertIsNotNone(check("rg TODO", HOME_PARTS))
        self.assertIsNotNone(check("cd ~ && find . -name x"))
        self.assertIsNone(check("rg TODO"))

    def test_denial_suggests_a_narrower_start(self) -> None:
        """The reason names the starting directory and the private directory below it."""
        reason = str(check("find ~ -name x"))
        self.assertIn("d:/profiles/someone", reason)
        self.assertIn("~/CrossDevice", reason)
        self.assertIn("narrower", reason)

    def test_narrow_or_flat_commands_pass(self) -> None:
        """Searching below a private-free directory, and listing the home directory without recursion, pass."""
        for command in (
            "find ~/Documents -name x",
            "grep -rn TODO ~/Documents",
            "rg -e pattern F:/Projects",
            "ls -la ~",
            "ls -r ~",
            "grep TODO ~/notes.txt",
            "find F:/Projects -name '*.cpp'",
            "Get-ChildItem ~",
            "timeout 10 rg pattern src",
        ):
            with self.subTest(command=command):
                self.assertIsNone(check(command))


class PosixRootTests(unittest.TestCase):
    """Paths from "/", which are real paths on Linux and macOS and only Git Bash's own on Windows."""

    def _check_on_posix(self, command: str, working_parts: tuple[str, ...] | None = POSIX_PROJECT_PARTS) -> str | None:
        """Check a command as the guard does where "/" is the root, with a home directory below it."""
        with mock.patch.object(private_directory_guard, "_IS_POSIX_ROOT_A_PATH", True):
            private_directories = private_directory_guard.parse_private_directories(
                SETTINGS_TEXT,
                POSIX_HOME_PARTS,
            )
            return private_directory_guard.check_command(
                command,
                working_parts,
                private_directories,
                POSIX_HOME_PARTS,
            )

    def test_home_below_the_root_resolves(self) -> None:
        """A home directory such as /profiles/someone gives parts below the root, so entries under it resolve."""
        with mock.patch.object(private_directory_guard, "_IS_POSIX_ROOT_A_PATH", True):
            home_parts = private_directory_guard.path_parts("/profiles/someone", (), None, False)
            private_directories = private_directory_guard.parse_private_directories(SETTINGS_TEXT, POSIX_HOME_PARTS)

        self.assertEqual(home_parts, POSIX_HOME_PARTS)
        self.assertEqual(
            [directory.parts for directory in private_directories],
            [("/", "profiles", "someone", "crossdevice"), ("/", "profiles", "someone", "onedrive")],
        )

    def test_reach_and_sweep_are_denied(self) -> None:
        """Absolute, home-relative and relative spellings reach the directory, and sweeps from above it are denied."""
        for command in (
            "cat ~/OneDrive/notes.txt",
            "cat /profiles/someone/OneDrive/notes.txt",
            "cd /profiles/someone && ls CrossDevice",
            "ls /profiles/someone/Documents/../OneDrive",
            "find ~ -name x",
            "find / -name x",
            "grep -rn TODO /profiles",
        ):
            with self.subTest(command=command):
                self.assertIsNotNone(self._check_on_posix(command))

    def test_sweep_names_the_start_from_the_root(self) -> None:
        """The reason spells the starting directory as a path from the root."""
        reason = str(self._check_on_posix("find /profiles -name x"))
        self.assertIn("searches /profiles recursively", reason)

    def test_other_directories_pass(self) -> None:
        """Searching a directory without a private one below it, and system paths, pass."""
        for command in (
            "find /profiles/someone/projects -name x",
            "rg TODO",
            "ls -la ~",
            "cat /etc/hosts 2>/dev/null",
            "find /tmp -name x",
        ):
            with self.subTest(command=command):
                self.assertIsNone(self._check_on_posix(command))

    def test_root_paths_are_not_placed_on_windows(self) -> None:
        """On Windows a path from "/" other than a drive is Git Bash's own, and is left alone."""
        with mock.patch.object(private_directory_guard, "_IS_POSIX_ROOT_A_PATH", False):
            self.assertIsNone(private_directory_guard.path_parts("/tmp/x", HOME_PARTS, PROJECT_PARTS, True))
            self.assertEqual(
                private_directory_guard.path_parts("/d/x", HOME_PARTS, PROJECT_PARTS, True),
                ("d:", "x"),
            )


class HookContractTests(unittest.TestCase):
    """The standard-input and standard-output contract with the harness."""

    def _run(self, payload: dict[str, object], settings_text: str | None) -> str:
        """Run the hook with a payload and a settings file, and return what it prints."""
        captured_output = io.StringIO()
        with tempfile.TemporaryDirectory() as user_data_directory:
            if settings_text is not None:
                settings_path = Path(user_data_directory) / private_directory_guard.SETTINGS_FILE
                settings_path.parent.mkdir(parents=True)
                settings_path.write_text(settings_text, encoding="utf-8")

            standard_input = io.TextIOWrapper(io.BytesIO(json.dumps(payload).encode("utf-8")), encoding="utf-8")
            with (
                mock.patch.dict(os.environ, {private_directory_guard.USER_DATA_VARIABLE: user_data_directory}),
                mock.patch.object(sys, "stdin", standard_input),
                mock.patch.object(sys, "stdout", captured_output),
            ):
                exit_code = private_directory_guard.main()

        self.assertEqual(exit_code, private_directory_guard.EXIT_SUCCESS)
        return captured_output.getvalue()

    def test_denial_is_printed_as_json(self) -> None:
        """A command into a private directory is denied in the hook output."""
        payload = {"tool_name": "Bash", "tool_input": {"command": "find ~ -name x"}, "cwd": "F:\\Projects\\Game"}
        decision = json.loads(self._run(payload, SETTINGS_TEXT))["hookSpecificOutput"]
        self.assertEqual(decision["hookEventName"], "PreToolUse")
        self.assertEqual(decision["permissionDecision"], "deny")

    def test_allowed_command_prints_nothing(self) -> None:
        """A command that stays out prints nothing, and so does any command when no settings file exists."""
        payload = {"tool_name": "Bash", "tool_input": {"command": "rg TODO src"}, "cwd": "F:\\Projects\\Game"}
        self.assertEqual(self._run(payload, SETTINGS_TEXT), "")

        sweep_payload = {"tool_name": "Bash", "tool_input": {"command": "find ~ -name x"}}
        self.assertEqual(self._run(sweep_payload, None), "")


if __name__ == "__main__":
    unittest.main()
