"""`add` must not create a ledger in a directory that is not a project root.

The backlog ledger is optional and is created on the first `add --kind backlog`.
That used to hold for any working directory: run from the wrong place, the script
created a backlog ledger of its own there, filed B-001 and exited 0, so the
entry never reached the real project and the exit code gave no hint. These tests
run the script as the skills do (a subprocess with the project root as the working
directory) and pin down where a ledger may and may not be created.

Run from the repository root:

    python -m unittest discover -s plugins/workflow/tests
"""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# The registry script under test, in the pack's scripts directory beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "decisions_registry.py"

# Where the script reads the work-item ledger from, relative to the project root.
BACKLOG_RELATIVE_PATH: Final = Path(".ai-work") / "Knowledge" / "Backlog.md"

# Where the script reads the decision ledger from, relative to the project root.
DECISIONS_RELATIVE_PATH: Final = Path(".ai-work") / "Knowledge" / "DecisionsTbd.md"

# Title and separator of a decision ledger that holds no entry yet.
DECISIONS_PREAMBLE: Final = "# DecisionsTbd\n\n---\n\n"

# Body of the entry the tests file through the add command.
NEW_BODY: Final = "- **背景**: first real entry\n"


def _run_add(project_root: Path, kind: str) -> subprocess.CompletedProcess[bytes]:
    """File one entry titled "First" of the given kind through the script's add command."""
    return subprocess.run(
        [
            sys.executable,
            str(SCRIPT_PATH),
            "add",
            "--kind",
            kind,
            "--title",
            "First",
            "--priority",
            "P2",
            "--body-file",
            "-",
        ],
        cwd=project_root,
        input=NEW_BODY.encode("utf-8"),
        capture_output=True,
        check=False,
    )


def _list_created_files(project_root: Path) -> list[Path]:
    """Every file under the directory, so a refusal can be shown to leave nothing behind."""
    return [created_path for created_path in project_root.rglob("*") if created_path.is_file()]


class ProjectRootTests(unittest.TestCase):
    """Where the add command may and may not create a ledger."""

    def setUp(self) -> None:
        """Create an empty directory the script is run from."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory the script runs in; a project root only once a test adds a ledger to it.
        self.project_root = Path(temporary_directory.name).resolve()

    def test_backlog_add_outside_a_project_fails_and_creates_nothing(self) -> None:
        """With neither ledger present the command exits non-zero and writes no file."""
        completed_process = _run_add(self.project_root, "backlog")

        self.assertEqual(completed_process.returncode, 1)
        self.assertIn("run this from the project root", completed_process.stderr.decode("utf-8"))
        self.assertEqual(_list_created_files(self.project_root), [])

    def test_decision_add_outside_a_project_still_fails(self) -> None:
        """The existing refusal for decisions keeps its message and leaves nothing behind."""
        completed_process = _run_add(self.project_root, "decision")

        self.assertEqual(completed_process.returncode, 1)
        self.assertIn("run /workflow:init first", completed_process.stderr.decode("utf-8"))
        self.assertEqual(_list_created_files(self.project_root), [])

    def test_backlog_is_created_in_a_project_that_keeps_decisions(self) -> None:
        """A project with only the decision ledger still gets its backlog on the first add."""
        decisions_path = self.project_root / DECISIONS_RELATIVE_PATH
        decisions_path.parent.mkdir(parents=True)
        decisions_path.write_bytes(DECISIONS_PREAMBLE.encode("utf-8"))

        completed_process = _run_add(self.project_root, "backlog")

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        backlog_text = (self.project_root / BACKLOG_RELATIVE_PATH).read_bytes().decode("utf-8")
        self.assertIn("## B-001 First（P2）", backlog_text)

    def test_add_prints_the_absolute_path_of_the_ledger_it_wrote(self) -> None:
        """The output names the file written, so a wrong directory is visible at a glance."""
        decisions_path = self.project_root / DECISIONS_RELATIVE_PATH
        decisions_path.parent.mkdir(parents=True)
        decisions_path.write_bytes(DECISIONS_PREAMBLE.encode("utf-8"))

        completed_process = _run_add(self.project_root, "backlog")

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        printed_paths = [
            Path(line.strip()[len("in "):])
            for line in completed_process.stdout.decode("utf-8").splitlines()
            if line.strip().startswith("in ")
        ]
        self.assertEqual(printed_paths, [self.project_root / BACKLOG_RELATIVE_PATH])


if __name__ == "__main__":
    unittest.main()
