"""Run the script hooks of the harnesses without an engine, from the runtime copy the deploy tool builds.

Each test lays out the runtime copy of the packs in a temporary user data area, the
way the launcher finds it, and runs a hook script with Node and the launcher's own
options, feeding it the JSON a harness (or its hook adapter) would send.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

REPOSITORY_ROOT: Final = Path(__file__).resolve().parents[2]
DEPLOY_ROOT: Final = REPOSITORY_ROOT / "deploy"
ANTIGRAVITY_LAUNCHERS: Final = REPOSITORY_ROOT / "harnesses" / "antigravity" / "deploy" / "launchers"
sys.path.insert(0, str(DEPLOY_ROOT))
sys.path.insert(0, str(DEPLOY_ROOT / "launchers"))
sys.path.insert(0, str(ANTIGRAVITY_LAUNCHERS))

from adf_antigravity_hook import (  # noqa: E402
    is_new_prompt,
    native_output,
    neutral_input,
    neutral_questions,
    queue_context,
    take_context,
)
from adf_launch import _INTERPRETER_OPTIONS  # noqa: E402
from generators import build_runtime_artifacts  # noqa: E402
from packs import load_repository  # noqa: E402

# Packs whose runtime copy the tests need.
_PACKS: Final = ("code-style", "lightweight-router", "question-assist")

# A reply that ends by announcing work the agent has not done.
_DECLARING_REPLY: Final = "調査を終えました。\n\n次にテストを追加します。"

# A reply that ends by asking the person in prose.
_ASKING_REPLY: Final = "調査を終えました。\n\nどちらの案で進めますか？"


class _RuntimeTestCase(unittest.TestCase):
    """Lays out the runtime copy of the packs in a temporary user data area."""

    @classmethod
    def setUpClass(cls) -> None:
        """Write the runtime copy once for every test of the class."""
        # Temporary directory that holds the user data area and the projects.
        cls._temporary_directory = tempfile.TemporaryDirectory()

        # The user data area the scripts read and write.
        cls.data_root = Path(cls._temporary_directory.name) / "adf"
        repository = load_repository(REPOSITORY_ROOT)
        for pack_name in _PACKS:
            for relative_path, content in build_runtime_artifacts(repository, only_pack=pack_name).items():
                destination = cls.data_root / "packs" / relative_path
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(content)

    @classmethod
    def tearDownClass(cls) -> None:
        """Remove the temporary user data area."""
        cls._temporary_directory.cleanup()

    def run_hook(self, pack_name: str, script: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        """Run one hook script with a payload and return the JSON it printed, or None when it printed nothing."""
        environment = {
            **os.environ,
            "ADF_HOME": str(self.data_root),
            "ADF_PYTHON": sys.executable,
        }
        environment.pop("ADF_LAUNCHER", None)
        completed_process = subprocess.run(
            ["node", *_INTERPRETER_OPTIONS[".ts"], str(self.data_root / "packs" / pack_name / script)],
            input=json.dumps(payload),
            capture_output=True,
            encoding="utf-8",
            env=environment,
            check=True,
        )
        self.assertEqual(completed_process.stderr, "")
        output_text = completed_process.stdout.strip()
        return (json.loads(output_text) if output_text else None)


class LightweightRouterStopGuardTests(_RuntimeTestCase):
    """The turn-ending guard and the next-command check of the stop hook."""

    def _stop(self, reply: str, **fields: Any) -> dict[str, Any] | None:
        """Run the stop hook on one final reply."""
        payload = {"session_id": "stop-session", "last_assistant_message": reply, **fields}
        return self.run_hook("lightweight-router", "scripts/native-stop-guard.ts", payload)

    def _published_guard(self) -> dict[str, Any]:
        """Return the guard status the hook last published for the test session."""
        status_path = self.data_root / "state" / "lightweight-router" / "sessions" / "stop-session.json"
        return json.loads(status_path.read_text(encoding="utf-8"))["guard"]

    def _published_block(self) -> object:
        """Return the block the hook last published for the test session."""
        return self._published_guard()["block"]

    def test_codex_async_questions_keep_the_turn_open_until_answered(self) -> None:
        """The tool acknowledges delivery immediately. Only the person can answer it."""
        transcript = self.data_root / "stop-turn.jsonl"
        fields = {"transcript_path": str(transcript), "turn_id": "active"}
        reply = "回答待ちです。"
        start = {"type": "task_started", "turn_id": "active"}
        question = {"type": "function_call", "name": "request_user_input_async", "call_id": "q"}
        accepted = {"type": "function_call_output", "call_id": "q", "output": '{"accepted":true}'}
        answer = {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "1"}]}

        def record(*items: dict[str, Any]) -> None:
            """Use the same envelopes as the Codex rollout."""
            with transcript.open("w", encoding="utf-8") as stream:
                for item in items:
                    kind = "event_msg" if item["type"].startswith("task_") else "response_item"
                    stream.write(json.dumps({"type": kind, "payload": item}) + "\n")

        record(start, question, accepted, {"type": "message", "role": "assistant"})
        self.assertEqual(self._stop(reply, **fields)["decision"], "block")
        self.assertEqual(self._published_block(), "ask")
        self.assertIsNone(self._stop(reply, **fields, stop_hook_active=True))
        self.assertIsNone(self._stop(reply, **fields, stop_reason="INTERRUPT"))
        self.assertIsNone(self._stop(reply, **fields, stop_is_idle=True))
        record(start, question, accepted, answer)
        self.assertIsNone(self._stop(reply, **fields))
        record(start, question, {**accepted, "output": '{"accepted":false}'})
        self.assertIsNone(self._stop(reply, **fields))
        record({**start, "turn_id": "old"}, question, accepted, start)
        self.assertIsNone(self._stop(reply, **fields))
        record(start, question, accepted, answer, question, accepted)
        self.assertEqual(self._stop(reply, **fields)["decision"], "block")
        second = {**question, "call_id": "second"}
        delivered = {**accepted, "call_id": "second"}
        record(start, question, accepted, second, delivered, answer)
        self.assertEqual(self._stop(reply, **fields)["decision"], "block")
        record(start, question, accepted, second, delivered, answer, answer)
        self.assertIsNone(self._stop(reply, **fields))
        record(start, question, accepted, {"type": "function_call_output", "output": "x" * 600_000})
        self.assertEqual(self._stop(reply, **fields)["decision"], "block")
        self.assertIsNone(self._stop(reply, transcript_path=str(transcript), turn_id="unrelated"))
        self.assertIsNone(self._stop(reply, transcript_path=str(transcript) + ".missing", turn_id="active"))
        record(start, question, accepted, {"type": "task_complete"})
        self.assertIsNone(self._stop(reply, **fields))

    def test_a_declaration_with_nothing_running_is_sent_back(self) -> None:
        """An idle session that ends on an announcement is sent back once, on every harness."""
        for fields in ({"stop_is_idle": True}, {}):
            with self.subTest(fields=fields):
                output = self._stop(_DECLARING_REPLY, **fields)
                self.assertEqual(output["decision"], "block")
                self.assertIn("次にテストを追加します", output["reason"])
                self.assertEqual(self._published_block(), "declare")

    def test_the_published_line_is_one_short_status_line(self) -> None:
        """The view shows the line as a status line, so the message sent to the agent stays out of it."""
        self._stop(_DECLARING_REPLY, stop_is_idle=True)
        self.assertEqual(self._published_guard()["line"], "LR guard | regex → declare")
        self._stop("終わりました。\n\n【次の推奨コマンド】\n/clear", stop_is_idle=True)
        self.assertEqual(self._published_guard()["line"], "LR guard | form → next-command")
        self._stop("調査を終えました。", stop_is_idle=True)
        self.assertEqual(self._published_guard()["line"], "LR guard | regex → pass")

    def test_a_declaration_with_background_work_is_let_through(self) -> None:
        """Work still running will wake the session, so the announcement may end the turn."""
        self.assertIsNone(self._stop(_DECLARING_REPLY, stop_is_idle=False))
        self.assertIsNone(self._published_block())

    def test_a_question_is_sent_back_on_both_harnesses(self) -> None:
        """Tool availability is independent of whether the host reports background work."""
        output = self._stop(_ASKING_REPLY, stop_is_idle=True)
        self.assertEqual(output["decision"], "block")
        self.assertEqual(self._published_block(), "ask")
        self.assertIn("ask_question", output["reason"])
        output = self._stop(_ASKING_REPLY)
        self.assertEqual(output["decision"], "block")
        self.assertEqual(self._published_block(), "ask")
        self.assertIn("本文", output["reason"])
        self.assertNotIn("ask_question", output["reason"])
        self.assertIsNone(self._stop(_ASKING_REPLY, stop_hook_active=True))
        self.assertIsNone(self._stop(_ASKING_REPLY, stop_is_idle=False))

    def test_a_question_before_buttons_is_removed_even_without_a_question_tool(self) -> None:
        """The buttons already offer the next step."""
        reply = _ASKING_REPLY + "\n\n【次の推奨コマンド】\n```\n/clear\n```"
        output = self._stop(reply)
        self.assertIn("質問の文を消し", output["reason"])
        self.assertEqual(self._published_block(), "ask")

    def test_a_declaration_before_the_recommendation_block_is_let_through(self) -> None:
        """The next step is the person's press, so nothing has to wake the session."""
        reply = "設計をまとめました。次に実装します。\n\n【次の推奨コマンド】\n```\n/workflow:implement \"feature-x\"\n```"
        self.assertIsNone(self._stop(reply, stop_is_idle=True))

    def test_a_broken_recommendation_is_sent_back(self) -> None:
        """A heading without its code block breaks the form the buttons read."""
        output = self._stop("終わりました。\n\n【次の推奨コマンド】\n/clear", stop_is_idle=True)
        self.assertEqual(output["decision"], "block")
        self.assertEqual(self._published_block(), "next-command")

    def test_a_stop_already_sent_back_is_let_through(self) -> None:
        """The rewritten reply is never checked, so a guard cannot keep the agent from stopping."""
        self.assertIsNone(self._stop(_DECLARING_REPLY, stop_hook_active=True))


