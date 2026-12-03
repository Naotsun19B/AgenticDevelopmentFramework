"""Commands that write into an existing entry must keep the body as written.

`append` and `migrate` used to rebuild the entry from its non-blank lines, which
merged paragraphs, glued sub-headings to the text above them, and restyled the
separator the entry already had. These tests run the script the way the skills do
(as a subprocess, with the project root as the working directory) against entries
whose bodies contain blank lines, and compare the whole file byte for byte.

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

# Where the script reads the open-decision ledger from, relative to the project root.
DECISIONS_RELATIVE_PATH: Final = Path(".ai-work") / "Knowledge" / "DecisionsTbd.md"

# An entry whose body has a sub-heading and paragraphs split by blank lines, followed
# by the "blank line, separator, next heading" layout that hand-written ledgers use.
MULTI_PARAGRAPH_ENTRY: Final = (
    "## B-001 Entry with paragraphs（P2）\n"
    "\n"
    "First paragraph.\n"
    "\n"
    "### Sub-heading\n"
    "\n"
    "- point one\n"
    "- point two\n"
    "\n"
    "---\n"
)

# The entry after it, which every write to the first entry must leave as written.
NEXT_ENTRY: Final = (
    "## B-002 Next entry（P3）\n"
    "\n"
    "Body of the next entry.\n"
    "\n"
    "---\n"
)

# Title and separator the work-item ledger starts with, before its first entry.
LEDGER_PREAMBLE: Final = "# Backlog\n\n---\n\n"


def _run_registry(project_root: Path, *arguments: str, stdin_text: str = "") -> subprocess.CompletedProcess[bytes]:
    """Run the registry script with the project root as its working directory."""
    return subprocess.run(
        [sys.executable, str(SCRIPT_PATH), *arguments],
        cwd=project_root,
        input=stdin_text.encode("utf-8"),
        capture_output=True,
        check=False,
    )


def _write_ledger(project_root: Path, relative_path: Path, text: str) -> Path:
    """Write a ledger file with LF line endings and return its absolute path."""
    ledger_path = project_root / relative_path
    ledger_path.parent.mkdir(parents=True, exist_ok=True)
    ledger_path.write_bytes(text.encode("utf-8"))

    return ledger_path


class BodyPreservationTests(unittest.TestCase):
    """Writes into an existing entry, compared with the file as it was."""

    def setUp(self) -> None:
        """Create an empty directory that stands in for the project root."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory the script runs in as the project root.
        self.project_root = Path(temporary_directory.name).resolve()

    def test_append_inserts_only_the_new_lines(self) -> None:
        """Appending adds the new lines after the last body line and changes nothing else."""
        original_text = LEDGER_PREAMBLE + MULTI_PARAGRAPH_ENTRY + NEXT_ENTRY
        ledger_path = _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, original_text)

        completed_process = _run_registry(
            self.project_root,
            "append",
            "B-001",
            "--body-file",
            "-",
            stdin_text="- appended note\n",
        )

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        expected_text = original_text.replace("- point two\n", "- point two\n- appended note\n", 1)
        self.assertEqual(ledger_path.read_bytes().decode("utf-8"), expected_text)

    def test_append_keeps_blank_lines_inside_the_appended_text(self) -> None:
        """Blank lines inside the appended text survive; only its outer blank lines are trimmed."""
        original_text = LEDGER_PREAMBLE + MULTI_PARAGRAPH_ENTRY + NEXT_ENTRY
        ledger_path = _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, original_text)

        appended_text = "\n- note first line\n\n  continued after a blank line\n\n"
        completed_process = _run_registry(
            self.project_root,
            "append",
            "B-001",
            "--body-file",
            "-",
            stdin_text=appended_text,
        )

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        expected_text = original_text.replace(
            "- point two\n",
            "- point two\n- note first line\n\n  continued after a blank line\n",
            1,
        )
        self.assertEqual(ledger_path.read_bytes().decode("utf-8"), expected_text)

    def test_append_to_the_last_entry_of_a_file_without_a_final_newline(self) -> None:
        """The appended line starts on its own line even when the file has no final newline."""
        original_text = LEDGER_PREAMBLE + "## B-001 Last entry（P2）\n\nOnly paragraph."
        ledger_path = _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, original_text)

        completed_process = _run_registry(
            self.project_root,
            "append",
            "B-001",
            "--body-file",
            "-",
            stdin_text="- appended note\n",
        )

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        self.assertEqual(ledger_path.read_bytes().decode("utf-8"), original_text + "\n- appended note\n")

    def test_migrate_carries_the_body_with_its_blank_lines(self) -> None:
        """A migrated entry arrives in the other ledger with its paragraphs still separated."""
        _write_ledger(self.project_root, DECISIONS_RELATIVE_PATH, "# Decisions\n\n---\n\n")
        backlog_path = _write_ledger(
            self.project_root,
            BACKLOG_RELATIVE_PATH,
            LEDGER_PREAMBLE + MULTI_PARAGRAPH_ENTRY + NEXT_ENTRY,
        )

        completed_process = _run_registry(self.project_root, "migrate", "B-001")

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        self.assertNotIn("## B-001", backlog_path.read_bytes().decode("utf-8"))

        decisions_text = (self.project_root / DECISIONS_RELATIVE_PATH).read_bytes().decode("utf-8")
        original_body = "\nFirst paragraph.\n\n### Sub-heading\n\n- point one\n- point two\n"
        self.assertIn(original_body, decisions_text)


if __name__ == "__main__":
    unittest.main()
