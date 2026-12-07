"""Tests of the hook that asks a subagent to report in the person's language. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import subagent_language_request  # noqa: E402

# The output that adds the request to a subagent's context.
_REQUEST_OUTPUT: Final = {
    "hookSpecificOutput": {
        "hookEventName": subagent_language_request.EVENT_SUBAGENT_START,
        "additionalContext": subagent_language_request.LANGUAGE_REQUEST,
    },
}


class SubagentLanguageRequestTests(unittest.TestCase):
    """What a subagent is asked for, after what the person wrote."""

    def setUp(self) -> None:
        """Create an empty user data area."""
        # Temporary directory that stands in for the framework's user data area.
        self._temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._temporary_directory.cleanup)

        # The user data area the hook writes its state to.
        self._data_root = Path(self._temporary_directory.name)

    def _prompt(self, session_id: str, prompt: str) -> None:
        """Hand the hook a prompt the person submitted."""
        payload = {"hook_event_name": subagent_language_request.EVENT_PROMPT_SUBMIT, "session_id": session_id, "prompt": prompt}
        self.assertIsNone(subagent_language_request.handle(payload, self._data_root))

    def _subagent(self, session_id: str) -> object:
        """Return what the hook answers when a subagent of the session starts."""
        payload = {"hook_event_name": subagent_language_request.EVENT_SUBAGENT_START, "session_id": session_id}
        return subagent_language_request.handle(payload, self._data_root)

    def test_a_japanese_prompt_asks_for_a_japanese_report(self) -> None:
        """The person writes Japanese, so the subagent is asked to report in Japanese."""
        self._prompt("session-1", "テストを追加してください")
        self.assertEqual(self._subagent("session-1"), _REQUEST_OUTPUT)

    def test_an_english_prompt_asks_for_nothing(self) -> None:
        """The person writes English, so the subagent's own language is left alone."""
        self._prompt("session-2", "Please add the missing tests for the parser")
        self.assertIsNone(self._subagent("session-2"))

    def test_a_command_only_prompt_keeps_the_language_before_it(self) -> None:
        """A pressed command button gives nothing to judge by."""
        self._prompt("session-3", "Please add the missing tests for the parser")
        self._prompt("session-3", "/workflow:status")
        self.assertIsNone(self._subagent("session-3"))

    def test_a_session_with_no_prompt_yet_defaults_to_japanese(self) -> None:
        """Japanese is the default, as for the other language guards."""
        self.assertEqual(self._subagent("session-4"), _REQUEST_OUTPUT)

    def test_an_unusable_session_identifier_is_not_a_file_name(self) -> None:
        """An identifier with path separators writes nothing outside the state folder."""
        self._prompt("../escape", "Please add the missing tests for the parser")
        self.assertEqual(list(self._data_root.rglob("*.json")), [])


if __name__ == "__main__":
    unittest.main()