class QuestionCheckTests(_RuntimeTestCase):
    """The question check before a question tool runs."""

    def _ask(self, session_id: str, questions: list[dict[str, Any]]) -> dict[str, Any] | None:
        """Run the check on one call of the question tool."""
        payload = {"session_id": session_id, "hook_event_name": "PreToolUse", "tool_input": {"questions": questions}}
        return self.run_hook("question-assist", "scripts/native-question-check.ts", payload)

    def test_a_thin_choice_is_refused_once(self) -> None:
        """Options that do not say what they lead to are refused; the rewritten question passes."""
        questions = neutral_questions(json.dumps([
            {"question": "Q&A の履歴をどのフォルダに保存しますか？", "options": ["A 案", "B 案", "C 案", "D 案"]},
        ]))
        output = self._ask("question-session", questions)
        self.assertEqual(output["hookSpecificOutput"]["permissionDecision"], "deny")
        self.assertIn("選択肢の文", output["hookSpecificOutput"]["permissionDecisionReason"])
        self.assertIsNone(self._ask("question-session", questions))

    def test_an_approval_passes(self) -> None:
        """A go / stop question is held only to the recommended-first rule."""
        questions = neutral_questions(json.dumps([
            {"question": "コミットに進めますか？", "options": ["進める (推奨)", "見送る"]},
        ]))
        self.assertIsNone(self._ask("approval-session", questions))


