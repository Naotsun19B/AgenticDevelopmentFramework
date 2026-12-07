"""Before-tool hook for the question tool: ask in the language the person writes in.

The case this exists for: after a long stretch with no message from the person -
English reports of delegated agents, task notifications, English code and commit
messages - the questions put to the person came out in English although they
write Japanese. It happened repeatedly, and a note was added after each one. The
note did not stop the next one, because the drift happens exactly when the note
is furthest out of mind. So this checks the outgoing question itself.

The person's language is taken from the most recent message they actually typed
(see ``conversation_record``). When that is Japanese, every question and every
option description must contain Japanese. Option labels and headers are not
checked: a label that is a file name or a header that is one English word is
legitimately ASCII. When the person wrote English, or the record cannot be read
and the person's language is unknown, nothing is checked.

Contract with the harness: the payload arrives as JSON on standard input with the
questions at ``tool_input.questions`` (each with ``question`` and ``options``,
each option with ``description``) and the path of the session's record at
``transcript_path``. The process always exits with code 0. To deny the question
it prints one JSON object that denies the tool call and carries the reason; to
allow it, it prints nothing. Any failure to read the payload lets the call
through: a broken guard must not block every question.
"""

from __future__ import annotations

import sys
from typing import Any, Final

from conversation_record import person_language_of
from hook_io import EXIT_SUCCESS, read_payload, write_output
from response_language import LANGUAGE_JAPANESE, has_japanese

# Name of the hook event, as the harnesses spell it in the hook output.
_HOOK_EVENT_NAME: Final = "PreToolUse"

# Denial shown to the agent. It names the field so that the rewrite is targeted.
_DENIAL_MESSAGE: Final = (
    "Question denied: the user writes Japanese, but {where} has no Japanese text.\n"
    "Rewrite every question and every option description in Japanese and ask again.\n"
    "Last user message used for the judgement: {person_excerpt}"
)


def first_without_japanese(questions: object) -> str | None:
    """Return where the first question text or option description without Japanese is, or None."""
    if not isinstance(questions, list):
        return None

    for question_number, question in enumerate(questions, start=1):
        if not isinstance(question, dict):
            continue

        if not has_japanese(str(question.get("question") or "")):
            return f"question {question_number}"

        options = question.get("options")
        for option_number, option in enumerate((options if isinstance(options, list) else []), start=1):
            description = str((option.get("description") if isinstance(option, dict) else None) or "")
            if description and not has_japanese(description):
                return f"question {question_number}, option {option_number} description"

    return None


def check_questions(payload: dict[str, Any]) -> str | None:
    """Return the reason to deny the questions of a payload, or None when they may be asked."""
    person_language = person_language_of(payload.get("transcript_path"), payload.get("last_user_input"))
    if person_language.language != LANGUAGE_JAPANESE:
        return None

    tool_input = payload.get("tool_input")
    questions = (tool_input.get("questions") if isinstance(tool_input, dict) else None)
    where = first_without_japanese(questions)
    if where is None:
        return None

    return _DENIAL_MESSAGE.format(where=where, person_excerpt=person_language.excerpt)


def main() -> int:
    """Read the payload of a question from standard input and deny a question in the wrong language."""
    payload = read_payload()
    if payload is None:
        return EXIT_SUCCESS

    reason = check_questions(payload)
    if reason is not None:
        write_output(
            {
                "hookSpecificOutput": {
                    "hookEventName": _HOOK_EVENT_NAME,
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason,
                },
            }
        )

    return EXIT_SUCCESS


if __name__ == "__main__":
    sys.exit(main())
