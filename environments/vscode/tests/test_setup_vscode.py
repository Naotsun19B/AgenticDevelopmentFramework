"""Run setup_vscode.py on throw-away projects and check the tasks it writes.

The other checks in this folder read files that an earlier run of the script
left in real projects, so a script that can no longer write them goes
unnoticed until someone sets a project up again. These tests run the script
itself, once per kind of folder it handles.

Run from the repository root:

    python -m unittest discover -s environments/vscode/tests
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# The script under test, in the pack's sources.
SETUP_SCRIPT: Final = Path(__file__).resolve().parent.parent / "packs/vscode-toolbox/scripts/setup_vscode.py"

# Tasks every kind of folder must get.
REQUIRED_LABELS: Final = (
    "UE: Build Editor",
    "UE: Launch Editor",
    "UE: Run Automation Tests",
    "UE: Regenerate Project Files (VS Code)",
    "UE: Show Log (tail)",
    "Git: Check Diff",
    "UE: Verify",
)

# Task that runs this script again, the one whose command line names the launcher.
REGENERATE_LABEL: Final = "UE: Regenerate Project Files (VS Code)"

# What the launcher is called with to run the script, as it appears in a command line.
OWN_ADDRESS: Final = "vscode-toolbox scripts/setup_vscode.py"

# Start of the labels of the tasks that run build.py.
BUILD_LABEL_PREFIX: Final = "UE: Build Editor"

# Option of build.py that asks for the build's end to be announced.
NOTIFY_OPTION: Final = "--notify"

# Where the scripts lived before the framework's packs, which no task may name any more.
RETIRED_DIRECTORY: Final = "local-marketplace"


def _write_project(project_root: Path, engine_association: str) -> None:
    """Create a folder that holds nothing but a project file."""
    project_root.mkdir(parents=True)
    project_file = project_root / f"{project_root.name}.uproject"
    project_file.write_text(json.dumps({"EngineAssociation": engine_association}), encoding="utf-8")


def _load_tasks(folder: Path) -> dict[str, Any]:
    """Return the tasks file of a folder. The script writes comment lines first, then plain JSON."""
    tasks_text = (folder / ".vscode" / "tasks.json").read_text(encoding="utf-8")
    body_lines = [line for line in tasks_text.splitlines() if not line.lstrip().startswith("//")]
    return json.loads("\n".join(body_lines))


class SetupVscodeTests(unittest.TestCase):
    """Setting up a project, and a folder above several projects."""

    def setUp(self) -> None:
        """Create the directory the throw-away projects go into."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that holds everything a test creates.
        self.sandbox = Path(temporary_directory.name).resolve()

    def set_up(self, folder: Path, is_started_inside: bool = False) -> dict[str, Any]:
        """Run the script on a folder, expect it to succeed and return the tasks file it wrote.

        The folder is named on the command line, from wherever the tests run, or is the
        directory the script is started in, which is how the skill and the tasks start it.
        """
        folder_arguments = ([] if is_started_inside else [str(folder)])
        setup_result = subprocess.run(
            [sys.executable, str(SETUP_SCRIPT), *folder_arguments, "--no-restore"],
            cwd=(folder if is_started_inside else None),
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
        self.assertEqual(setup_result.returncode, 0, setup_result.stdout + setup_result.stderr)
        return _load_tasks(folder)

    def check_tasks(self, tasks_file: dict[str, Any]) -> None:
        """Check what holds for the tasks of every kind of folder."""
        tasks = {task["label"]: task for task in tasks_file["tasks"]}
        for required_label in REQUIRED_LABELS:
            self.assertIn(required_label, tasks)

        regenerate_command = tasks[REGENERATE_LABEL]["command"]
        self.assertIn("adf_launch.py", regenerate_command)
        self.assertIn(OWN_ADDRESS, regenerate_command)
        self.assertIn("{ exit $LASTEXITCODE }", regenerate_command)
        self.assertNotIn(RETIRED_DIRECTORY, json.dumps(tasks_file))

        # A build started from a task is a person's, so its end is announced; every build task asks for it.
        build_tasks = [task for label, task in tasks.items() if label.startswith(BUILD_LABEL_PREFIX)]
        self.assertGreater(len(build_tasks), 0)
        for build_task in build_tasks:
            self.assertIn("scripts/build.py", build_task["args"])
            self.assertIn(NOTIFY_OPTION, build_task["args"])

        shell_commands = [task["command"] for task in tasks.values() if task.get("type") == "shell"]
        self.assertGreater(len(shell_commands), 0)
        for shell_command in shell_commands:
            # The command line reaches the shell unquoted, so a double quote would be consumed on the way.
            self.assertNotIn('"', shell_command)

    def test_project_of_an_installed_engine(self) -> None:
        """A project tied to an engine version gets every task, and one that picks the engine."""
        project_root = self.sandbox / "Sample"
        _write_project(project_root, "5.6")
        tasks_file = self.set_up(project_root)
        self.check_tasks(tasks_file)
        labels = [task["label"] for task in tasks_file["tasks"]]
        self.assertIn("UE: Build Editor (Select Engine)", labels)
        regenerate_command = next(task["command"] for task in tasks_file["tasks"] if task["label"] == REGENERATE_LABEL)
        self.assertIn(" -rocket ", regenerate_command)

    def test_project_of_a_source_build(self) -> None:
        """A project tied to a source build gets every task, and none that picks the engine."""
        project_root = self.sandbox / "Sample"
        _write_project(project_root, "{00000000-0000-0000-0000-000000000000}")
        tasks_file = self.set_up(project_root, is_started_inside=True)
        self.check_tasks(tasks_file)
        labels = [task["label"] for task in tasks_file["tasks"]]
        self.assertNotIn("UE: Build Editor (Select Engine)", labels)
        regenerate_command = next(task["command"] for task in tasks_file["tasks"] if task["label"] == REGENERATE_LABEL)
        self.assertNotIn("-rocket", regenerate_command)

    def test_folder_above_two_projects(self) -> None:
        """A folder above its projects gets every task, and so does each project below it."""
        workspace_root = self.sandbox / "Workspace"
        _write_project(workspace_root / "First", "5.6")
        _write_project(workspace_root / "Nested" / "Second", "5.6")
        self.check_tasks(self.set_up(workspace_root))
        self.check_tasks(_load_tasks(workspace_root / "First"))
        self.check_tasks(_load_tasks(workspace_root / "Nested" / "Second"))


if __name__ == "__main__":
    unittest.main()
