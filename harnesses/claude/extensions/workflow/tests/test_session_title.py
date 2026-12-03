"""The session title hook names sessions after the item a workflow command works on.

These tests run the hook as Claude Code does: a subprocess that receives the hook
input on stdin and answers on stdout. The Paseo variables are removed from the
environment unless a test sets them, so no test renames the agent running it.

Run from the repository root:

    python -m unittest discover -s harnesses/claude/extensions/workflow/tests
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from typing import Final

# The hook under test, in the extension's hooks directory beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "hooks" / "session_title.py"

# Upper bound for the detached Paseo rename to leave its trace, in seconds.
PASEO_WAIT_SECONDS: Final = 10.0

# Prompts whose arguments carry an item number, each with the title the hook must set.
ITEM_NUMBER_CASES: Final = (
    ("/workflow:discuss-draft B-012", "B-012"),
    ("/workflow:discuss-draft B-012 --lite keep it small", "B-012"),
    ("/workflow:decide D-034", "D-034"),
    ("/workflow:decide C:\\Projects\\Sample D-7", "D-7"),
    ("/workflow:draft-spec F:\\Epic Games\\Sample B-120", "B-120"),
    ("/workflow:quick-fix B-003 fix the typo", "B-003"),
    ("/workflow:implement C:\\Projects\\Sample B-015-EffectBadgeUnification", "B-015"),
    ("/workflow:test C:\\Projects\\Sample\\.ai-work\\Features\\B-015-EffectBadge", "B-015"),
    ("  /workflow:make-report B-015-EffectBadge\n", "B-015"),
    ("/workflow:discuss-draft B-078 / B-082", "B-078 / B-082"),
    ("/workflow:discuss-draft B-128 / B-123 / B-131 bundle them", "B-128 / B-123 / B-131"),
    ("/workflow:discuss-draft B-078, B-082", "B-078 / B-082"),
    ("/workflow:discuss-draft B-078 B-082 --full", "B-078 / B-082"),
    ("/workflow:discuss-draft B-078 / B-078", "B-078"),
    ("/workflow:discuss-draft B-078 as decided in the review, see D-012", "B-078"),
)

# Prompts that name no item: free text, other commands and features that do not exist.
UNTITLED_PROMPTS: Final = (
    "/workflow:discuss-draft make the export faster",
    "/workflow:implement C:\\NoSuchProject UnknownFeature",
    "/workflow:status B-012",
    "/workflow:plan-work-order put B-012 first",
    "/workflow:init",
    "/workflow:decide",
    "please run /workflow:decide D-034",
    "/workflow:decideD-034",
    "/git-workflow:commit B-012",
    "/workflow:decide XD-034",
    "",
)


def hook_environment(extra_variables: dict[str, str] | None = None) -> dict[str, str]:
    """Return the current environment without Paseo variables, plus the given ones."""
    environment = {name: value for name, value in os.environ.items() if not name.startswith("PASEO_")}
    environment.update(extra_variables or {})
    return environment


def make_feature(project_root: Path, feature_name: str) -> Path:
    """Create a feature directory and return it."""
    feature_directory = project_root / ".ai-work" / "Features" / feature_name
    feature_directory.mkdir(parents=True)
    return feature_directory


class SessionTitleHookTestCase(unittest.TestCase):
    """Runs the hook as a subprocess, with an empty directory for the files a test needs."""

    def setUp(self) -> None:
        """Create an empty directory for the files of one test."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory a test uses as a project root or as a place for the fake Paseo CLI.
        self.work_directory = Path(temporary_directory.name).resolve()

    def run_hook(
        self,
        prompt: str,
        cwd: Path | None = None,
        extra_variables: dict[str, str] | None = None,
    ) -> str | None:
        """Run the hook for a prompt and return the session title it set, if any."""
        hook_input: dict[str, object] = {"hook_event_name": "UserPromptSubmit", "prompt": prompt}
        if cwd is not None:
            hook_input["cwd"] = str(cwd)

        completed_process = subprocess.run(
            [sys.executable, str(SCRIPT_PATH)],
            input=json.dumps(hook_input).encode("utf-8"),
            capture_output=True,
            env=hook_environment(extra_variables),
            check=True,
        )
        output = completed_process.stdout.decode("utf-8").strip()
        if not output:
            return None

        hook_output = json.loads(output)["hookSpecificOutput"]
        self.assertEqual(hook_output["hookEventName"], "UserPromptSubmit")
        return hook_output["sessionTitle"]


