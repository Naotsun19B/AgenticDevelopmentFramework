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
import os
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

# The unreal-toolbox project cache, at the new place and where earlier versions kept it (legacy).
PROJECT_CACHE: Final = ".agents/unreal-toolbox/ue-project-cache.json"
LEGACY_PROJECT_CACHE: Final = ".claude/ue-project-cache.json"

# The unreal-plugin-release project settings, at the new place and where earlier versions kept them (legacy).
PLUGIN_CACHE: Final = ".agents/unreal-plugin-release/ue-plugin-cache.json"
LEGACY_PLUGIN_CACHE: Final = ".claude/ue-plugin-cache.json"

# Environment variable through which the launcher hands the Python command the deploy chose.
PYTHON_VARIABLE: Final = "ADF_PYTHON"

# Labels of the tasks that start Python directly, as a process.
PYTHON_PROCESS_LABELS: Final = ("UE: Build Editor", "UE: Build Editor (Select Engine)", "UE: Run Automation Tests")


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

    def set_up(
        self,
        folder: Path,
        is_started_inside: bool = False,
        python_command: str | None = None,
    ) -> dict[str, Any]:
        """Run the script on a folder, expect it to succeed and return the tasks file it wrote.

        The folder is named on the command line, from wherever the tests run, or is the
        directory the script is started in, which is how the skill and the tasks start it.
        python_command is what the launcher would pass in ADF_PYTHON; None runs the script
        without it, as when it is started directly.
        """
        folder_arguments = ([] if is_started_inside else [str(folder)])
        script_environment = {name: value for name, value in os.environ.items() if name != PYTHON_VARIABLE}
        if python_command is not None:
            script_environment[PYTHON_VARIABLE] = python_command

        setup_result = subprocess.run(
            [sys.executable, str(SETUP_SCRIPT), *folder_arguments, "--no-restore"],
            cwd=(folder if is_started_inside else None),
            env=script_environment,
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

    def test_launch_task_reads_the_project_cache_from_the_new_place_first(self) -> None:
        """The launch task loads the new cache, and the legacy one only when the new one is missing."""
        project_root = self.sandbox / "Sample"
        _write_project(project_root, "5.6")
        tasks_file = self.set_up(project_root)
        launch_command = next(task["command"] for task in tasks_file["tasks"] if task["label"] == "UE: Launch Editor")
        new_position = launch_command.index(PROJECT_CACHE)
        legacy_position = launch_command.index(LEGACY_PROJECT_CACHE)
        self.assertLess(new_position, legacy_position)
        self.assertIn("if (-not (Test-Path $cachePath))", launch_command)

    def test_engine_versions_come_from_the_new_plugin_settings_else_the_legacy_ones(self) -> None:
        """The engine picker lists the new settings' versions; the legacy file counts only while it is alone."""
        project_root = self.sandbox / "Sample"
        _write_project(project_root, "{00000000-0000-0000-0000-000000000000}")
        legacy_settings = project_root / LEGACY_PLUGIN_CACHE
        legacy_settings.parent.mkdir(parents=True)
        legacy_settings.write_text(json.dumps({"engine_versions": ["5.4"]}), encoding="utf-8")
        self.assertEqual(self._engine_options(self.set_up(project_root)), ["5.4"])

        new_settings = project_root / PLUGIN_CACHE
        new_settings.parent.mkdir(parents=True)
        new_settings.write_text(json.dumps({"engine_versions": ["5.5"]}), encoding="utf-8")
        self.assertEqual(self._engine_options(self.set_up(project_root)), ["5.5"])

    def test_tasks_use_the_python_command_the_launcher_passes(self) -> None:
        """With ADF_PYTHON set, every task that starts Python starts that command."""
        project_root = self.sandbox / "Sample"
        _write_project(project_root, "5.6")
        tasks = {task["label"]: task for task in self.set_up(project_root, python_command="python3")["tasks"]}
        for label in PYTHON_PROCESS_LABELS:
            self.assertEqual(tasks[label]["command"], "python3", label)

        self.assertTrue(tasks[REGENERATE_LABEL]["command"].endswith(f"& 'python3' ($env:USERPROFILE + "
                                                                    f"'/.adf/bin/adf_launch.py') {OWN_ADDRESS}"))

    def test_tasks_use_python_without_the_launcher(self) -> None:
        """Without ADF_PYTHON, or with an empty one, the tasks start python as before."""
        for case_index, python_command in enumerate((None, "", "  ")):
            with self.subTest(python_command=python_command):
                project_root = self.sandbox / f"Sample{case_index}"
                _write_project(project_root, "5.6")
                tasks = {
                    task["label"]: task
                    for task in self.set_up(project_root, python_command=python_command)["tasks"]
                }
                for label in PYTHON_PROCESS_LABELS:
                    self.assertEqual(tasks[label]["command"], "python", label)

                self.assertIn("& 'python' ", tasks[REGENERATE_LABEL]["command"])

    def _engine_options(self, tasks_file: dict[str, Any]) -> list[str]:
        """Return the versions the engine picker offers, or none without a picker."""
        engine_inputs = [entry for entry in tasks_file.get("inputs", []) if entry.get("id") == "engineVersion"]
        return (engine_inputs[0].get("options", []) if engine_inputs else [])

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
