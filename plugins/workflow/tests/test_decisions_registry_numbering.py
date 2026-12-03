"""Example headings that are not entries must not take part in numbering.

The ledger templates that /workflow:init deploys show an example entry such as
`## B-001 <タイトル>（P1）` inside an HTML comment. The parser used to read it as a
real entry, so the first item filed in a fresh project became B-002. These tests
run the script as the skills do (a subprocess with the project root as the working
directory) against ledgers whose only entry-shaped headings are examples.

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

# The example block the Backlog template ends with.
COMMENTED_EXAMPLE: Final = (
    "<!-- 作業エントリを B-001 から順に追加していく。例:\n"
    "\n"
    "## B-001 <タイトル>（P1）\n"
    "\n"
    "- **背景**: TODO\n"
    "\n"
    "-->\n"
)

# An example entry shown as a fenced code block.
FENCED_EXAMPLE: Final = (
    "```\n"
    "## B-001 <タイトル>（P1）\n"
    "- **背景**: TODO\n"
    "```\n"
)

# Title and separator the work-item ledger starts with, before its first entry.
LEDGER_PREAMBLE: Final = "# Backlog\n\n---\n\n"

# Body of the entry the tests file through the add command.
NEW_BODY: Final = "- **背景**: first real entry\n"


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


def _add_backlog_entry(project_root: Path) -> subprocess.CompletedProcess[bytes]:
    """File one backlog entry titled "First" through the script's add command."""
    return _run_registry(
        project_root,
        "add",
        "--kind",
        "backlog",
        "--title",
        "First",
        "--priority",
        "P2",
        "--body-file",
        "-",
        stdin_text=NEW_BODY,
    )


class NumberingTests(unittest.TestCase):
    """The ID a new entry gets when the ledger shows example headings."""

    def setUp(self) -> None:
        """Create an empty directory that stands in for the project root."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory the script runs in as the project root.
        self.project_root = Path(temporary_directory.name).resolve()

    def test_commented_example_does_not_consume_the_first_id(self) -> None:
        """The first entry is B-001 and lands after the comment, which stays as written."""
        original_text = LEDGER_PREAMBLE + COMMENTED_EXAMPLE
        ledger_path = _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, original_text)

        completed_process = _add_backlog_entry(self.project_root)

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        ledger_text = ledger_path.read_bytes().decode("utf-8")
        # The template ends on the comment's closing line, so a blank line separates it
        # from the new heading.
        self.assertEqual(ledger_text, original_text + "\n## B-001 First（P2）\n" + NEW_BODY + "\n---\n")

    def test_fenced_example_does_not_consume_the_first_id(self) -> None:
        """A heading inside a fenced code block is not an entry either."""
        original_text = LEDGER_PREAMBLE + FENCED_EXAMPLE
        ledger_path = _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, original_text)

        completed_process = _add_backlog_entry(self.project_root)

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        ledger_text = ledger_path.read_bytes().decode("utf-8")
        self.assertTrue(ledger_text.startswith(original_text), ledger_text)
        self.assertIn("## B-001 First（P2）", ledger_text[len(original_text):])
        self.assertNotIn("## B-002", ledger_text)

    def test_real_entry_after_a_comment_is_still_counted(self) -> None:
        """Skipping example regions must not hide the entries that follow them."""
        real_entry = "## B-001 Real（P1）\n\n- body\n\n---\n\n"
        _write_ledger(
            self.project_root,
            BACKLOG_RELATIVE_PATH,
            LEDGER_PREAMBLE + COMMENTED_EXAMPLE + "\n" + real_entry,
        )

        completed_process = _add_backlog_entry(self.project_root)

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        ledger_text = (self.project_root / BACKLOG_RELATIVE_PATH).read_bytes().decode("utf-8")
        self.assertIn("## B-002 First（P2）", ledger_text)

    def test_single_line_comment_does_not_hide_the_next_entry(self) -> None:
        """A comment opened and closed on one line leaves the following heading readable."""
        text = LEDGER_PREAMBLE + "<!-- note -->\n## B-001 Real（P1）\n\n- body\n\n---\n\n"
        _write_ledger(self.project_root, BACKLOG_RELATIVE_PATH, text)

        completed_process = _add_backlog_entry(self.project_root)

        self.assertEqual(completed_process.returncode, 0, completed_process.stderr)
        ledger_text = (self.project_root / BACKLOG_RELATIVE_PATH).read_bytes().decode("utf-8")
        self.assertIn("## B-002 First（P2）", ledger_text)


if __name__ == "__main__":
    unittest.main()
