"""Tests of the hook that keeps the language around subagents and commands. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import json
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

    def _submit(self, session_id: str, prompt: str) -> object:
        """Hand the hook a prompt the person submitted and return what it answers."""
        payload = {"hook_event_name": subagent_language_request.EVENT_PROMPT_SUBMIT, "session_id": session_id, "prompt": prompt}
        return subagent_language_request.handle(payload, self._data_root)

    def _prompt(self, session_id: str, prompt: str) -> None:
        """Hand the hook a prompt the person submitted, expecting nothing added."""
        self.assertIsNone(self._submit(session_id, prompt))

    def _after_tool(self, session_id: str, **fields: object) -> object:
        """Return what the hook answers after the tool that brings a subagent's report back."""
        payload = {"hook_event_name": subagent_language_request.EVENT_AFTER_TOOL, "session_id": session_id, **fields}
        return subagent_language_request.handle(payload, self._data_root)

    def _note(self, event: str, context: str) -> dict[str, object]:
        """Return the output that adds a note for an event."""
        return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": context}}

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

    def test_a_command_only_prompt_in_a_japanese_session_gets_the_reminder(self) -> None:
        """A pressed command button leaves nothing Japanese in the newest context, so a reminder stands in."""
        self._prompt("session-5", "テストを追加してください")
        reminder = self._note(
            subagent_language_request.EVENT_PROMPT_SUBMIT,
            subagent_language_request.LANGUAGE_REMINDER_NOTE,
        )
        self.assertEqual(self._submit("session-5", "$workflow:status"), reminder)
        self.assertEqual(self._submit("session-5", "/workflow-status"), reminder)

    def test_an_english_report_from_waiting_gets_the_long_note(self) -> None:
        """Codex hands back the final messages of the subagents it waited for."""
        self._prompt("session-6", "テストを追加してください")
        response = json.dumps({"status": {"agent-1": {"completed": "I added the tests and they all pass now."}}})
        self.assertEqual(
            self._after_tool("session-6", tool_response=response),
            self._note(subagent_language_request.EVENT_AFTER_TOOL, subagent_language_request.ENGLISH_REPORT_NOTE),
        )

    def test_a_japanese_report_from_waiting_gets_the_reminder(self) -> None:
        """The frame around a Japanese report is still English, so the shorter reminder goes with it."""
        self._prompt("session-7", "テストを追加してください")
        response = {"status": {"agent-1": {"completed": "テストを追加し、すべて通りました。"}}, "timed_out": False}
        self.assertEqual(
            self._after_tool("session-7", tool_response=response),
            self._note(subagent_language_request.EVENT_AFTER_TOOL, subagent_language_request.LANGUAGE_REMINDER_NOTE),
        )

    def test_waiting_that_brings_no_report_adds_nothing(self) -> None:
        """A subagent still running, or a timed-out wait, has nothing to note."""
        self._prompt("session-8", "テストを追加してください")
        response = json.dumps({"status": {"agent-1": "running"}, "timed_out": True})
        self.assertIsNone(self._after_tool("session-8", tool_response=response))

    def test_an_english_session_gets_no_report_note(self) -> None:
        """The person writes English, so an English report is what they read anyway."""
        self._prompt("session-9", "Please add the missing tests for the parser")
        response = json.dumps({"status": {"agent-1": {"completed": "I added the tests."}}})
        self.assertIsNone(self._after_tool("session-9", tool_response=response))

    def test_a_subagent_result_the_hook_cannot_read_follows_the_latest_input(self) -> None:
        """Antigravity hands neither the result nor a remembered language, only the person's latest input."""
        self.assertEqual(
            self._after_tool("session-10", last_user_input="テストを追加してください"),
            self._note(subagent_language_request.EVENT_AFTER_TOOL, subagent_language_request.LANGUAGE_REMINDER_NOTE),
        )
        self.assertIsNone(self._after_tool("session-10", last_user_input="Please add the missing tests"))

    def test_an_unusable_session_identifier_is_not_a_file_name(self) -> None:
        """An identifier with path separators writes nothing outside the state folder."""
        self._prompt("../escape", "Please add the missing tests for the parser")
        self.assertEqual(list(self._data_root.rglob("*.json")), [])


if __name__ == "__main__":
    unittest.main()
