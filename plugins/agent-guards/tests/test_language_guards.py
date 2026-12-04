"""Tests of the three language hooks as a harness runs them. They run without any harness.

Each test hands a hook its payload on standard input, as bytes, and reads what
the hook prints.

Run from the repository root:

    python -m unittest discover -s plugins/agent-guards/tests
"""

from __future__ import annotations

import datetime
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final
from unittest import mock

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import question_language_guard  # noqa: E402
import reply_language_guard  # noqa: E402
import reply_language_reminder  # noqa: E402

# A reply that reads as English prose.
ENGLISH_REPLY: Final = "The build passed and all tests are green."

# A reply written in Japanese.
JAPANESE_REPLY: Final = "ビルドは成功し、テストもすべて通りました。"


def _person_line(text: str) -> dict[str, Any]:
    """Return a record line that the person typed."""
    return {"type": "user", "origin": {"kind": "human"}, "message": {"content": text}}


def _agent_line(text: str) -> dict[str, Any]:
    """Return a record line that holds the agent's text."""
    return {"type": "assistant", "message": {"content": [{"type": "text", "text": text}]}}


class HookTestCase(unittest.TestCase):
    """Base of the tests that run a hook with a payload and a record."""

    def setUp(self) -> None:
        """Create the directory of one test and point the user data area into it."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory the record and the user data area of one test live in.
        self._directory = Path(temporary_directory.name)

        environment_patch = mock.patch.dict("os.environ", {"ADF_HOME": str(self._directory / "user-data")})
        environment_patch.start()
        self.addCleanup(environment_patch.stop)

    def write_record(self, line_documents: list[dict[str, Any]]) -> str:
        """Write a record with one document per line and return its path."""
        record_path = self._directory / "record.jsonl"
        record_text = "".join(json.dumps(line_document, ensure_ascii=False) + "\n" for line_document in line_documents)
        record_path.write_text(record_text, encoding="utf-8")
        return str(record_path)

    def run_hook(self, hook_module: Any, payload_bytes: bytes) -> Any:
        """Run a hook with the given bytes on standard input and return the document it prints, or None."""
        standard_input = io.TextIOWrapper(io.BytesIO(payload_bytes), encoding="cp1252")
        standard_output = io.StringIO()
        with mock.patch.object(sys, "stdin", standard_input), mock.patch.object(sys, "stdout", standard_output):
            exit_code = hook_module.main()

        self.assertEqual(exit_code, 0)
        printed_text = standard_output.getvalue()
        self.assertTrue(printed_text.isascii())
        return (json.loads(printed_text) if printed_text else None)

    def run_with_payload(self, hook_module: Any, payload: dict[str, Any]) -> Any:
        """Run a hook with a payload encoded the way a harness sends it."""
        return self.run_hook(hook_module, json.dumps(payload, ensure_ascii=False).encode("utf-8"))


class ReplyLanguageGuardTests(HookTestCase):
    """The hook that refuses to end a turn on an English reply."""

    def test_english_reply_to_a_japanese_person_is_refused(self) -> None:
        """The stop is blocked, and the reason quotes what was judged."""
        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(ENGLISH_REPLY)])
        output = self.run_with_payload(reply_language_guard, {"transcript_path": record_path})
        self.assertEqual(output["decision"], "block")
        self.assertIn("ビルドを直してください", output["reason"])
        self.assertIn(ENGLISH_REPLY, output["reason"])
        self.assertIn("keep it unchanged", output["reason"])
        self.assertEqual(sorted(output), ["decision", "reason", "systemMessage"])

        # The person sees which guard refused the stop, in Japanese.
        self.assertIn("応答の言語のガード", output["systemMessage"])

    def test_japanese_reply_is_let_through(self) -> None:
        """A reply with Japanese prose ends the turn."""
        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(JAPANESE_REPLY)])
        self.assertIsNone(self.run_with_payload(reply_language_guard, {"transcript_path": record_path}))

    def test_person_who_writes_english_is_left_alone(self) -> None:
        """Nothing is checked when the person writes English."""
        record_path = self.write_record([_person_line("Please fix the build"), _agent_line(ENGLISH_REPLY)])
        self.assertIsNone(self.run_with_payload(reply_language_guard, {"transcript_path": record_path}))

    def test_second_stop_is_let_through(self) -> None:
        """Once the agent was sent back, the next stop passes whatever the reply is."""
        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(ENGLISH_REPLY)])
        payload = {"transcript_path": record_path, "stop_hook_active": True}
        self.assertIsNone(self.run_with_payload(reply_language_guard, payload))

    def test_reply_carried_by_the_payload_is_judged_first(self) -> None:
        """The final text in the payload wins over the record, which may not hold it yet."""
        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(JAPANESE_REPLY)])
        payload = {"transcript_path": record_path, "last_assistant_message": ENGLISH_REPLY}
        self.assertEqual(self.run_with_payload(reply_language_guard, payload)["decision"], "block")

        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(ENGLISH_REPLY)])
        payload = {"transcript_path": record_path, "last_assistant_message": JAPANESE_REPLY}
        self.assertIsNone(self.run_with_payload(reply_language_guard, payload))

    def test_turn_without_a_reply_is_let_through(self) -> None:
        """With nothing written since the person's message, there is nothing to refuse."""
        record_path = self.write_record([_agent_line(ENGLISH_REPLY), _person_line("続けてください")])
        self.assertIsNone(self.run_with_payload(reply_language_guard, {"transcript_path": record_path}))

    def test_unreadable_record_is_let_through_without_a_carried_reply(self) -> None:
        """Without a record and without a reply in the payload, the stop passes."""
        self.assertIsNone(self.run_with_payload(reply_language_guard, {"transcript_path": "missing.jsonl"}))

    def test_unreadable_record_lets_a_carried_english_reply_through(self) -> None:
        """Without a record the person's language is unknown, so an English reply in the payload ends the turn.

        A run started without session persistence names a record it never writes, and its request is often English.
        """
        missing_path = str(self._directory / "never-written.jsonl")
        for record_path in (missing_path, None):
            with self.subTest(record_path):
                payload = {"transcript_path": record_path, "last_assistant_message": ENGLISH_REPLY}
                self.assertIsNone(self.run_with_payload(reply_language_guard, payload))

        log_text = reply_language_guard.decision_log_path().read_text(encoding="utf-8")
        decisions = [log_line.split("\t")[1] for log_line in log_text.splitlines()]
        self.assertEqual(decisions, ["pass-user-language-unknown", "pass-user-language-unknown"])

    def test_session_of_commands_only_still_refuses_an_english_reply(self) -> None:
        """A record that holds only commands of the person is taken as Japanese, as with command buttons."""
        record_path = self.write_record([_person_line("<command-name>/workflow:status</command-name>")])
        payload = {"transcript_path": record_path, "last_assistant_message": ENGLISH_REPLY}
        self.assertEqual(self.run_with_payload(reply_language_guard, payload)["decision"], "block")

    def test_payload_that_cannot_be_read_is_let_through(self) -> None:
        """Bytes that are not JSON, not UTF-8, or not an object never block a stop."""
        for payload_bytes in (b"", b"{broken", b"\xff\xfe", b"[1, 2]"):
            with self.subTest(payload_bytes):
                self.assertIsNone(self.run_hook(reply_language_guard, payload_bytes))

    def test_each_run_adds_one_line_to_the_log_without_the_conversation(self) -> None:
        """The log holds the time and the decision of each run, and no text of the session."""
        record_path = self.write_record([_person_line("ビルドを直してください"), _agent_line(ENGLISH_REPLY)])
        self.run_with_payload(reply_language_guard, {"transcript_path": record_path})
        self.run_with_payload(reply_language_guard, {"transcript_path": record_path, "stop_hook_active": True})

        log_path = reply_language_guard.decision_log_path()
        self.assertEqual(log_path, self._directory / "user-data" / "state" / "agent-guards" / "reply-language.log")
        log_lines = log_path.read_text(encoding="utf-8").splitlines()
        self.assertEqual([log_line.split("\t")[1] for log_line in log_lines], ["refuse", "pass-already-sent-back"])
        self.assertNotIn("build", log_path.read_text(encoding="utf-8"))

    def test_log_is_cut_back_when_it_grows_large(self) -> None:
        """A log over its size keeps its newer half and the new line."""
        log_path = self._directory / "decisions.log"
        line_count = reply_language_guard.MAXIMUM_LOG_BYTES // 10
        log_path.write_text("".join(f"{line_number:09d}\told\n" for line_number in range(line_count)), encoding="utf-8")
        reply_language_guard.write_log(log_path, "pass", datetime.datetime(2026, 1, 2, 3, 4, 5))

        log_lines = log_path.read_text(encoding="utf-8").splitlines()
        self.assertLess(len(log_lines), line_count)
        self.assertEqual(log_lines[-1], "2026-01-02T03:04:05\tpass")
        self.assertEqual(log_lines[-2], f"{line_count - 1:09d}\told")


