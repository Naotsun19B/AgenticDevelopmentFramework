"""Tests of the snapshots of a work tree and of the summary of what a work request changed.

Every test makes a real git repository in a temporary folder. Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import unittest
from collections.abc import Callable

from peer_fixtures import IsolatedTestCase, initialize_repository, run_git

import work_snapshot  # noqa: E402


class SnapshotTests(IsolatedTestCase):
    """Snapshots and summaries against real repositories."""

    def setUp(self) -> None:
        """Create a repository with a few committed files."""
        super().setUp()

        # Work tree of the test repository.
        self.work_tree = self.temporary_root / "project"
        initialize_repository(
            self.work_tree,
            {
                "tracked.txt": "one\ntwo\nthree\n",
                "already.txt": "before\n",
                "obsolete.txt": "old\n",
                "src/code.txt": "code\n",
                "docs/guide.txt": "guide\n",
            },
        )

    def _write(self, relative_path: str, text: str) -> None:
        """Write a file of the work tree."""
        file_path = self.work_tree / relative_path
        file_path.parent.mkdir(parents=True, exist_ok=True)
        file_path.write_text(text, encoding="utf-8", newline="\n")

    def _summary(
        self,
        change: Callable[[], object],
        scopes: tuple[str, ...] | None = None,
    ) -> work_snapshot.ChangeSummary:
        """Take a snapshot, make the change, take another, and return the summary between them."""
        snapshot_before = work_snapshot.take_snapshot(self.work_tree)
        change()
        snapshot_after = work_snapshot.take_snapshot(self.work_tree)
        return work_snapshot.summarize_changes(self.work_tree, snapshot_before, snapshot_after, scopes)

    def test_folder_outside_git_is_not_a_work_tree(self) -> None:
        """A plain folder is not tracked, and the repository is (the control)."""
        plain_folder = self.temporary_root / "plain"
        plain_folder.mkdir()
        self.assertFalse(work_snapshot.is_git_work_tree(plain_folder))
        self.assertTrue(work_snapshot.is_git_work_tree(self.work_tree))
        self.assertIsNone(work_snapshot.repository_root(plain_folder))
        self.assertEqual(work_snapshot.repository_root(self.work_tree / "src"), self.work_tree)

    def test_nothing_changed(self) -> None:
        """A request that changes nothing has an empty summary."""
        change_summary = self._summary(lambda: None)
        self.assertEqual(change_summary.render(), "changed: 0 file(s)")

    def test_every_kind_of_change_is_named(self) -> None:
        """Modified, added, deleted and already modified paths each get their mark."""
        self._write("already.txt", "changed by the session\n")

        def _change() -> None:
            """Change the work tree as a peer would."""
            self._write("tracked.txt", "one\nTWO\nthree\nfour\n")
            self._write("new/added.txt", "new\n")
            (self.work_tree / "obsolete.txt").unlink()
            self._write("already.txt", "changed by the peer as well\n")

        change_summary = self._summary(_change)
        self.assertEqual(
            change_summary.render().splitlines(),
            [
                "changed: 4 file(s)",
                "  ~ already.txt (already modified before the request)",
                "  A new/added.txt",
                "  D obsolete.txt",
                "  M tracked.txt (+2/-1)",
            ],
        )

    def test_path_brought_back_to_its_commit_is_reported(self) -> None:
        """Undoing a change the session had made is a change of the peer too."""
        self._write("already.txt", "changed by the session\n")
        change_summary = self._summary(lambda: run_git(self.work_tree, "checkout", "--", "already.txt"))
        self.assertEqual(
            change_summary.render().splitlines(),
            [
                "changed: 1 file(s)",
                "  ~ already.txt (already modified before the request; now back to the committed state)",
            ],
        )

    def test_untouched_earlier_change_is_not_reported(self) -> None:
        """A path the session had changed and the peer left alone is not the peer's change."""
        self._write("already.txt", "changed by the session\n")
        change_summary = self._summary(lambda: self._write("tracked.txt", "one\n"))
        self.assertEqual([changed_path.path for changed_path in change_summary.changed], ["tracked.txt"])

    def test_changes_outside_the_scope_are_listed(self) -> None:
        """Paths outside every scope are listed; a folder scope covers everything below it."""

        def _change() -> None:
            """Change paths inside and outside the scope."""
            self._write("src/code.txt", "new code\n")
            self._write("src/deeper/more.txt", "more\n")
            self._write("docs/guide.txt", "new guide\n")
            self._write("srcfile.txt", "not below src\n")

        change_summary = self._summary(_change, scopes=("src", "./tracked.txt"))
        self.assertEqual(change_summary.outside_scope, ("docs/guide.txt", "srcfile.txt"))
        self.assertIn("outside scope: 2\n  docs/guide.txt\n  srcfile.txt", change_summary.render())

    def test_scope_is_relative_to_a_project_below_the_repository_root(self) -> None:
        """A project root inside the repository takes its scopes relative to itself."""
        project_root = self.work_tree / "src"
        snapshot_before = work_snapshot.take_snapshot(project_root)
        self._write("src/code.txt", "new code\n")
        self._write("docs/guide.txt", "new guide\n")
        snapshot_after = work_snapshot.take_snapshot(project_root)
        change_summary = work_snapshot.summarize_changes(project_root, snapshot_before, snapshot_after, ("code.txt",))
        self.assertEqual(change_summary.outside_scope, ("docs/guide.txt",))

    def test_no_scope_lists_nothing_outside(self) -> None:
        """Without scopes the summary has no line about them."""
        change_summary = self._summary(lambda: self._write("docs/guide.txt", "new guide\n"))
        self.assertIsNone(change_summary.outside_scope)
        self.assertNotIn("outside scope", change_summary.render())

    def test_commit_by_the_peer_is_reported(self) -> None:
        """A moved HEAD is reported, and the committed change still counts against the old HEAD."""
        head_before = run_git(self.work_tree, "rev-parse", "HEAD").strip()

        def _commit() -> None:
            """Change a file and commit it, as a peer must not."""
            self._write("tracked.txt", "one\n")
            run_git(self.work_tree, "commit", "--quiet", "-am", "made by the peer")

        change_summary = self._summary(_commit)
        head_after = run_git(self.work_tree, "rev-parse", "HEAD").strip()
        rendered_summary = change_summary.render()
        expected_line = f"HEAD moved: {head_before[:12]} -> {head_after[:12]} (the peer must not commit)"
        self.assertIn(expected_line, rendered_summary)
        self.assertIn("changed: 1 file(s)\n  M tracked.txt (+0/-2)", rendered_summary)
        self.assertEqual(change_summary.to_json()["headBefore"], head_before)

    def test_summary_knows_whether_anything_changed(self) -> None:
        """A changed path or a moved HEAD is a change; an empty summary and an untracked one are not."""
        self.assertFalse(self._summary(lambda: None).has_changes())
        self.assertTrue(self._summary(lambda: self._write("new.txt", "new\n")).has_changes())
        moved_head = work_snapshot.ChangeSummary(head_before="a" * 40, head_after="b" * 40)
        self.assertTrue(moved_head.has_changes())
        self.assertIn("(somebody else's note)", moved_head.render("somebody else's note"))
        self.assertFalse(work_snapshot.untracked_summary("(why)").has_changes())

    def test_committed_addition_and_deletion_are_listed(self) -> None:
        """Files a commit of the peer added or deleted get their marks, like uncommitted ones."""

        def _commit() -> None:
            """Add and delete files and commit both."""
            self._write("added.txt", "added\n")
            (self.work_tree / "obsolete.txt").unlink()
            run_git(self.work_tree, "add", "-A")
            run_git(self.work_tree, "commit", "--quiet", "-m", "made by the peer")

        change_summary = self._summary(_commit)
        expected_lines = ["changed: 2 file(s)", "  A added.txt", "  D obsolete.txt"]
        self.assertEqual(change_summary.render().splitlines()[:3], expected_lines)

    def test_repository_without_commits(self) -> None:
        """In a repository without a commit, new files are added and nothing has line counts."""
        empty_tree = self.temporary_root / "empty"
        initialize_repository(empty_tree, {})
        snapshot_before = work_snapshot.take_snapshot(empty_tree)
        (empty_tree / "first.txt").write_text("first\n", encoding="utf-8")
        snapshot_after = work_snapshot.take_snapshot(empty_tree)
        change_summary = work_snapshot.summarize_changes(empty_tree, snapshot_before, snapshot_after, None)
        self.assertEqual(snapshot_before.head, "")
        self.assertEqual(change_summary.render(), "changed: 1 file(s)\n  A first.txt")

    def test_summary_as_json(self) -> None:
        """The JSON form carries every path with its kind and line counts."""
        change_summary = self._summary(lambda: self._write("tracked.txt", "one\n"))
        summary_json = change_summary.to_json()
        self.assertTrue(summary_json["tracked"])
        self.assertEqual(
            summary_json["changed"],
            [
                {
                    "path": "tracked.txt",
                    "kind": "M",
                    "addedLines": 0,
                    "deletedLines": 2,
                    "binary": False,
                    "backToCommitted": False,
                },
            ],
        )
        self.assertEqual(work_snapshot.untracked_summary("(why)").to_json(), {"tracked": False, "note": "(why)"})


class StatusParsingTests(unittest.TestCase):
    """Reading the NUL-separated short status format."""

    def test_rename_keeps_the_new_path_only(self) -> None:
        """The source path that follows a rename is not taken as a path of its own."""
        status_output = "R  new name.txt\0old name.txt\0?? untracked.txt\0 M src/changed.txt\0"
        self.assertEqual(
            work_snapshot._parse_status(status_output),
            {"new name.txt": "R ", "untracked.txt": "??", "src/changed.txt": " M"},
        )

    def test_unrelated_paths_are_not_a_scope_match(self) -> None:
        """A scope matches itself and what lies below it, not a path that only starts with the same letters."""
        self.assertTrue(work_snapshot._is_in_scope("src/a.txt", ("src",)))
        self.assertTrue(work_snapshot._is_in_scope("src", ("src",)))
        self.assertFalse(work_snapshot._is_in_scope("srcfile.txt", ("src",)))
        self.assertTrue(work_snapshot._is_in_scope("anything.txt", ("",)))


if __name__ == "__main__":
    unittest.main()
