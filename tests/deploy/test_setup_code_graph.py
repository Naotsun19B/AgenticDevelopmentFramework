"""Exercise local registration, index guards and session counters without clients."""

import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "deploy"))
import setup_code_graph as setup  # noqa: E402


class SetupTests(unittest.TestCase):
    """Keep preview and repeated installation safe across clients."""

    def test_scope(self) -> None:
        """Reject a foreign root, empty index and extra labels."""
        target = {"root": str(Path.cwd()), "label": "game"}
        entry = {**target, "files": 1}
        snapshot = entry | {"label": "game@before", "frozen": True}
        with patch.object(setup.subprocess, "check_output", return_value=json.dumps({"labels": [snapshot, entry]})):
            setup._verify(target, ["ucg"])

        for change in ({"frozen": False}, {"label": "another@before"}, {"root": str(Path.cwd().parent)}):
            listing = json.dumps({"labels": [entry, snapshot | change]})
            with patch.object(setup.subprocess, "check_output", return_value=listing):
                with self.assertRaises(ValueError):
                    setup._verify(target, ["ucg"])

        cases = ([], [entry, entry], [entry | {"files": 0}], [entry | {"root": str(Path.cwd().parent)}])
        for labels in cases:
            with patch.object(setup.subprocess, "check_output", return_value=json.dumps({"labels": labels})):
                with self.assertRaises(ValueError):
                    setup._verify(target, ["ucg"])

    def test_index_permission(self) -> None:
        """A readable target does not imply permission to refresh it."""
        target = {"executable": "ucg", "database": "game.db"}
        with (
            patch.object(setup, "_target", return_value=target),
            patch.object(setup, "_verify"),
            patch.object(sys, "argv", ["setup", "game", "--refresh"]),
            patch.object(setup.subprocess, "run") as run,
        ):
            with self.assertRaises(ValueError):
                setup.main()
            run.assert_not_called()
            target["allowIndex"] = True
            setup.main()
            run.assert_called_once_with(["ucg", "--db", "game.db", "watch", "game", "--once"], check=True)

    def test_session(self) -> None:
        """Count direct and nested calls without counting tool replies."""
        with tempfile.TemporaryDirectory() as directory:
            session = Path(directory) / "session.jsonl"
            records = [
                {"type": "session_meta", "payload": {"cwd": directory}},
                {"type": "response_item", "payload": {"type": "function_call", "name": "mcp__ucg__inspect"}},
                {"type": "response_item", "payload": {"type": "function_call_output", "output": "rg sample"}},
            ]
            source = "tools.mcp__ucg__inspect({}); rg sample; Get-Content sample"
            payload = {"type": "custom_tool_call", "name": "exec", "input": source}
            records.append({"type": "response_item", "payload": payload})
            session.write_text("\n".join(map(json.dumps, records)), encoding="utf-8")
            expected = {"calls": 2, "ucg": 2, "search": 1, "read": 1}
            self.assertEqual(setup._session_counts(session, Path(directory)), expected)
            with self.assertRaises(ValueError):
                setup._session_counts(session, Path(directory).parent)
