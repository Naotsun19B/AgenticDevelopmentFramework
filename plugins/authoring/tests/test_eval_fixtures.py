"""Tests that the fixtures of the LLM evaluation pass the checks of authoring.py.

The cases in eval/ are read by people and by an independent model, not by a
test runner, but their work files are meant to be loaded into a real work. These
tests copy every case into a work of a temporary project, the way eval/README.md
tells a person to, and run the script's check on it, so a fixture that drifts
from the format is caught here. Run from the repository root:

    python -m unittest discover -s plugins/authoring/tests
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# The script under test.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "authoring.py"

# Folder that holds one folder per evaluation case.
EVAL_DIRECTORY: Final = Path(__file__).resolve().parent / "eval"

# Name of a case folder: E, two digits, a hyphen and a short name.
CASE_FOLDER_PATTERN: Final = re.compile(r"^E\d{2}-[a-z0-9-]+$")

# Number of cases the instructions of the pack ask for (E01 to E15).
EXPECTED_CASE_COUNT: Final = 15

# Work files a case may carry, which go into the folder of the work.
WORK_FILE_NAMES: Final = ("brief.md", "sources.md", "intent.md", "outline.md", "draft.md", "notes.md", "review.md")

# Profile a case may carry, which goes to the project profile.
PROFILE_FILE_NAME: Final = "profile.md"

# State file the script keeps in the folder of a work.
STATE_FILE_NAME: Final = "work.json"

# Folder of the pack below the project root.
PACK_RELATIVE_PATH: Final = Path(".agents") / "authoring"

# Folder of the works below the project root.
WORKS_RELATIVE_PATH: Final = PACK_RELATIVE_PATH / "works"

# Variables that point at the system's temporary folder, moved into the test's folder.
_TEMPORARY_VARIABLES: Final = ("TEMP", "TMP", "TMPDIR")

# Variables removed from the environment of every run, so the script sees only the test's folders.
_REMOVED_VARIABLES: Final = ("ADF_HOME", "ADF_LAUNCHER", *_TEMPORARY_VARIABLES)


def _case_folders() -> list[Path]:
    """Return the case folders of the evaluation, in the order of their numbers."""
    return sorted(
        (
            case_path
            for case_path in EVAL_DIRECTORY.iterdir()
            if (case_path.is_dir() and CASE_FOLDER_PATTERN.match(case_path.name))
        ),
        key=lambda case_path: case_path.name,
    )


class EvalFixtureTest(unittest.TestCase):
    """Load each evaluation case into a work and check it with the script."""

    def setUp(self) -> None:
        """Make a project root and a user data area in a temporary folder."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Folder that holds every project root, the user data area and the system's temporary folder.
        self.base_directory = Path(temporary_directory.name)

        # User data area the script reads its global profile path from.
        self.user_data_directory = self.base_directory / "user-data"

        # System's temporary folder seen by the script.
        self.system_temporary_directory = self.base_directory / "system-temp"

        self.user_data_directory.mkdir()
        self.system_temporary_directory.mkdir()

    def run_script(self, project_root: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
        """Run the script in the project root and return the finished process."""
        environment = {name: value for name, value in os.environ.items() if (name not in _REMOVED_VARIABLES)}
        environment["ADF_HOME"] = str(self.user_data_directory)
        for variable_name in _TEMPORARY_VARIABLES:
            environment[variable_name] = str(self.system_temporary_directory)

        environment["PYTHONIOENCODING"] = "utf-8"
        return subprocess.run(
            [sys.executable, str(SCRIPT_PATH), *arguments],
            cwd=project_root,
            env=environment,
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )

    def load_case(self, case_folder: Path) -> tuple[Path, str]:
        """Copy a case into a new work of a fresh project, and return the project root and the work ID."""
        project_root = self.base_directory / case_folder.name
        project_root.mkdir()
        work_id = case_folder.name.lower()
        created_process = self.run_script(project_root, "new", work_id, "--title", case_folder.name)
        self.assertEqual(created_process.returncode, 0, created_process.stdout + created_process.stderr)

        # The case decides which work files exist: drop the templates it does not carry.
        work_folder = project_root / WORKS_RELATIVE_PATH / work_id
        for work_file in work_folder.iterdir():
            if (work_file.name != STATE_FILE_NAME and not (case_folder / work_file.name).is_file()):
                work_file.unlink()

        for file_name in WORK_FILE_NAMES:
            if (case_folder / file_name).is_file():
                shutil.copyfile(case_folder / file_name, work_folder / file_name)

        if (case_folder / PROFILE_FILE_NAME).is_file():
            shutil.copyfile(case_folder / PROFILE_FILE_NAME, project_root / PACK_RELATIVE_PATH / PROFILE_FILE_NAME)

        return project_root, work_id

    def assert_check_passes(self, project_root: Path, work_id: str, *stage_arguments: str) -> None:
        """Assert that the check of the work, at the given stage if any, reports no error."""
        checked_process = self.run_script(project_root, "check", work_id, *stage_arguments)
        self.assertEqual(checked_process.returncode, 0, checked_process.stdout + checked_process.stderr)

    def test_every_case_is_present(self) -> None:
        """All fifteen cases exist, so the per-case test below cannot pass by finding none."""
        case_numbers = [case_folder.name[:3] for case_folder in _case_folders()]
        self.assertEqual(case_numbers, [f"E{number:02d}" for number in range(1, EXPECTED_CASE_COUNT + 1)])

    def test_every_case_passes_the_check(self) -> None:
        """Each case loads into a work whose files pass the check of the stage its files reach."""
        for case_folder in _case_folders():
            with self.subTest(case=case_folder.name):
                self.assertTrue((case_folder / "case.md").is_file(), "case.md is missing")
                project_root, work_id = self.load_case(case_folder)
                self.assert_check_passes(project_root, work_id)
                if (case_folder / "outline.md").is_file():
                    self.assert_check_passes(project_root, work_id, "--stage", "draft")

                if (case_folder / "draft.md").is_file():
                    self.assert_check_passes(project_root, work_id, "--stage", "review")

    def test_a_broken_case_fails_the_check(self) -> None:
        """A case whose intent repeats an ID fails the check, so the per-case test can fail at all."""
        case_folder = EVAL_DIRECTORY / "E01-strong-claim"
        project_root, work_id = self.load_case(case_folder)
        intent_path = project_root / WORKS_RELATIVE_PATH / work_id / "intent.md"
        intent_text = intent_path.read_text(encoding="utf-8")
        first_item_text = intent_text[intent_text.index("## I-01"):]
        intent_path.write_text(intent_text + "\n" + first_item_text, encoding="utf-8")

        checked_process = self.run_script(project_root, "check", work_id)
        self.assertEqual(checked_process.returncode, 1, checked_process.stdout + checked_process.stderr)
        self.assertIn("I-01", checked_process.stdout)


if __name__ == "__main__":
    unittest.main()
