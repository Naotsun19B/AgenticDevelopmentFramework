"""Keep the main agent answering in the person's language around subagents and commands.

The case this exists for: a subagent writes its report in English, the main agent
reads it, and its next reply to the person drifts into English as well. A person
who only presses command buttons gives the agent nothing in their own language to
follow, and the same drift happens. The Claude Code extension of this pack (the
language lock) appends a request to the prompt of every subagent and leaves a
note beside every report and every prompt that is only a command. A harness whose
hooks are plain commands cannot change a prompt, so this script does what such
hooks can:

- When the person submits a prompt, it remembers the language of that prompt for
  the session. A prompt that is only a command, with nothing to judge by, leaves
  the remembered language as it was and, in a Japanese session, gets a reminder.
- When a subagent starts, it adds the request for a Japanese report to the
  subagent's context. That hook sees the subagent's own record, which holds the
  main agent's task text and not the person's words, so the remembered language
  decides.
- After the tool that brings a subagent's report back, it leaves a note in a
  Japanese session: the long note when a report is English, the reminder
  otherwise. A harness that does not hand the tool's result to the hook gets
  the reminder.

Japanese is the default when nothing is remembered yet, as for the other language guards.

Contract with the harness: the payload arrives as JSON on standard input with the
session at ``session_id`` and the event at ``hook_event_name`` (``UserPromptSubmit``,
``SubagentStart`` or ``PostToolUse``). A prompt has its text at ``prompt``. After a
tool, ``tool_response`` holds the tool's result where the harness passes it, and
``last_user_input`` the person's latest input where the harness passes that. The
process always exits with code 0. It prints one JSON object with the text to add
as additional context, or nothing. Any failure lets the event pass unchanged.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Final

from hook_io import EXIT_SUCCESS, read_payload, write_output
from response_language import LANGUAGE_JAPANESE, detect_person_language, is_english_reply

# Event of a prompt the person submitted.
EVENT_PROMPT_SUBMIT: Final = "UserPromptSubmit"

# Event of a subagent that starts.
EVENT_SUBAGENT_START: Final = "SubagentStart"

# Event after a tool ran.
EVENT_AFTER_TOOL: Final = "PostToolUse"

# Request added to a subagent's context. The same wording the Claude Code extension appends to a prompt.
LANGUAGE_REQUEST: Final = "（報告は日本語で書いてください。コード・識別子・ログの引用は原文のままで構いません。）"

# Note beside an English report. The same wording the Claude Code extension adds.
ENGLISH_REPORT_NOTE: Final = (
    "[language-lock] この報告は英語ですが、ユーザーの直近メッセージは日本語です。"
    "応答は日本語で書いてください。"
)

# Note beside a Japanese report, a report the hook cannot read, and a prompt that is only a command.
# The same wording the Claude Code extension adds.
LANGUAGE_REMINDER_NOTE: Final = (
    "[language-lock] 応答言語は日本語です。報告・通知・コマンドが英語の形でも、"
    "途中の短い進捗の文を含めて日本語で書いてください。"
)

# Key of a subagent's final message in a status Codex reports when it waits for subagents.
_COMPLETED_STATUS: Final = "completed"

# Folder, below the framework's user data area, of the language remembered for each session.
_STATE_DIRECTORY: Final = ("state", "agent-guards", "person-language")

# What a session identifier may look like; anything else is not used in a file name.
_SESSION_ID_PATTERN: Final = re.compile(r"[A-Za-z0-9-]+")


def user_data_root() -> Path:
    """Return the framework's user data area, as the launcher reports it."""
    launcher = os.environ.get("ADF_LAUNCHER")
    if launcher:
        return Path(launcher).resolve().parent.parent

    adf_home = os.environ.get("ADF_HOME")
    return (Path(adf_home) if adf_home else Path.home() / ".adf")


def _state_path(root: Path, session_id: object) -> Path | None:
    """Return the file that holds a session's remembered language, or None for an unusable identifier."""
    if not isinstance(session_id, str) or not _SESSION_ID_PATTERN.fullmatch(session_id):
        return None

    return root.joinpath(*_STATE_DIRECTORY, f"{session_id}.json")


