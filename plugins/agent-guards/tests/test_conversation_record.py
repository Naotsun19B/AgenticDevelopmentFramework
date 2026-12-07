"""Tests of reading a session's record. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import conversation_record  # noqa: E402


def person_message(text: str) -> dict[str, Any]:
    """Return a line of the one-message-per-line shape that the person typed."""
    return {"type": "user", "origin": {"kind": "human"}, "message": {"content": text}}


def delivered_message(text: str, origin_kind: str) -> dict[str, Any]:
    """Return a line stored as coming from the user that the person did not type."""
    return {"type": "user", "origin": {"kind": origin_kind}, "message": {"content": text}}


def agent_message(text: str) -> dict[str, Any]:
    """Return a line of the one-message-per-line shape that holds the agent's text."""
    return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}


def agent_tool_call() -> dict[str, Any]:
    """Return a line of the one-message-per-line shape in which the agent only calls a tool."""
    return {"type": "assistant", "message": {"content": [{"type": "tool_use", "name": "shell", "input": {}}]}}


def event_item(item_type: str, text: str, block_type: str) -> dict[str, Any]:
    """Return a line of the one-event-per-line shape for a finished item."""
    item = {"type": item_type, "content": [{"type": block_type, "text": text}]}
    return {"type": "event_msg", "payload": {"type": "item_completed", "item": item}}


class RecordTestCase(unittest.TestCase):
    """Base of the tests that read a record from a file."""

    def setUp(self) -> None:
        """Create the directory the records of one test are written to."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory the records of one test are written to.
        self._directory = Path(temporary_directory.name)

    def write_record(self, line_documents: list[Any]) -> str:
        """Write a record with one document per line and return its path."""
        record_path = self._directory / "record.jsonl"
        record_text = "".join(
            (line_document if isinstance(line_document, str) else json.dumps(line_document, ensure_ascii=False)) + "\n"
            for line_document in line_documents
        )
        record_path.write_text(record_text, encoding="utf-8")
        return str(record_path)


class PersonLanguageTests(RecordTestCase):
    """The language of the most recent message the person typed."""

    def test_antigravity_record_skips_tool_results_and_injected_input(self) -> None:
        """Only the explicit prompt and completed model text represent the two speakers."""
        record_path = self.write_record([
            {
                "step_index": 0, "source": "USER_EXPLICIT", "type": "USER_INPUT", "status": "DONE",
                "content": "状態を確認してください",
            },
            {
                "step_index": 1, "source": "MODEL", "type": "PLANNER_RESPONSE", "status": "DONE",
                "content": "The status was checked.",
            },
            {
                "step_index": 2, "source": "MODEL", "type": "GENERIC", "status": "DONE",
                "content": "Output from a command",
            },
        ])
        self.assertEqual(conversation_record.person_language_of(record_path).language, "ja")
        self.assertEqual(conversation_record.final_reply_of(record_path), "The status was checked.")

    def test_latest_message_of_the_person_decides(self) -> None:
        """The newest message the person typed wins over older ones."""
        record_path = self.write_record(
            [
                person_message("Fix the build please"),
                agent_message("Done."),
                person_message("次はテストを直してください"),
                agent_message("All tests pass now."),
            ]
        )
        person_language = conversation_record.person_language_of(record_path)
        self.assertEqual(person_language.language, "ja")
        self.assertEqual(person_language.excerpt, "次はテストを直してください")

    def test_person_who_switched_to_english_is_english(self) -> None:
        """An English message after Japanese ones makes the language English."""
        record_path = self.write_record([person_message("直してください"), person_message("Please continue in English")])
        self.assertEqual(conversation_record.person_language_of(record_path).language, "en")

    def test_what_the_person_did_not_type_is_skipped(self) -> None:
        """Reports, notifications, summaries and tool results stored as user messages do not decide."""
        record_path = self.write_record(
            [
                person_message("この調査をお願いします"),
                delivered_message("Research Topic: the build. Findings: the linker fails.", "peer"),
                delivered_message("Background task finished with exit code 0.", "task-notification"),
                {"type": "user", "message": {"content": [{"type": "tool_result", "content": "plain output"}]}},
            ]
        )
        self.assertEqual(conversation_record.person_language_of(record_path).language, "ja")

    def test_older_record_without_origin_falls_back_to_the_marks(self) -> None:
        """Without an origin, the lines the harness marks are left out and the rest is the person's."""
        record_path = self.write_record(
            [
                {"type": "user", "message": {"content": "日本語で書いています"}},
                {"type": "user", "isMeta": True, "message": {"content": "Caveat: generated by a local command."}},
                {"type": "user", "isCompactSummary": True, "message": {"content": "Summary of the session so far."}},
                {"type": "user", "toolUseResult": {"stdout": ""}, "message": {"content": "Tool ran without output."}},
            ]
        )
        self.assertEqual(conversation_record.person_language_of(record_path).language, "ja")

    def test_message_with_nothing_to_judge_is_passed_over(self) -> None:
        """A bare command or an interruption decides nothing, so the message before it does."""
        record_path = self.write_record(
            [
                person_message("Keep going with the refactoring"),
                person_message("<command-name>/clear</command-name>"),
                person_message("[Request interrupted by user for tool use]"),
            ]
        )
        person_language = conversation_record.person_language_of(record_path)
        self.assertEqual(person_language.language, "en")
        self.assertEqual(person_language.excerpt, "Keep going with the refactoring")

    def test_text_blocks_of_a_message_are_joined(self) -> None:
        """A message stored as blocks is judged by its text blocks alone."""
        content = [{"type": "image", "source": {}}, {"type": "text", "text": "この画像を見てください"}]
        block_message = {"type": "user", "origin": {"kind": "human"}, "message": {"content": content}}
        record_path = self.write_record([block_message])
        self.assertEqual(conversation_record.person_language_of(record_path).language, "ja")

    def test_excerpt_is_one_short_line(self) -> None:
        """The excerpt is cut to its length and holds no line break."""
        record_path = self.write_record([person_message("一行目です\n" + "あ" * 200)])
        excerpt = conversation_record.person_language_of(record_path).excerpt
        self.assertEqual(len(excerpt), conversation_record.EXCERPT_LENGTH)
        self.assertNotIn("\n", excerpt)

    def test_event_shape_is_read(self) -> None:
        """In a record of events, the finished items of the person decide."""
        record_path = self.write_record(
            [
                {"type": "session_meta", "payload": {"cwd": "D:/Projects/Sample"}},
                {"type": "response_item", "payload": {"type": "message", "role": "user", "content": []}},
                event_item("UserMessage", "ビルドを直してください", "text"),
                event_item("AgentMessage", "The build is fixed now.", "Text"),
                {"type": "event_msg", "payload": {"type": "task_complete", "last_agent_message": "Fixed."}},
            ]
        )
        self.assertEqual(conversation_record.person_language_of(record_path).language, "ja")
        self.assertEqual(conversation_record.final_reply_of(record_path), "The build is fixed now.")

    def test_unreadable_record_gives_no_language(self) -> None:
        """A missing path and a file that was never written leave the language unknown, not Japanese."""
        missing_path = str(self._directory / "missing.jsonl")
        for record_path in (None, "", missing_path):
            with self.subTest(record_path):
                person_language = conversation_record.person_language_of(record_path)
                self.assertIsNone(person_language.language)
                self.assertIn("unreadable", person_language.excerpt)

    def test_record_without_a_judgeable_message_defaults_to_japanese(self) -> None:
        """A record that can be read, but holds no prose of the person, gives the default language."""
        command_only_record = [person_message("<command-name>/clear</command-name>"), agent_message("Cleared.")]
        for line_documents in ([agent_message("Hello there.")], command_only_record):
            with self.subTest(line_documents):
                person_language = conversation_record.person_language_of(self.write_record(line_documents))
                self.assertEqual(person_language.language, "ja")
                self.assertIn("defaulting to Japanese", person_language.excerpt)

    def test_antigravity_wrapped_slash_command_keeps_the_default_language(self) -> None:
        """English metadata is not part of the slash command the person typed."""
        content = (
            "<USER_REQUEST>\n/workflow-status\n</USER_REQUEST>\n"
            "<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-07.\n</ADDITIONAL_METADATA>\n"
            "<USER_SETTINGS_CHANGE>Current mode: default</USER_SETTINGS_CHANGE>"
        )
        step = {
            "step_index": 0,
            "type": "USER_INPUT",
            "source": "USER_EXPLICIT",
            "status": "DONE",
            "content": content,
        }
        record_path = self.write_record([step])
        self.assertEqual(conversation_record.entry_of(step).text, "/workflow-status")
        for last_user_input in (None, "/workflow-status", content):
            with self.subTest(last_user_input=last_user_input):
                language = conversation_record.person_language_of(record_path, last_user_input)
                self.assertEqual(language.language, "ja")
                self.assertIn("defaulting to Japanese", language.excerpt)

    def test_broken_lines_are_skipped(self) -> None:
        """A line that is not JSON, or not an object, does not stop the reading."""
        record_path = self.write_record(["{broken", "[1, 2]", person_message("Please fix the build"), "not json"])
        self.assertEqual(conversation_record.person_language_of(record_path).language, "en")