class QuestionLanguageGuardTests(HookTestCase):
    """The hook that denies a question in the wrong language."""

    def question_payload(self, record_path: str, questions: Any) -> dict[str, Any]:
        """Return the payload of a question call."""
        return {"transcript_path": record_path, "tool_input": {"questions": questions}}

    def test_english_question_to_a_japanese_person_is_denied(self) -> None:
        """The call is denied through the output, and the reason names the question."""
        record_path = self.write_record([_person_line("進めてください")])
        questions = [
            {"question": "次に進みますか？", "options": [{"label": "はい", "description": "次のフェーズへ進む"}]},
            {"question": "Proceed with the commit?", "options": [{"label": "Yes", "description": "Commit now"}]},
        ]
        output = self.run_with_payload(question_language_guard, self.question_payload(record_path, questions))
        hook_output = output["hookSpecificOutput"]
        self.assertEqual(hook_output["hookEventName"], "PreToolUse")
        self.assertEqual(hook_output["permissionDecision"], "deny")
        self.assertIn("question 2 has no Japanese text", hook_output["permissionDecisionReason"])
        self.assertIn("進めてください", hook_output["permissionDecisionReason"])

    def test_english_option_description_is_denied(self) -> None:
        """A Japanese question with an English description is denied, and the option is named."""
        record_path = self.write_record([_person_line("進めてください")])
        options = [{"label": "はい", "description": "進める"}, {"label": "No", "description": "Stop here for now"}]
        questions = [{"question": "進めますか？", "options": options}]
        output = self.run_with_payload(question_language_guard, self.question_payload(record_path, questions))
        reason = output["hookSpecificOutput"]["permissionDecisionReason"]
        self.assertIn("question 1, option 2 description", reason)

    def test_ascii_labels_and_headers_are_allowed(self) -> None:
        """A label or header in ASCII is fine, and so is an option without a description."""
        record_path = self.write_record([_person_line("進めてください")])
        options = [{"label": "AGENTS.md", "description": "この名前にする"}, {"label": "README.md"}]
        questions = [{"question": "どのファイルにしますか？", "header": "changelog", "options": options}]
        payload = self.question_payload(record_path, questions)
        self.assertIsNone(self.run_with_payload(question_language_guard, payload))

    def test_person_who_writes_english_may_be_asked_in_english(self) -> None:
        """Nothing is checked when the person writes English."""
        record_path = self.write_record([_person_line("Please go on")])
        questions = [{"question": "Proceed with the commit?", "options": []}]
        payload = self.question_payload(record_path, questions)
        self.assertIsNone(self.run_with_payload(question_language_guard, payload))

    def test_unreadable_record_allows_an_english_question(self) -> None:
        """Without a record the person's language is unknown, so nothing is checked."""
        missing_path = str(self._directory / "never-written.jsonl")
        questions = [{"question": "Proceed with the commit?", "options": []}]
        payload = self.question_payload(missing_path, questions)
        self.assertIsNone(self.run_with_payload(question_language_guard, payload))

    def test_japanese_sent_as_utf8_is_read_as_japanese(self) -> None:
        """A Japanese question is not mistaken for another script when the console encoding differs."""
        record_path = self.write_record([_person_line("進めてください")])
        questions = [{"question": "コミットしますか？", "options": [{"label": "はい", "description": "コミットする"}]}]
        payload = self.question_payload(record_path, questions)
        self.assertIsNone(self.run_with_payload(question_language_guard, payload))

    def test_input_of_an_unexpected_shape_is_allowed(self) -> None:
        """Questions that are missing or malformed never block the call."""
        record_path = self.write_record([_person_line("進めてください")])
        for tool_input in (None, {}, {"questions": "text"}, {"questions": ["text", 3]}):
            with self.subTest(tool_input):
                payload = {"transcript_path": record_path, "tool_input": tool_input}
                self.assertIsNone(self.run_with_payload(question_language_guard, payload))

    def test_payload_that_cannot_be_read_is_allowed(self) -> None:
        """Bytes that are not a JSON object never block a question."""
        self.assertIsNone(self.run_hook(question_language_guard, b"{broken"))


