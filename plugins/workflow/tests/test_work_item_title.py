"""The title script names a session after the item a workflow skill works on.

The callers (a harness hook, a development environment's plugin) strip their own
notation of the skill invocation and pass the bare skill name and the text after
it. These tests run the script as they do, a subprocess that prints one JSON
object, and check which arguments give which title.

Run from the repository root:

    python -m unittest discover -s plugins/workflow/tests
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# The title script under test, in the pack's scripts directory beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "work_item_title.py"

# Skill names and arguments that carry an item number, each with the title the script must answer.
ITEM_NUMBER_CASES: Final = (
    ("discuss-draft", "B-012", "B-012"),
    ("discuss-draft", "B-012 --lite keep it small", "B-012"),
    ("decide", "D-034", "D-034"),
    ("decide", "C:\\Projects\\Sample D-7", "D-7"),
    ("draft-spec", "F:\\Epic Games\\Sample B-120", "B-120"),
    ("quick-fix", "B-003 fix the typo", "B-003"),
    ("implement", "C:\\Projects\\Sample B-015-EffectBadgeUnification", "B-015"),
    ("test", "C:\\Projects\\Sample\\.ai-work\\Features\\B-015-EffectBadge", "B-015"),
    ("make-report", "B-015-EffectBadge\n", "B-015"),
    ("discuss-draft", "B-078 / B-082", "B-078 / B-082"),
    ("discuss-draft", "B-128 / B-123 / B-131 bundle them", "B-123 / B-128 / B-131"),
    ("implement", "b-001-002-example-name", "B-001 / B-002"),
    ("test", ".agents/workflow/features/b-1000-009-009-name", "B-009 / B-1000"),
    ("make-report", "B-001-002-ExampleName", "B-001 / B-002"),
    ("quick-fix", "b-001-3d-view-002", "B-001"),
    ("test", "d-7-002-name", "D-7"),
    ("discuss-draft", "B-078, B-082", "B-078 / B-082"),
    ("discuss-draft", "B-078 B-082 --full", "B-078 / B-082"),
    ("discuss-draft", "B-078 / B-078", "B-078"),
    ("discuss-draft", "B-078 as decided in the review, see D-012", "B-078"),
)

# Skill names and arguments that name no item: free text, untitled skills and features that do not exist.
UNTITLED_CASES: Final = (
    ("discuss-draft", "make the export faster"),
    ("implement", "C:\\NoSuchProject UnknownFeature"),
    ("status", "B-012"),
    ("plan-work-order", "put B-012 first"),
    ("init", ""),
    ("decide", ""),
    ("decide", "XD-034"),
    ("workflow:decide", "D-034"),
    ("", "D-034"),
)


def make_feature(project_root: Path, feature_name: str) -> Path:
    """Create a feature directory and return it."""
    feature_directory = project_root / ".ai-work" / "Features" / feature_name
    feature_directory.mkdir(parents=True)
    return feature_directory


class WorkItemTitleTestCase(unittest.TestCase):
    """Runs the script as a subprocess, with an empty directory for the files a test needs."""

    def setUp(self) -> None:
        """Create an empty directory for the files of one test."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory a test uses as a project root.
        self.work_directory = Path(temporary_directory.name).resolve()

    def run_script(self, skill: str, arguments: str, cwd: Path | None = None) -> str | None:
        """Run the script for a skill and its arguments and return the title it printed."""
        command = [sys.executable, str(SCRIPT_PATH), f"--skill={skill}", f"--arguments={arguments}"]
        if cwd is not None:
            command.append(f"--cwd={cwd}")

        completed_process = subprocess.run(command, capture_output=True, check=True)
        printed = json.loads(completed_process.stdout.decode("ascii"))
        self.assertEqual(set(printed), {"title"})
        return printed["title"]


class ItemNumberTests(WorkItemTitleTestCase):
    """Titles taken from B and D numbers."""

    def test_item_number_becomes_the_title(self) -> None:
        """The first B or D number in the arguments is the title, with the numbers that directly follow it."""
        for skill, arguments, expected_title in ITEM_NUMBER_CASES:
            with self.subTest(skill=skill, arguments=arguments):
                self.assertEqual(self.run_script(skill, arguments), expected_title)

    def test_arguments_that_look_like_options_are_read_as_text(self) -> None:
        """Arguments that start with a hyphen are the skill's text, not options of the script."""
        self.assertEqual(self.run_script("discuss-draft", "--full B-012"), "B-012")


class FeatureNameTests(WorkItemTitleTestCase):
    """Titles taken from feature directories."""

    def test_feature_without_number_is_named_after_its_directory(self) -> None:
        """A feature with no number is titled by its directory name when that directory exists."""
        make_feature(self.work_directory, "EffectBadgeUnification")

        self.assertEqual(
            self.run_script("implement", f"{self.work_directory} EffectBadgeUnification"),
            "EffectBadgeUnification",
        )
        self.assertEqual(
            self.run_script("test", f'"{self.work_directory}" EffectBadgeUnification'),
            "EffectBadgeUnification",
        )
        self.assertEqual(
            self.run_script("plan-tasks", "EffectBadgeUnification", cwd=self.work_directory),
            "EffectBadgeUnification",
        )

    def test_feature_path_names_the_feature(self) -> None:
        """A full path to a feature directory gives the feature name."""
        feature_directory = make_feature(self.work_directory, "ExportPanel")

        self.assertEqual(self.run_script("plan-checks", str(feature_directory)), "ExportPanel")

    def test_root_with_spaces_is_skipped_before_the_feature_name(self) -> None:
        """An unquoted root with spaces is not mistaken for the feature name."""
        project_root = self.work_directory / "Epic Games" / "Sample"
        make_feature(project_root, "ExportPanel")

        self.assertEqual(self.run_script("implement", f"{project_root} ExportPanel"), "ExportPanel")

    def test_feature_name_with_unsafe_characters_is_not_a_title(self) -> None:
        """A directory whose name has characters outside the safe set never becomes a title."""
        make_feature(self.work_directory, "Export&Panel")

        self.assertIsNone(self.run_script("implement", "Export&Panel", cwd=self.work_directory))


class UntitledTests(WorkItemTitleTestCase):
    """Arguments that leave the session name alone."""

    def test_title_is_null_when_nothing_names_an_item(self) -> None:
        """Free text, untitled skills, notations the caller should have stripped and unknown features give null."""
        for skill, arguments in UNTITLED_CASES:
            with self.subTest(skill=skill, arguments=arguments):
                self.assertIsNone(self.run_script(skill, arguments, cwd=self.work_directory))

    def test_missing_skill_is_a_usage_error(self) -> None:
        """Without a skill name the script prints nothing and fails as a usage error."""
        completed_process = subprocess.run(
            [sys.executable, str(SCRIPT_PATH), "--arguments=B-012"],
            capture_output=True,
            check=False,
        )

        self.assertNotEqual(completed_process.returncode, 0)
        self.assertEqual(completed_process.stdout, b"")


if __name__ == "__main__":
    unittest.main()
