"""Checkpoints follow implementation rounds, not the working tree.

These tests run the script as the skills do (a subprocess with the project root
as the working directory) against a real git repository, because the point of the
script is to tell one round's changes from everything else in that repository.
Asking and judging the questions belongs to the skills and is not covered here.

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
from typing import Any, Final

# The script under test, in the pack's scripts directory beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "scripts" / "understanding_sync.py"

# Name of the feature every test works on.
FEATURE: Final = "Sample"

# Directory of that feature's documents, relative to the project root.
FEATURE_PATH: Final = Path(".ai-work") / "Features" / FEATURE

# A behavior document whose revision table holds only the row of its first version.
BEHAVIOR_TEXT: Final = (
    "# Sample\n\n## 7. 改訂記録\n\n"
    "| 日付 | 変更内容 | 理由 | 関連ログ |\n|---|---|---|---|\n"
    "| 2026-01-01 | 初版作成 | finalize-draft | - |\n"
)


class UnderstandingSyncTestCase(unittest.TestCase):
    """A project to run the script in, and the steps the tests share."""

    def setUp(self) -> None:
        """Create a project with one commit, a feature and no finished work."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary project root: a git repository with one commit and one feature.
        self.project = Path(temporary_directory.name).resolve()

        (self.project / FEATURE_PATH).mkdir(parents=True)
        (self.project / FEATURE_PATH / "Behavior.md").write_text(BEHAVIOR_TEXT, encoding="utf-8")
        self.write_tasks(unfinished=("T-101", "T-102"))
        self.write_source("stable.py", "stable\n")
        self.git("init")
        self.git("config", "user.email", "test@example.com")
        self.git("config", "user.name", "Test")
        self.git("add", "stable.py")
        self.git("commit", "-m", "initial")

    def run_sync(self, *arguments: str, stdin: str | None = None) -> subprocess.CompletedProcess[str]:
        """Run the script from the project root."""
        return subprocess.run(
            (sys.executable, str(SCRIPT_PATH), *arguments),
            cwd=self.project,
            capture_output=True,
            encoding="utf-8",
            input=stdin,
            check=False,
        )

    def sync_json(self, *arguments: str) -> dict[str, Any]:
        """Run a command that must succeed and return its JSON output."""
        completed = self.run_sync(*arguments)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        return json.loads(completed.stdout)

    def gate(self) -> tuple[int, dict[str, Any]]:
        """Return the exit code and the report of the gate."""
        completed = self.run_sync("gate", FEATURE)
        return completed.returncode, json.loads(completed.stdout)

    def git(self, *arguments: str) -> None:
        """Run a git command that must succeed."""
        subprocess.run(("git", *arguments), cwd=self.project, check=True, capture_output=True)

    def write_tasks(self, *finished: str, unfinished: tuple[str, ...] = ()) -> None:
        """Write the task checklist."""
        lines = ["# Tasks: Sample", "", "## Phase 1: Work", ""]
        lines.extend(f"- [x] {task}: done" for task in finished)
        lines.extend(f"- [ ] {task}: open" for task in unfinished)
        lines.append("- [x] G-101: gates never count as tasks")
        (self.project / FEATURE_PATH / "Tasks.md").write_text("\n".join(lines) + "\n", encoding="utf-8")

    def add_decision(self, number: int, title: str) -> None:
        """Append one entry to the decision log."""
        with open(self.project / FEATURE_PATH / "Decisions.md", "a", encoding="utf-8") as handle:
            handle.write(f"### DEC-{number:03d}: {title}\n- フェーズ: implement\n\n")

    def write_source(self, name: str, text: str) -> None:
        """Write one file of the implementation."""
        (self.project / name).write_text(text, encoding="utf-8")

    def finish_first_round(self) -> str:
        """Run an implementation round with an uncommitted change and return its checkpoint."""
        identifier = self.sync_json("begin", FEATURE)["checkpoint"]
        self.write_source("first.py", "first\n")
        self.write_tasks("T-101", "T-102")
        self.add_decision(1, "First design choice")
        self.sync_json("close", FEATURE)
        return identifier

    def send_back(self, identifier: str) -> None:
        """Mark a checkpoint as a mismatch that implementation has to fix."""
        self.sync_json(
            "set",
            FEATURE,
            identifier,
            "needs-resolution",
            "--route",
            "implement",
            "--reason",
            "results are kept forever by intent",
        )

    def checkpoint_report(self, identifier: str) -> dict[str, Any]:
        """Return what the gate says about one checkpoint."""
        checkpoints = self.gate()[1]["checkpoints"]
        return next(item for item in checkpoints if item["checkpoint"] == identifier)

    def add_test_decision(self, number: int, title: str, *fields: str, heading_marks: str = "###") -> None:
        """Append one test round entry with the given extra fields to the decision log.

        The heading level is the specified one unless heading_marks says otherwise.
        """
        lines = [f"{heading_marks} DEC-{number:03d}: {title}", "- フェーズ: test", *fields, ""]
        with open(self.project / FEATURE_PATH / "Decisions.md", "a", encoding="utf-8") as handle:
            handle.write("\n".join(lines) + "\n")

    def pass_first_round_and_start_test(self) -> str:
        """Settle the first round and start a test round, returning its checkpoint."""
        self.sync_json("set", FEATURE, self.finish_first_round(), "completed")
        self.assertEqual(self.gate()[0], 0)
        return self.sync_json("begin", FEATURE, "--round", "test")["checkpoint"]


