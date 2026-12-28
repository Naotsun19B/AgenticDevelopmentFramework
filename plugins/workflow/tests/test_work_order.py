"""WorkOrder.md stays in step with the registries.

The order document lists every open entry once. These tests run the registry
script as the skills do (a subprocess with the project root as the working
directory) and check that the commands which change the registries also tick,
park and rename the lines of the order, and that audit reports every way the
order disagrees with the registries.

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

# Directory of the registries and the order, relative to the project root.
KNOWLEDGE_PATH: Final = Path(".ai-work") / "Knowledge"

# The open-decision registry, relative to the project root.
DECISIONS_PATH: Final = KNOWLEDGE_PATH / "DecisionsTbd.md"

# The work-item registry, relative to the project root.
BACKLOG_PATH: Final = KNOWLEDGE_PATH / "Backlog.md"

# The order document, relative to the project root.
WORK_ORDER_PATH: Final = KNOWLEDGE_PATH / "WorkOrder.md"

# A decision record that exists in the project, for closing a decision against.
ADR_RELATIVE_PATH: Final = ".ai-work/ADRs/2026-01-01-Decided.md"

# A decision registry with one open entry.
DECISIONS_TEXT: Final = "# DecisionsTbd\n\n---\n\n## D-001 First decision（P1）\n\n- body\n\n---\n\n"

# A work-item registry with three open entries, two of which the order bundles on one line.
BACKLOG_TEXT: Final = (
    "# Backlog\n\n---\n\n"
    "## B-001 Bundled one（P1）\n\n- body\n\n---\n\n"
    "## B-002 Bundled two（P1）\n\n- body\n\n---\n\n"
    "## B-003 Third（P2）\n\n- body\n\n---\n\n"
)

# An order that owns every open entry above exactly once.
WORK_ORDER_TEXT: Final = (
    "# WorkOrder\n"
    "\n"
    "<!-- example, not an entry:\n"
    "- [ ] B-099 Example\n"
    "-->\n"
    "\n"
    "## 1. 作業順\n"
    "\n"
    "### Stage A\n"
    "- [ ] Specs approval\n"
    "- [ ] D-001 First decision\n"
    "- [ ] B-001 / B-002 Bundle（前提: D-001）\n"
    "- [ ] B-003 Third（並行可）\n"
    "\n"
    "次へ進む条件: done\n"
    "\n"
    "---\n"
    "\n"
    "## 2. 未配置\n"
    "\n"
    "---\n"
    "\n"
    "## 3. 順序の外\n"
    "| ID | 扱い |\n"
    "|---|---|\n"
)


def _run_registry(project_root: Path, *arguments: str, stdin_text: str = "") -> subprocess.CompletedProcess[bytes]:
    """Run the registry script with the project root as its working directory."""
    return subprocess.run(
        [sys.executable, str(SCRIPT_PATH), *arguments],
        cwd=project_root,
        input=stdin_text.encode("utf-8"),
        capture_output=True,
        check=False,
    )


def _write(project_root: Path, relative_path: Path | str, text: str) -> None:
    """Write a file with LF line endings, creating its directory."""
    file_path = project_root / relative_path
    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_bytes(text.encode("utf-8"))


def _read(project_root: Path, relative_path: Path) -> str:
    """Read a file as written, without newline translation."""
    return (project_root / relative_path).read_bytes().decode("utf-8")


def _set_up_project(project_root: Path, work_order_text: str = WORK_ORDER_TEXT) -> None:
    """Lay out both ledgers, an ADR to close decisions with, and the order."""
    _write(project_root, DECISIONS_PATH, DECISIONS_TEXT)
    _write(project_root, BACKLOG_PATH, BACKLOG_TEXT)
    _write(project_root, ADR_RELATIVE_PATH, "# Decided\n")
    _write(project_root, WORK_ORDER_PATH, work_order_text)


def _output(completed_process: subprocess.CompletedProcess[bytes]) -> str:
    """Both output streams of a run, decoded, with the console's CRLF line endings folded to LF."""
    output = completed_process.stdout.decode("utf-8") + completed_process.stderr.decode("utf-8")

    return output.replace("\r\n", "\n")