class CodeStyleWriteGuardTests(_RuntimeTestCase):
    """The rule request before a write and the findings after it."""

    def setUp(self) -> None:
        """Create a project whose generated rules cover Python files."""
        # Root of the project.
        self.project_root = self.data_root.parent / f"project-{self._testMethodName}"
        rules_directory = self.project_root / ".agents" / "code-style" / "rules"
        rules_directory.mkdir(parents=True)
        (rules_directory / "20-acme-python.generated.md").write_text(
            "---\npaths:\n  - \"**/*.py\"\n---\n\n# Python rules\n",
            encoding="utf-8",
        )
        (self.project_root / ".agents" / "code-style" / "cache-manifest.md").write_text(
            "---\n"
            "selected-profiles:\n"
            "  - acme/python\n"
            "resolved-profiles:\n"
            "  - id: acme/python\n"
            "    version: 1.0.0\n"
            "outputs:\n"
            "  - path: .agents/code-style/rules/20-acme-python.generated.md\n"
            "---\n",
            encoding="utf-8",
        )

    def _write_hook(
        self,
        event: str,
        tool_input: dict[str, Any],
        tool_use_id: str,
        tool_name: str = "",
    ) -> dict[str, Any] | None:
        """Run the write guard on one call of a writing tool."""
        payload = {
            "session_id": f"write-{self._testMethodName.replace('_', '-')}",
            "hook_event_name": event,
            "cwd": str(self.project_root),
            "tool_name": tool_name,
            "tool_use_id": tool_use_id,
            "tool_input": tool_input,
        }
        return self.run_hook("code-style", "scripts/native-write-guard.ts", payload)

    def test_the_first_covered_write_asks_for_the_rules_once(self) -> None:
        """The rule file is named once per session; the repeated write goes through."""
        patch = {"command": "*** Begin Patch\n*** Add File: tool.py\n+VALUE = 1\n*** End Patch\n"}
        output = self._write_hook("PreToolUse", patch, "call-1")
        reason = output["hookSpecificOutput"]["permissionDecisionReason"]
        self.assertIn("20-acme-python.generated.md", reason)
        self.assertIsNone(self._write_hook("PreToolUse", patch, "call-2"))

    def test_apply_patch_gets_the_rules_in_parts_with_its_refusals(self) -> None:
        """Codex's patch tool receives each part as context, one per refusal, then the write goes through."""
        sections = "\n".join(f"## {number}. Section\n\n" + "- rule text line\n" * 300 for number in range(1, 4))
        (self.project_root / ".agents" / "code-style" / "rules" / "20-acme-python.generated.md").write_text(
            "---\npaths:\n  - \"**/*.py\"\n---\n\n# Python rules\n\n" + sections,
            encoding="utf-8",
        )
        patch = {"command": "*** Begin Patch\n*** Add File: tool.py\n+VALUE = 1\n*** End Patch\n"}
        contexts: list[str] = []
        last_reason = ""
        for attempt in range(1, 10):
            output = self._write_hook("PreToolUse", patch, f"part-{attempt}", tool_name="apply_patch")
            if output is None:
                break

            specific = output["hookSpecificOutput"]
            self.assertEqual(specific["permissionDecision"], "deny")
            self.assertIn(f"Part {attempt} of ", specific["permissionDecisionReason"])
            last_reason = specific["permissionDecisionReason"]
            contexts.append(specific["additionalContext"])

        self.assertGreater(len(contexts), 1)
        self.assertIn("That was the last part", last_reason)
        for number in range(1, 4):
            self.assertTrue(any(f"## {number}. Section" in context for context in contexts))

    def test_findings_are_reported_only_for_the_lines_written(self) -> None:
        """An old violation elsewhere in the file is not reported after an edit."""
        target = self.project_root / "tool.py"
        old_line = "OLD = 1 if True else 2\n"
        new_line = "NEW = 3 if True else 4\n"
        target.write_text(old_line + new_line, encoding="utf-8")
        self._write_hook("PreToolUse", {"Path": str(target), "Target": "x", "Replacement": new_line}, "edit-0")
        output = self._write_hook("PostToolUse", {"Path": str(target), "Target": "x", "Replacement": new_line}, "edit-1")
        context = output["hookSpecificOutput"]["additionalContext"]
        self.assertIn("PY-TERNARY-PARENS", context)
        self.assertIn("2:", context)
        self.assertNotIn("\n1:", context)

    def test_a_file_no_rule_covers_is_left_alone(self) -> None:
        """A write outside every project with generated rules gets no answer."""
        patch = {"command": "*** Begin Patch\n*** Add File: notes.txt\n+text\n*** End Patch\n"}
        self.assertIsNone(self._write_hook("PreToolUse", patch, "call-3"))