class ImplementationRoundTests(UnderstandingSyncTestCase):
    """Checkpoints of implementation rounds: their scope, their states and resuming them."""

    def test_gate_passes_before_any_round(self) -> None:
        """Gate passes before any round."""
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["status"], "ok")

    def test_first_round_scope_lists_its_work_and_blocks_the_gate(self) -> None:
        """First round scope lists its work and blocks the gate."""
        identifier = self.sync_json("begin", FEATURE)["checkpoint"]
        self.assertEqual(identifier, "R-001")
        self.write_source("first.py", "first\n")
        self.write_tasks("T-101", "T-102")
        self.add_decision(1, "First design choice")

        code, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual(report["status"], "required")

        closed = self.sync_json("close", FEATURE)
        scope = closed["scope"]
        self.assertEqual(scope["tasks"], ["T-101", "T-102"])
        self.assertEqual(scope["decisions"], ["DEC-001: First design choice"])
        self.assertEqual(list(scope["files"]), ["first.py"])
        self.assertIs(closed["has_record"], False)

    def test_workflow_documents_are_not_implementation(self) -> None:
        """Workflow documents are not implementation."""
        self.sync_json("begin", FEATURE)
        self.write_tasks("T-101")
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(scope["files"], {})

    def test_completed_checkpoint_opens_the_gate(self) -> None:
        """Completed checkpoint opens the gate."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["open"], [])

    def test_skip_needs_no_reason_and_opens_the_gate(self) -> None:
        """Skip needs no reason and opens the gate."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "skipped")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["checkpoints"][0]["state"], "skipped")

    def test_auto_pass_needs_a_reason_and_stays_distinct_from_skip(self) -> None:
        """Auto pass needs a reason and stays distinct from skip."""
        identifier = self.finish_first_round()
        refused = self.run_sync("set", FEATURE, identifier, "auto-passed")
        self.assertEqual(refused.returncode, 2)

        self.sync_json("set", FEATURE, identifier, "auto-passed", "--reason", "log wording only")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["checkpoints"][0]["state"], "auto-passed")
        self.assertEqual(report["checkpoints"][0]["reason"], "log wording only")

    def test_second_round_excludes_the_uncommitted_work_before_it(self) -> None:
        """Second round excludes the uncommitted work before it."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")

        # A fix of the test round, uncommitted when the next implementation round starts.
        self.write_source("test_round_fix.py", "fixed during the test round\n")
        self.write_tasks("T-101", "T-102", unfinished=("T-103",))

        second = self.sync_json("begin", FEATURE)["checkpoint"]
        self.assertEqual(second, "R-002")
        self.write_source("second.py", "second\n")
        self.write_tasks("T-101", "T-102", "T-103")
        self.add_decision(2, "Second design choice")

        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(scope["tasks"], ["T-103"])
        self.assertEqual(scope["decisions"], ["DEC-002: Second design choice"])
        self.assertEqual(list(scope["files"]), ["second.py"])

    def test_committing_between_rounds_does_not_leak_into_the_next_scope(self) -> None:
        """Committing between rounds does not leak into the next scope."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.git("add", "first.py")
        self.git("commit", "-m", "first round")

        self.sync_json("begin", FEATURE)
        self.write_source("first.py", "first, changed again\n")
        self.git("add", "first.py")
        self.git("commit", "-m", "second round")
        self.write_source("second.py", "second\n")

        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(sorted(scope["files"]), ["first.py", "second.py"])

    def test_file_changed_again_in_a_later_round_is_in_its_scope(self) -> None:
        """File changed again in a later round is in its scope."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.sync_json("begin", FEATURE)
        self.write_source("first.py", "first, changed by the fix\n")
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(list(scope["files"]), ["first.py"])

    def test_reopened_task_counts_for_the_round_that_redoes_it(self) -> None:
        """Reopened task counts for the round that redoes it."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.write_tasks("T-101", unfinished=("T-102",))
        self.sync_json("begin", FEATURE)
        self.write_tasks("T-101", "T-102")
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(scope["tasks"], ["T-102"])

    def test_behavior_revision_rows_of_the_round_are_reported(self) -> None:
        """Behavior revision rows of the round are reported."""
        self.sync_json("begin", FEATURE)
        with open(self.project / FEATURE_PATH / "Behavior.md", "a", encoding="utf-8") as handle:
            handle.write("| 2026-01-02 | 流れB追加 | 判明 | DEC-001 |\n")

        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(scope["behavior_changes"], ["| 2026-01-02 | 流れB追加 | 判明 | DEC-001 |"])

    def test_round_with_no_change_reports_an_empty_scope(self) -> None:
        """Round with no change reports an empty scope."""
        self.sync_json("begin", FEATURE)
        self.assertIs(self.sync_json("close", FEATURE)["scope"]["is_empty"], True)

    def test_begin_is_idempotent_while_the_round_runs(self) -> None:
        """Begin is idempotent while the round runs."""
        first = self.sync_json("begin", FEATURE)
        self.write_source("partial.py", "partial work of an interrupted session\n")
        second = self.sync_json("begin", FEATURE)
        self.assertEqual(first["checkpoint"], second["checkpoint"])
        self.assertEqual(second["action"], "continued")

        # The baseline stays the first one, so the interrupted work remains in scope.
        self.assertEqual(list(self.sync_json("close", FEATURE)["scope"]["files"]), ["partial.py"])

    def test_close_is_idempotent_and_keeps_the_frozen_scope(self) -> None:
        """Close is idempotent and keeps the frozen scope."""
        self.finish_first_round()
        first = self.sync_json("close", FEATURE)
        self.write_source("later.py", "written after the round\n")
        second = self.sync_json("close", FEATURE)
        self.assertEqual(first["scope"], second["scope"])

    def test_unanswered_checkpoint_absorbs_a_new_round(self) -> None:
        """Unanswered checkpoint absorbs a new round."""
        self.finish_first_round()
        action = self.sync_json("begin", FEATURE)
        self.assertEqual(action, {"action": "continued", "checkpoint": "R-001"})
        self.write_source("second.py", "second\n")
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(sorted(scope["files"]), ["first.py", "second.py"])

    def test_resume_finds_recorded_answers_and_does_not_lose_them(self) -> None:
        """Resume finds recorded answers and does not lose them."""
        identifier = self.finish_first_round()
        body = "### 質問と回答\n\nQ1. 切断時の扱い\n- 回答: 継続する\n"
        self.assertEqual(self.run_sync("record", FEATURE, identifier, "--body-file", "-", stdin=body).returncode, 0)

        # A second record after an interruption, then a fresh session reading the state.
        self.assertEqual(self.run_sync("record", FEATURE, identifier, "--body-file", "-", stdin=body).returncode, 0)
        closed = self.sync_json("close", FEATURE)
        self.assertIs(closed["has_record"], True)
        document = (self.project / FEATURE_PATH / "Understanding.md").read_text(encoding="utf-8")
        self.assertEqual(document.count("Q1. 切断時の扱い"), 1)

        # New work must not merge into a checkpoint that already holds answers.
        self.assertEqual(self.sync_json("begin", FEATURE)["checkpoint"], "R-002")
        self.assertEqual(self.gate()[1]["open"], ["R-001", "R-002"])
        self.assertEqual(self.sync_json("close", FEATURE)["checkpoint"], "R-001")

    def test_answered_checkpoint_is_never_open_again(self) -> None:
        """Answered checkpoint is never open again."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.assertIsNone(self.sync_json("close", FEATURE)["checkpoint"])
        self.assertEqual(self.run_sync("set", FEATURE, identifier, "skipped").returncode, 2)

        # Repeating the same state after a resume is harmless.
        self.sync_json("set", FEATURE, identifier, "completed")


class MismatchTests(UnderstandingSyncTestCase):
    """A checkpoint sent back to implementation, and the round that fixes it."""

    def test_starting_the_fix_round_links_the_mismatch_without_settling_it(self) -> None:
        """Starting the fix round links the mismatch without settling it."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        code, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual(report["status"], "blocked")

        self.assertEqual(self.sync_json("begin", FEATURE)["checkpoint"], "R-002")
        code, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual(report["status"], "blocked")
        self.assertEqual(report["blocked"], [identifier])
        self.assertEqual(self.checkpoint_report(identifier)["state"], "needs-resolution")
        self.assertEqual(self.checkpoint_report(identifier)["successor"], "R-002")

    def test_interrupted_fix_round_keeps_the_mismatch_unresolved(self) -> None:
        """Interrupted fix round keeps the mismatch unresolved."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE)
        self.write_source("partial_fix.py", "half of the fix\n")

        # A new session resumes the same round, and nothing may settle the mismatch meanwhile.
        self.assertEqual(self.sync_json("begin", FEATURE), {"action": "continued", "checkpoint": "R-002"})
        refused = self.run_sync("set", FEATURE, identifier, "completed")
        self.assertEqual(refused.returncode, 2)
        self.assertIn("R-002", refused.stderr)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "needs-resolution")
        self.assertEqual(self.gate()[1]["blocked"], [identifier])

    def test_mismatch_cannot_be_settled_before_any_fix_round(self) -> None:
        """Mismatch cannot be settled before any fix round."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.assertEqual(self.run_sync("set", FEATURE, identifier, "completed").returncode, 2)

    def test_finished_fix_and_confirmation_settle_the_mismatch(self) -> None:
        """Finished fix and confirmation settle the mismatch."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE)
        self.write_source("fix.py", "the fix\n")

        closed = self.sync_json("close", FEATURE)
        self.assertEqual(closed["checkpoint"], "R-002")
        self.assertEqual(
            closed["resolves"],
            [{"checkpoint": identifier, "reason": "results are kept forever by intent"}],
        )
        self.assertEqual(list(closed["scope"]["files"]), ["fix.py"])

        self.sync_json("set", FEATURE, identifier, "completed", "--reason", "confirmed in R-002")
        self.sync_json("set", FEATURE, "R-002", "completed")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "completed")
        self.assertEqual(self.checkpoint_report(identifier)["successor"], "R-002")

    def test_fix_round_cannot_auto_pass_while_its_mismatch_is_open(self) -> None:
        """Fix round cannot auto pass while its mismatch is open."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE)
        self.sync_json("close", FEATURE)
        self.assertEqual(self.run_sync("set", FEATURE, "R-002", "auto-passed", "--reason", "tiny").returncode, 2)

    def test_failed_fix_goes_to_the_next_round_without_duplicating_links(self) -> None:
        """Failed fix goes to the next round without duplicating links."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE)
        self.sync_json("close", FEATURE)

        # The check found the mismatch still there, so the same checkpoint is sent back again.
        self.sync_json("set", FEATURE, identifier, "needs-resolution", "--reason", "still kept for one hour")
        self.sync_json("set", FEATURE, "R-002", "completed")
        self.assertEqual(self.checkpoint_report(identifier)["reason"], "still kept for one hour")

        self.assertEqual(self.sync_json("begin", FEATURE)["checkpoint"], "R-003")
        self.assertEqual(self.sync_json("begin", FEATURE)["checkpoint"], "R-003")
        self.assertEqual(self.checkpoint_report(identifier)["successor"], "R-003")
        self.assertEqual(self.checkpoint_report(identifier)["state"], "needs-resolution")

    def test_human_can_accept_the_implementation_instead_of_a_fix(self) -> None:
        """Human can accept the implementation instead of a fix."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.assertEqual(self.run_sync("set", FEATURE, identifier, "completed", "--route", "decide").returncode, 2)
        self.sync_json("set", FEATURE, identifier, "completed", "--route", "decide", "--reason", "keep as built")
        self.assertEqual(self.gate()[0], 0)

    def test_skipping_the_check_of_a_fix_defers_the_mismatch_visibly(self) -> None:
        """Skipping the check of a fix defers the mismatch visibly."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE)
        self.sync_json("close", FEATURE)
        self.sync_json("set", FEATURE, "R-002", "skipped")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "deferred")
        self.assertIn("R-002", self.checkpoint_report(identifier)["reason"])
        self.assertEqual(report["blocked"], [])


class TestRoundCheckpointTests(UnderstandingSyncTestCase):
    """Checkpoints of test rounds: when they ask, when they pass on their own."""

    def test_behavior_change_during_a_test_round_needs_a_sync(self) -> None:
        """Behavior change during a test round needs a sync."""
        identifier = self.pass_first_round_and_start_test()
        self.write_source("first.py", "changed meaning\n")
        self.add_test_decision(2, "Retry stops after three tries", "- Behavior 更新: 5. うまくいかないときの挙動")
        with open(self.project / FEATURE_PATH / "Behavior.md", "a", encoding="utf-8") as handle:
            handle.write("| 2026-01-02 | 再試行の上限 | テストで判明 | DEC-002 |\n")

        closed = self.sync_json("close", FEATURE)
        self.assertEqual(closed["checkpoint"], identifier)
        self.assertEqual(closed["origin"], "test")
        self.assertEqual(closed["auto_passed"], [])
        self.assertIs(closed["scope"]["needs_sync"], True)
        self.assertEqual(closed["scope"]["significant_decisions"], ["DEC-002: Retry stops after three tries"])

        # The scope stays with the test round: the first round's work is not asked again.
        self.assertEqual(closed["scope"]["tasks"], [])
        self.assertEqual(closed["scope"]["decisions"], ["DEC-002: Retry stops after three tries"])
        self.assertEqual(list(closed["scope"]["files"]), ["first.py"])
        self.assertEqual(self.gate()[1]["status"], "required")

    def test_requested_check_of_an_autonomous_decision_needs_a_sync(self) -> None:
        """Requested check of an autonomous decision needs a sync."""
        self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Chose eager loading", "- Behavior 更新: なし", "- 認識同期: 要")
        closed = self.sync_json("close", FEATURE)
        self.assertIs(closed["scope"]["needs_sync"], True)
        self.assertIsNotNone(closed["checkpoint"])

    def test_decision_with_a_second_level_heading_is_still_counted(self) -> None:
        """Decision with a second level heading is still counted."""
        self.pass_first_round_and_start_test()
        decision_number = 2
        decision_title = "Kept the old error code"
        self.add_test_decision(
            decision_number,
            decision_title,
            "- Behavior 更新: なし",
            "- 認識同期: 要",
            heading_marks="##",
        )

        closed = self.sync_json("close", FEATURE)
        self.assertIsNotNone(closed["checkpoint"])
        self.assertEqual(
            closed["scope"]["significant_decisions"],
            [f"DEC-{decision_number:03d}: {decision_title}"],
        )

    def test_ordinary_fix_during_a_test_round_passes_without_a_question(self) -> None:
        """Ordinary fix during a test round passes without a question."""
        identifier = self.pass_first_round_and_start_test()
        self.write_source("first.py", "bug fixed\n")
        self.add_test_decision(2, "Off by one in the loop", "- Behavior 更新: なし")

        closed = self.sync_json("close", FEATURE)
        self.assertEqual(closed, {"auto_passed": [identifier], "checkpoint": None})
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "auto-passed")
        self.assertTrue(self.checkpoint_report(identifier)["reason"])
        self.assertEqual(report["open"], [])

    def test_test_round_without_changes_leaves_no_record(self) -> None:
        """Test round without changes leaves no record."""
        self.pass_first_round_and_start_test()
        self.assertIsNone(self.sync_json("close", FEATURE)["checkpoint"])
        self.assertEqual([item["checkpoint"] for item in self.gate()[1]["checkpoints"]], ["R-001"])

    def test_implementation_round_is_never_auto_passed_by_the_script(self) -> None:
        """Implementation round is never auto passed by the script."""
        closed = self.sync_json("begin", FEATURE)
        self.sync_json("close", FEATURE)
        self.assertEqual(self.checkpoint_report(closed["checkpoint"])["state"], "pending")

    def test_interrupted_test_round_does_not_block_its_own_rerun(self) -> None:
        """Interrupted test round does not block its own rerun."""
        identifier = self.pass_first_round_and_start_test()
        self.write_source("first.py", "changed\n")
        self.assertEqual(self.gate()[0], 0)
        self.assertEqual(
            self.sync_json("begin", FEATURE, "--round", "test"),
            {"action": "continued", "checkpoint": identifier},
        )

    def test_answered_test_checkpoint_is_not_asked_again(self) -> None:
        """Answered test checkpoint is not asked again."""
        identifier = self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Chose eager loading", "- 認識同期: 要")
        self.sync_json("close", FEATURE)
        body = "### 質問と回答\n\nQ1. 読み込みの時期\n- 回答: 先に読む\n"
        self.assertEqual(self.run_sync("record", FEATURE, identifier, "--body-file", "-", stdin=body).returncode, 0)
        self.assertIs(self.sync_json("close", FEATURE)["has_record"], True)

        self.sync_json("set", FEATURE, identifier, "completed")
        self.assertIsNone(self.sync_json("close", FEATURE)["checkpoint"])
        self.assertEqual(self.gate()[0], 0)

    def test_skip_works_on_a_test_checkpoint(self) -> None:
        """Skip works on a test checkpoint."""
        identifier = self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Chose eager loading", "- 認識同期: 要")
        self.sync_json("close", FEATURE)
        self.sync_json("set", FEATURE, identifier, "skipped")
        self.assertEqual(self.gate()[0], 0)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "skipped")

    def test_mismatch_in_a_test_checkpoint_reuses_the_send_back(self) -> None:
        """Mismatch in a test checkpoint reuses the send back."""
        identifier = self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Chose eager loading", "- 認識同期: 要")
        self.sync_json("close", FEATURE)
        self.send_back(identifier)
        self.assertEqual(self.gate()[1]["status"], "blocked")

        fix_round = self.sync_json("begin", FEATURE)["checkpoint"]
        self.assertEqual(self.checkpoint_report(identifier)["successor"], fix_round)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "needs-resolution")

        self.assertEqual(self.sync_json("close", FEATURE)["resolves"][0]["checkpoint"], identifier)
        self.sync_json("set", FEATURE, identifier, "completed", "--reason", "confirmed")
        self.sync_json("set", FEATURE, fix_round, "completed")
        self.assertEqual(self.gate()[0], 0)

    def test_test_round_does_not_link_a_mismatch_as_its_fix(self) -> None:
        """Test round does not link a mismatch as its fix."""
        identifier = self.finish_first_round()
        self.send_back(identifier)
        self.sync_json("begin", FEATURE, "--round", "test")
        self.assertEqual(self.checkpoint_report(identifier)["successor"], "")

    def test_pending_test_checkpoint_does_not_absorb_an_implementation_round(self) -> None:
        """Pending test checkpoint does not absorb an implementation round."""
        identifier = self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Chose eager loading", "- 認識同期: 要")
        self.sync_json("close", FEATURE)
        self.assertEqual(self.sync_json("begin", FEATURE), {"action": "created", "checkpoint": "R-003"})
        self.assertEqual(self.checkpoint_report(identifier)["origin"], "test")
        self.assertEqual(self.gate()[1]["open"], [identifier, "R-003"])

    def test_gate_reports_every_checkpoint_for_the_completion_report(self) -> None:
        """Gate reports every checkpoint for the completion report."""
        first = self.finish_first_round()
        self.send_back(first)
        fix_round = self.sync_json("begin", FEATURE)["checkpoint"]
        self.sync_json("close", FEATURE)
        self.sync_json("set", FEATURE, first, "completed", "--reason", "confirmed")
        self.sync_json("set", FEATURE, fix_round, "completed")

        quiet_round = self.sync_json("begin", FEATURE, "--round", "test")["checkpoint"]
        self.add_test_decision(3, "Off by one", "- Behavior 更新: なし")
        self.sync_json("close", FEATURE)

        changed_round = self.sync_json("begin", FEATURE, "--round", "test")["checkpoint"]
        self.add_test_decision(4, "Chose eager loading", "- 認識同期: 要")
        self.sync_json("close", FEATURE)
        self.sync_json("set", FEATURE, changed_round, "needs-resolution", "--route", "decide", "--reason", "D-101")
        self.sync_json("set", FEATURE, changed_round, "deferred", "--reason", "decide later")

        code, report = self.gate()
        self.assertEqual(code, 0)
        summary = [(item["checkpoint"], item["origin"], item["state"]) for item in report["checkpoints"]]
        self.assertEqual(
            summary,
            [
                (first, "implement", "completed"),
                (fix_round, "implement", "completed"),
                (quiet_round, "test", "auto-passed"),
                (changed_round, "test", "deferred"),
            ],
        )
        self.assertEqual(self.checkpoint_report(first)["successor"], fix_round)
        self.assertEqual(self.checkpoint_report(changed_round)["reason"], "decide later")

    def test_close_settles_a_quiet_test_round_before_the_completion_report(self) -> None:
        """Close settles a quiet test round before the completion report."""
        identifier = self.pass_first_round_and_start_test()
        self.add_test_decision(2, "Off by one", "- Behavior 更新: なし")
        self.assertEqual(self.gate()[1]["open"], [])
        self.sync_json("close", FEATURE)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "auto-passed")


class GateAndRecordTests(UnderstandingSyncTestCase):
    """What the gate reports, what a record may hold, and the edges of both."""

    def test_close_on_a_feature_without_checkpoints_writes_nothing(self) -> None:
        """Close on a feature without checkpoints writes nothing."""
        self.assertEqual(self.sync_json("close", FEATURE), {"auto_passed": [], "checkpoint": None})
        self.assertFalse((self.project / FEATURE_PATH / "Understanding.md").exists())

    def test_recorded_answer_cannot_pass_for_a_state_field(self) -> None:
        """Recorded answer cannot pass for a state field."""
        identifier = self.finish_first_round()
        body = "### 質問と回答\n\n- 状態: completed\n- 理由: quoted from the answer\n"
        self.assertEqual(self.run_sync("record", FEATURE, identifier, "--body-file", "-", stdin=body).returncode, 0)
        self.assertEqual(self.checkpoint_report(identifier)["state"], "pending")
        self.assertEqual(self.checkpoint_report(identifier)["reason"], "")

    def test_document_from_before_test_rounds_reads_as_implementation(self) -> None:
        """Document from before test rounds reads as implementation."""
        identifier = self.finish_first_round()
        document_path = self.project / FEATURE_PATH / "Understanding.md"
        document = document_path.read_text(encoding="utf-8")
        document_path.write_text(document.replace("- 由来: implement\n", ""), encoding="utf-8")
        self.assertEqual(self.checkpoint_report(identifier)["origin"], "implement")

    def test_decision_route_is_not_settled_by_a_new_round(self) -> None:
        """Decision route is not settled by a new round."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "needs-resolution", "--route", "decide", "--reason", "D-101")
        self.sync_json("begin", FEATURE)
        self.assertEqual(self.gate()[1]["blocked"], [identifier])

    def test_needs_resolution_requires_reason_and_route(self) -> None:
        """Needs resolution requires reason and route."""
        identifier = self.finish_first_round()
        without_reason = self.run_sync("set", FEATURE, identifier, "needs-resolution", "--route", "decide")
        self.assertEqual(without_reason.returncode, 2)
        without_route = self.run_sync("set", FEATURE, identifier, "needs-resolution", "--reason", "x")
        self.assertEqual(without_route.returncode, 2)

    def test_deferred_passes_the_gate_and_stays_visible(self) -> None:
        """Deferred passes the gate and stays visible."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "needs-resolution", "--route", "decide", "--reason", "D-101")
        self.sync_json("set", FEATURE, identifier, "deferred", "--reason", "decide after the test round")
        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["checkpoints"][0]["state"], "deferred")
        self.assertEqual(report["checkpoints"][0]["reason"], "decide after the test round")

    def test_round_without_a_checkpoint_is_detected_and_covered_retroactively(self) -> None:
        """Round without a checkpoint is detected and covered retroactively."""
        self.write_tasks("T-101", "T-102")
        self.add_decision(1, "Made before the checkpoints existed")
        code, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual(report["status"], "missing")
        self.assertEqual(report["uncovered_tasks"], ["T-101", "T-102"])

        self.sync_json("begin", FEATURE, "--retroactive")
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertIs(scope["is_retroactive"], True)
        self.assertEqual(scope["tasks"], ["T-101", "T-102"])
        self.assertEqual(scope["decisions"], ["DEC-001: Made before the checkpoints existed"])

    def test_tasks_finished_after_a_checkpoint_are_detected(self) -> None:
        """Tasks finished after a checkpoint are detected."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.write_tasks("T-101", "T-102", "T-103")
        code, report = self.gate()
        self.assertEqual(code, 1)
        self.assertEqual(report["uncovered_tasks"], ["T-103"])

    def test_gate_reports_drift_without_failing_and_writes_nothing(self) -> None:
        """Gate reports drift without failing and writes nothing."""
        identifier = self.finish_first_round()
        self.sync_json("set", FEATURE, identifier, "completed")
        self.write_source("first.py", "changed by a test round fix\n")
        document_path = self.project / FEATURE_PATH / "Understanding.md"
        before = document_path.read_bytes()

        code, report = self.gate()
        self.assertEqual(code, 0)
        self.assertEqual(report["drifted_files"], ["first.py"])
        self.assertEqual(document_path.read_bytes(), before)

    def test_direct_route_is_out_of_scope(self) -> None:
        """Direct route is out of scope."""
        (self.project / FEATURE_PATH / "Notes.md").write_text("# Notes\n", encoding="utf-8")
        self.write_tasks("T-101")
        self.assertEqual(self.gate()[0], 0)

    def test_scope_survives_a_title_that_could_end_the_comment(self) -> None:
        """Scope survives a title that could end the comment."""
        self.sync_json("begin", FEATURE)
        self.add_decision(1, "Arrow --> inside the title")
        self.sync_json("close", FEATURE)
        scope = self.sync_json("close", FEATURE)["scope"]
        self.assertEqual(scope["decisions"], ["DEC-001: Arrow --> inside the title"])

    def test_missing_feature_is_an_error(self) -> None:
        """Missing feature is an error."""
        self.assertEqual(self.run_sync("begin", "Unknown").returncode, 2)


if __name__ == "__main__":
    unittest.main()