class WorkOrderTests(unittest.TestCase):
    """The order document after each registry command, and what audit says about it."""

    def setUp(self) -> None:
        """Create an empty directory that stands in for the project root."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory the script runs in as the project root.
        self.project_root = Path(temporary_directory.name).resolve()

    def test_order_that_owns_every_open_entry_passes_audit(self) -> None:
        """The example inside the comment is not an entry, so nothing is unknown or missing."""
        _set_up_project(self.project_root)

        completed_process = _run_registry(self.project_root, "audit")

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        self.assertIn("work order in step", _output(completed_process))

    def test_project_without_a_work_order_is_audited_as_before(self) -> None:
        """The order document is optional; its absence is not a violation."""
        _set_up_project(self.project_root)
        (self.project_root / WORK_ORDER_PATH).unlink()

        completed_process = _run_registry(self.project_root, "audit")

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        self.assertNotIn("work order", _output(completed_process))

    def test_add_parks_the_new_entry_in_the_unplaced_section(self) -> None:
        """A new filing lands at the end of 未配置, and the order passes audit again."""
        _set_up_project(self.project_root)

        completed_process = _run_registry(
            self.project_root,
            "add",
            "--kind",
            "backlog",
            "--title",
            "New work",
            "--priority",
            "P2",
            "--body-file",
            "-",
            stdin_text="- body\n",
        )

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        self.assertIn("## 2. 未配置\n\n- B-004 New work\n\n---\n", _read(self.project_root, WORK_ORDER_PATH))
        self.assertEqual(_run_registry(self.project_root, "audit").returncode, 0)

    def test_add_creates_the_unplaced_section_in_front_of_the_outside_section(self) -> None:
        """An order written without 未配置 gets one, placed before 順序の外."""
        _set_up_project(self.project_root, WORK_ORDER_TEXT.replace("## 2. 未配置\n\n---\n\n", ""))

        completed_process = _run_registry(
            self.project_root,
            "add",
            "--title",
            "New decision",
            "--priority",
            "P1",
            "--body-file",
            "-",
            stdin_text="- body\n",
        )

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        self.assertIn(
            "## 未配置\n\n- D-002 New decision\n\n## 3. 順序の外\n",
            _read(self.project_root, WORK_ORDER_PATH),
        )

    def test_close_ticks_a_bundle_only_once_every_id_on_it_closed(self) -> None:
        """A partly closed bundle stays open; closing its last ID ticks it."""
        _set_up_project(self.project_root)

        first_close = _run_registry(self.project_root, "close", "B-001", "--commit", "abcdef1")
        self.assertEqual(first_close.returncode, 0, _output(first_close))
        self.assertIn("- [ ] B-001 / B-002 Bundle", _read(self.project_root, WORK_ORDER_PATH))

        second_close = _run_registry(self.project_root, "close", "B-002", "--commit", "abcdef2")
        self.assertEqual(second_close.returncode, 0, _output(second_close))
        self.assertIn("- [x] B-001 / B-002 Bundle", _read(self.project_root, WORK_ORDER_PATH))
        self.assertEqual(_run_registry(self.project_root, "audit").returncode, 0)

    def test_close_removes_an_entry_that_was_still_unplaced(self) -> None:
        """未配置 lists open entries only, so a closed one leaves it."""
        _set_up_project(self.project_root, WORK_ORDER_TEXT.replace("- [ ] B-003 Third（並行可）\n", ""))
        self.assertEqual(_run_registry(self.project_root, "audit", "--fix").returncode, 0)
        self.assertIn("- B-003 Third", _read(self.project_root, WORK_ORDER_PATH))

        completed_process = _run_registry(self.project_root, "close", "B-003", "--commit", "abcdef3")

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        self.assertNotIn("B-003", _read(self.project_root, WORK_ORDER_PATH))

    def test_migrate_renames_the_id_on_the_line_that_owns_it(self) -> None:
        """The entry keeps its place in the order under its new ID."""
        _set_up_project(self.project_root)

        completed_process = _run_registry(self.project_root, "migrate", "D-001")

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        work_order_text = _read(self.project_root, WORK_ORDER_PATH)
        self.assertIn("- [ ] B-004 First decision\n", work_order_text)
        # The reference later on the bundle line is not ownership and is left as written.
        self.assertIn("（前提: D-001）", work_order_text)
        self.assertEqual(_run_registry(self.project_root, "audit").returncode, 0)

    def test_audit_reports_what_it_cannot_repair(self) -> None:
        """A ticked open entry, a duplicate owner and an unknown ID need a reader's judgement."""
        broken_text = (
            WORK_ORDER_TEXT
            .replace("- [ ] D-001 First decision", "- [x] D-001 First decision")
            .replace(
                "- [ ] B-003 Third（並行可）\n",
                "- [ ] B-003 Third（並行可）\n- [ ] B-003 Again\n- [ ] B-050 Gone\n",
            )
        )
        _set_up_project(self.project_root, broken_text)

        completed_process = _run_registry(self.project_root, "audit", "--fix")

        self.assertEqual(completed_process.returncode, 1)
        output = _output(completed_process)
        self.assertIn("is ticked but D-001 is still open", output)
        self.assertIn("B-003 is owned by more than one line", output)
        self.assertIn("owns B-050, which neither registry holds", output)

    def test_audit_fix_repairs_the_mechanical_disagreements(self) -> None:
        """A missing open entry is parked and an unticked closed line is ticked."""
        _set_up_project(self.project_root, WORK_ORDER_TEXT.replace("- [ ] B-003 Third（並行可）\n", ""))

        report = _run_registry(self.project_root, "audit")
        self.assertEqual(report.returncode, 1)
        self.assertIn("needs repair: parked B-003", _output(report))

        repair = _run_registry(self.project_root, "audit", "--fix")
        self.assertEqual(repair.returncode, 0, _output(repair))
        self.assertIn("- B-003 Third", _read(self.project_root, WORK_ORDER_PATH))

    def test_approved_stage_takes_priority_only_while_open(self) -> None:
        """Keep review pending and offer the approved stage's command."""
        pending = "## 作業順\n### Stage A\n- [ ] Fab review\n### Stage B（先行着手承認済み）\n- [ ] B-001\n"
        _set_up_project(self.project_root, pending)
        output = _output(_run_registry(self.project_root, "work-order"))
        self.assertIn("current stage: Stage B\n", output)
        self.assertIn("-> /workflow:discuss-draft B-001", output)
        self.assertNotIn("next: - [ ] Fab review", output)
        self.assertIn("0/1 Stage A", output)

        finished = pending.replace("[ ] B-001", "[x] B-001")
        (self.project_root / WORK_ORDER_PATH).write_text(finished, encoding="utf-8", newline="\n")
        self.assertIn("current stage: Stage A", _output(_run_registry(self.project_root, "work-order")))

    def test_work_order_offers_the_first_open_step_and_the_parallel_ones(self) -> None:
        """Within the current stage, the first unticked step and every parallel step are next."""
        _set_up_project(self.project_root)
        (self.project_root / ".ai-work" / "Features" / "B-003-ThirdFeature").mkdir(parents=True)

        completed_process = _run_registry(self.project_root, "work-order")

        self.assertEqual(completed_process.returncode, 0, _output(completed_process))
        output = _output(completed_process)
        self.assertIn("current stage: Stage A", output)
        self.assertIn("next: - [ ] Specs approval", output)
        self.assertNotIn("next: - [ ] D-001", output)
        self.assertIn("in progress as .ai-work/Features/B-003-ThirdFeature", output)
        self.assertIn("0/4 Stage A", output)

    def test_work_order_recognizes_a_later_number_in_a_bundle(self) -> None:
        """A sorted directory prefix may put the first open work item last."""
        _set_up_project(self.project_root, "## 作業順\n### Stage A\n- [ ] B-003 / B-001\n")
        feature = Path(".ai-work") / "Features" / "B-001-003-Example"
        (self.project_root / feature).mkdir(parents=True)
        output = _output(_run_registry(self.project_root, "work-order"))
        self.assertIn(f"in progress as {feature.as_posix()}", output)

    def test_work_order_recommends_the_command_for_the_first_open_id(self) -> None:
        """A bundle is taken up as one feature from its first ID that is still open."""
        _set_up_project(self.project_root, WORK_ORDER_TEXT.replace("- [ ] Specs approval\n", "- [x] Specs approval\n"))
        self.assertEqual(_run_registry(self.project_root, "close", "D-001", "--adr", ADR_RELATIVE_PATH).returncode, 0)
        self.assertEqual(_run_registry(self.project_root, "close", "B-001", "--commit", "abcdef1").returncode, 0)

        completed_process = _run_registry(self.project_root, "work-order")

        self.assertIn("-> /workflow:discuss-draft B-002\n", _output(completed_process))

    def test_work_order_recommends_every_open_id_of_a_bundle(self) -> None:
        """A bundle with several open IDs passes them all, joined with " / " as the line writes them."""
        _set_up_project(self.project_root, WORK_ORDER_TEXT.replace("- [ ] Specs approval\n", "- [x] Specs approval\n"))
        self.assertEqual(_run_registry(self.project_root, "close", "D-001", "--adr", ADR_RELATIVE_PATH).returncode, 0)

        completed_process = _run_registry(self.project_root, "work-order")

        self.assertIn("-> /workflow:discuss-draft B-001 / B-002\n", _output(completed_process))


if __name__ == "__main__":
    unittest.main()