class FinalReplyTests(RecordTestCase):
    """The agent's last text after the person's latest message."""

    def test_last_text_of_the_turn_is_returned(self) -> None:
        """The newest text of the agent is the final reply, even when a tool call follows an older text."""
        record_path = self.write_record(
            [
                person_message("直してください"),
                agent_message("まず調べます。"),
                agent_tool_call(),
                agent_message("  The fix is in place.  "),
            ]
        )
        self.assertEqual(conversation_record.final_reply_of(record_path), "The fix is in place.")

    def test_calls_without_text_are_passed_over(self) -> None:
        """A turn that ends in a tool call is judged by the text before it."""
        record_path = self.write_record([person_message("直してください"), agent_message("調べました。"), agent_tool_call()])
        self.assertEqual(conversation_record.final_reply_of(record_path), "調べました。")

    def test_no_text_since_the_person_wrote_is_no_reply(self) -> None:
        """The reply of an earlier turn is never judged for the current one."""
        line_documents = [agent_message("An older reply."), person_message("続けてください"), agent_tool_call()]
        record_path = self.write_record(line_documents)
        self.assertIsNone(conversation_record.final_reply_of(record_path))

    def test_delivered_messages_do_not_end_the_turn(self) -> None:
        """A report delivered as a user message is not the person, so the text before it still counts."""
        record_path = self.write_record(
            [
                person_message("調査してください"),
                agent_message("I started the investigation."),
                delivered_message("Research Topic: the build.", "peer"),
            ]
        )
        self.assertEqual(conversation_record.final_reply_of(record_path), "I started the investigation.")

    def test_unreadable_record_has_no_reply(self) -> None:
        """A record that cannot be read gives no reply to judge."""
        self.assertIsNone(conversation_record.final_reply_of(str(self._directory / "missing.jsonl")))
        self.assertIsNone(conversation_record.final_reply_of(None))


if __name__ == "__main__":
    unittest.main()