class TitleTests(SessionTitleHookTestCase):
    """The title the hook sets for a prompt."""

    def test_item_number_becomes_the_title(self) -> None:
        """The first B or D number in the arguments is the title, whatever surrounds it."""
        for prompt, expected_title in ITEM_NUMBER_CASES:
            with self.subTest(prompt=prompt):
                self.assertEqual(self.run_hook(prompt), expected_title)

    def test_feature_without_number_is_named_after_its_directory(self) -> None:
        """A feature with no number is titled by its directory name when that directory exists."""
        make_feature(self.work_directory, "EffectBadgeUnification")

        self.assertEqual(
            self.run_hook(f"/workflow:implement {self.work_directory} EffectBadgeUnification"),
            "EffectBadgeUnification",
        )
        self.assertEqual(
            self.run_hook(f'/workflow:test "{self.work_directory}" EffectBadgeUnification'),
            "EffectBadgeUnification",
        )
        self.assertEqual(
            self.run_hook("/workflow:plan-tasks EffectBadgeUnification", cwd=self.work_directory),
            "EffectBadgeUnification",
        )

    def test_feature_path_names_the_feature(self) -> None:
        """A full path to a feature directory gives the feature name."""
        feature_directory = make_feature(self.work_directory, "ExportPanel")

        self.assertEqual(self.run_hook(f"/workflow:plan-checks {feature_directory}"), "ExportPanel")

    def test_root_with_spaces_is_skipped_before_the_feature_name(self) -> None:
        """An unquoted root with spaces is not mistaken for the feature name."""
        project_root = self.work_directory / "Epic Games" / "Sample"
        make_feature(project_root, "ExportPanel")

        self.assertEqual(self.run_hook(f"/workflow:implement {project_root} ExportPanel"), "ExportPanel")

    def test_title_is_kept_when_nothing_names_an_item(self) -> None:
        """Free text, other commands and unknown features leave the session name alone."""
        for prompt in UNTITLED_PROMPTS:
            with self.subTest(prompt=prompt):
                self.assertIsNone(self.run_hook(prompt, cwd=self.work_directory))

    def test_unreadable_input_is_ignored(self) -> None:
        """Input that is not a JSON object produces no output and no error."""
        for raw_input in (b"not json", b"[1, 2]", b'{"prompt": 3}'):
            with self.subTest(raw_input=raw_input):
                completed_process = subprocess.run(
                    [sys.executable, str(SCRIPT_PATH)],
                    input=raw_input,
                    capture_output=True,
                    env=hook_environment(),
                    check=True,
                )
                self.assertEqual(completed_process.stdout, b"")


class PaseoRenameTests(SessionTitleHookTestCase):
    """The rename of the Paseo agent that runs the session."""

    def run_hook_in_paseo(self, prompt: str) -> tuple[str | None, str]:
        """Run the hook with a fake Paseo CLI and return the title and the CLI arguments."""
        trace_path = self.work_directory / "paseo-arguments.txt"
        fake_cli_path = self.work_directory / "paseo.cmd"
        fake_cli_path.write_text(f'@echo %*> "{trace_path}"\r\n', encoding="utf-8")

        paseo_variables = {"PASEO_CLI": str(fake_cli_path), "PASEO_AGENT_ID": "agent-1234"}
        title = self.run_hook(prompt, extra_variables=paseo_variables)

        deadline = time.monotonic() + PASEO_WAIT_SECONDS
        while not trace_path.exists() and time.monotonic() < deadline:
            time.sleep(0.1)

        return title, trace_path.read_text(encoding="utf-8").strip()

    @unittest.skipIf(sys.platform != "win32", "the fake Paseo CLI is a .cmd script")
    def test_paseo_agent_is_renamed(self) -> None:
        """Inside Paseo, the agent named by PASEO_AGENT_ID gets the same title."""
        title, paseo_arguments = self.run_hook_in_paseo("/workflow:decide D-034")

        self.assertEqual(title, "D-034")
        self.assertEqual(paseo_arguments, "agent update agent-1234 --name D-034")

    @unittest.skipIf(sys.platform != "win32", "the fake Paseo CLI is a .cmd script")
    def test_paseo_receives_a_title_with_several_items_as_one_argument(self) -> None:
        """A title with spaces reaches the Paseo CLI quoted, as a single name."""
        title, paseo_arguments = self.run_hook_in_paseo("/workflow:discuss-draft B-078 / B-082")

        self.assertEqual(title, "B-078 / B-082")
        self.assertEqual(paseo_arguments, 'agent update agent-1234 --name "B-078 / B-082"')

    def test_paseo_is_not_called_outside_paseo(self) -> None:
        """Without PASEO_AGENT_ID the title is still set and no CLI is started."""
        missing_cli_path = self.work_directory / "missing.cmd"

        self.assertEqual(
            self.run_hook("/workflow:decide D-034", extra_variables={"PASEO_CLI": str(missing_cli_path)}),
            "D-034",
        )


if __name__ == "__main__":
    unittest.main()