class ReplyLanguageReminderTests(HookTestCase):
    """The hook that restates the reply language after a compaction."""

    def test_reminder_is_added_after_a_compaction(self) -> None:
        """The reminder carries the person's latest message and answers under the event's own name."""
        record_path = self.write_record([_person_line("この続きをお願いします"), _agent_line(ENGLISH_REPLY)])
        payload = {"transcript_path": record_path, "source": "compact", "hook_event_name": "SessionStart"}
        output = self.run_with_payload(reply_language_reminder, payload)
        hook_output = output["hookSpecificOutput"]
        self.assertEqual(hook_output["hookEventName"], "SessionStart")
        self.assertIn("Reply language: Japanese.", hook_output["additionalContext"])
        self.assertIn("この続きをお願いします", hook_output["additionalContext"])
        self.assertEqual(sorted(output), ["hookSpecificOutput"])

    def test_nothing_is_added_for_other_starts(self) -> None:
        """A new or resumed session gets no reminder."""
        record_path = self.write_record([_person_line("この続きをお願いします")])
        for source in ("startup", "resume", "clear", None):
            with self.subTest(source):
                payload = {"transcript_path": record_path, "source": source}
                self.assertIsNone(self.run_with_payload(reply_language_reminder, payload))

    def test_nothing_is_added_for_a_person_who_writes_english(self) -> None:
        """After a compaction, a person who writes English gets no reminder."""
        record_path = self.write_record([_person_line("Please continue from here")])
        payload = {"transcript_path": record_path, "source": "compact"}
        self.assertIsNone(self.run_with_payload(reply_language_reminder, payload))

    def test_nothing_is_added_when_the_record_cannot_be_read(self) -> None:
        """After a compaction without a record, the person's language is unknown and no reminder is added."""
        payload = {"transcript_path": str(self._directory / "never-written.jsonl"), "source": "compact"}
        self.assertIsNone(self.run_with_payload(reply_language_reminder, payload))

    def test_payload_that_cannot_be_read_adds_nothing(self) -> None:
        """Bytes that are not a JSON object leave the session start unchanged."""
        self.assertIsNone(self.run_hook(reply_language_reminder, b"not json"))


if __name__ == "__main__":
    unittest.main()