def remember_prompt_language(root: Path, session_id: object, prompt: object) -> str | None:
    """Remember the language of a prompt the person submitted and return it.

    Returns None, remembering nothing, when the prompt gives nothing to judge by.
    """
    state_path = _state_path(root, session_id)
    language = (detect_person_language(prompt) if isinstance(prompt, str) else None)
    if state_path is None or language is None:
        return language

    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps({"language": language}), encoding="utf-8")
    return language


def remembered_language(root: Path, session_id: object) -> str:
    """Return the language remembered for a session, or Japanese when none is."""
    state_path = _state_path(root, session_id)
    document: object = {}
    try:
        if state_path is not None:
            document = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        document = {}

    language = (document.get("language") if isinstance(document, dict) else None)
    return (language if isinstance(language, str) else LANGUAGE_JAPANESE)


def subagent_reports(tool_response: object) -> list[str]:
    """Return the final messages of the subagents a tool's result reports as completed.

    Codex reports the subagents it waited for as
    ``{"status": {<agent>: {"completed": <message>}}}``, given either as that object
    or as its JSON text. A subagent still running, or a result of another shape, has
    no final message.
    """
    document = tool_response
    if isinstance(tool_response, str):
        try:
            document = json.loads(tool_response)
        except ValueError:
            return []

    statuses = (document.get("status") if isinstance(document, dict) else None)
    if not isinstance(statuses, dict):
        return []

    reports: list[str] = []
    for status in statuses.values():
        report = (status.get(_COMPLETED_STATUS) if isinstance(status, dict) else None)
        if isinstance(report, str) and report.strip():
            reports.append(report)
    return reports


def _context_output(event: str, context: str) -> dict[str, Any]:
    """Return the output that adds a text to the agent's context."""
    return {"hookSpecificOutput": {"hookEventName": event, "additionalContext": context}}


def _note_after_tool(payload: dict[str, Any], root: Path) -> str | None:
    """Return the note to leave after the tool that brings a subagent's report back, or None."""
    last_user_input = payload.get("last_user_input")
    language = (detect_person_language(last_user_input) if isinstance(last_user_input, str) else None)
    if (language or remembered_language(root, payload.get("session_id"))) != LANGUAGE_JAPANESE:
        return None

    # Antigravity hands a hook nothing of the tool's result, so the report cannot be judged.
    if "tool_response" not in payload:
        return LANGUAGE_REMINDER_NOTE

    reports = subagent_reports(payload["tool_response"])
    if not reports:
        return None

    return (ENGLISH_REPORT_NOTE if any(is_english_reply(report) for report in reports) else LANGUAGE_REMINDER_NOTE)


def handle(payload: dict[str, Any], root: Path) -> dict[str, Any] | None:
    """Return the output for one event, or None when there is nothing to print."""
    event = payload.get("hook_event_name")
    session_id = payload.get("session_id")
    if event == EVENT_PROMPT_SUBMIT:
        prompt = payload.get("prompt")
        is_command_only = (
            isinstance(prompt, str) and
            prompt.strip() != "" and
            remember_prompt_language(root, session_id, prompt) is None
        )
        if is_command_only and remembered_language(root, session_id) == LANGUAGE_JAPANESE:
            return _context_output(EVENT_PROMPT_SUBMIT, LANGUAGE_REMINDER_NOTE)

        return None

    if event == EVENT_SUBAGENT_START and remembered_language(root, session_id) == LANGUAGE_JAPANESE:
        return _context_output(EVENT_SUBAGENT_START, LANGUAGE_REQUEST)

    if event == EVENT_AFTER_TOOL:
        note = _note_after_tool(payload, root)
        return (_context_output(EVENT_AFTER_TOOL, note) if note is not None else None)

    return None


def main() -> int:
    """Run the hook and always exit with success."""
    payload = read_payload()
    if payload is None:
        return EXIT_SUCCESS

    try:
        output_document = handle(payload, user_data_root())
    except OSError as error:
        print(f"subagent_language_request: {error}", file=sys.stderr)
        return EXIT_SUCCESS

    if output_document is not None:
        write_output(output_document)

    return EXIT_SUCCESS


if __name__ == "__main__":
    sys.exit(main())