class AntigravityAdapterTests(unittest.TestCase):
    """What the hook adapter hands the shared scripts, and the context it keeps for the model."""

    def test_questions_given_as_text_become_neutral_questions(self) -> None:
        """The question tool's JSON text becomes the list the question hooks read."""
        payload = {
            "hookEventName": "PreToolUse",
            "conversationId": "c-1",
            "toolCall": {
                "id": "t-1",
                "name": "ask_question",
                "args": {"questions": json.dumps([{"question": "どれ？", "is_multi_select": True, "options": ["A"]}])},
            },
        }
        hook_input = neutral_input(payload)
        self.assertEqual(hook_input["tool_use_id"], "t-1")
        self.assertEqual(
            hook_input["tool_input"]["questions"],
            [{"question": "どれ？", "header": "", "multiSelect": True, "options": [{"label": "A"}]}],
        )
        self.assertEqual(neutral_questions("not json"), [])

    def test_a_stop_after_a_forced_continuation_counts_as_sent_back(self) -> None:
        """A stop is a retry once executionNum is above 0, even while continuationActive stays false."""
        def is_sent_back(stop_fields: dict[str, Any]) -> bool:
            return neutral_input({"hookEventName": "Stop", **stop_fields})["stop_hook_active"]

        self.assertFalse(is_sent_back({"executionNum": 0, "continuationActive": False}))
        self.assertTrue(is_sent_back({"executionNum": 1, "continuationActive": False}))
        self.assertTrue(is_sent_back({"executionNum": 0, "continuationActive": True}))
        self.assertFalse(is_sent_back({}))
        self.assertFalse(is_sent_back({"executionNum": True}))

    def test_context_waits_for_the_next_model_call_once(self) -> None:
        """Context a tool hook added is delivered once, in order, and only to its own conversation."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_root = Path(temporary_directory)
            queue_context(data_root, "conversation-1", "first")
            queue_context(data_root, "conversation-1", "second")
            queue_context(data_root, "../escape", "ignored")
            self.assertEqual(take_context(data_root, "conversation-2"), [])
            self.assertEqual(take_context(data_root, "conversation-1"), ["first", "second"])
            self.assertEqual(take_context(data_root, "conversation-1"), [])

    def test_a_prompt_hook_runs_once_for_each_new_input(self) -> None:
        """The event before a model call comes once per call; a prompt hook runs for the first of them."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            data_root = Path(temporary_directory)
            self.assertTrue(is_new_prompt(data_root, "conversation-1", "agent-guards/a.py", "/workflow-status"))
            self.assertFalse(is_new_prompt(data_root, "conversation-1", "agent-guards/a.py", "/workflow-status"))
            self.assertTrue(is_new_prompt(data_root, "conversation-1", "other/b.py", "/workflow-status"))
            self.assertTrue(is_new_prompt(data_root, "conversation-1", "agent-guards/a.py", "次へ進んでください"))
            self.assertFalse(is_new_prompt(data_root, "../escape", "agent-guards/a.py", "text"))
            self.assertFalse(is_new_prompt(data_root, "conversation-1", "agent-guards/a.py", None))

    def test_context_from_a_prompt_hook_reaches_the_model_call(self) -> None:
        """Context a prompt hook adds is injected into the model call it runs before."""
        output = {"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "additionalContext": "note"}}
        self.assertEqual(
            native_output("PreInvocation", output),
            {"injectSteps": [{"systemMessage": {"systemMessage": "note"}}]},
        )

    def test_the_context_hook_runs_with_its_single_argument(self) -> None:
        """The hook before each model call names no pack, and answers with the queued context."""
        with tempfile.TemporaryDirectory() as temporary_directory:
            adf_home = Path(temporary_directory)
            adapter_path = adf_home / "bin" / "adf_antigravity_hook.py"
            adapter_path.parent.mkdir()
            adapter_path.write_bytes((ANTIGRAVITY_LAUNCHERS / "adf_antigravity_hook.py").read_bytes())
            queue_context(adf_home, "conversation-1", "first")
            completed_process = subprocess.run(
                [sys.executable, str(adapter_path), "--deliver-context"],
                input=json.dumps({"conversationId": "conversation-1"}),
                capture_output=True,
                encoding="utf-8",
                check=True,
            )
            output = json.loads(completed_process.stdout)
            self.assertEqual(output["injectSteps"][0]["systemMessage"]["systemMessage"], "first")


if __name__ == "__main__":
    unittest.main()
