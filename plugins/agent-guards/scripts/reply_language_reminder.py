"""Session-start hook: restate the reply language right after a compaction.

A compaction replaces the conversation with a summary that is written in English,
and what follows is often a long autonomous stretch with no message from the
person. That is where replies drifted into English although the person writes
Japanese. This puts the person's language back into the context at that moment,
judged from the most recent message they actually typed (see
``conversation_record``). ``reply_language_guard`` checks the result at the end of
each turn; this hook only makes the drift less likely to begin.

Nothing is added when the session starts for any other reason, when the person
writes English, or when the record cannot be read and the person's language is
unknown. Any failure lets the session start unchanged.

Contract with the harness: the payload arrives as JSON on standard input with the
reason the session starts at ``source`` ("compact" right after a compaction) and
the path of the session's record at ``transcript_path``. The process always exits
with code 0. To add the reminder it prints one JSON object carrying the text as
additional context; otherwise it prints nothing.
"""

from __future__ import annotations

import sys
from typing import Any, Final

from conversation_record import person_language_of
from hook_io import EXIT_SUCCESS, read_payload, write_output
from response_language import LANGUAGE_JAPANESE

# Value of the payload's "source" when the session starts again right after a compaction.
SOURCE_AFTER_COMPACTION: Final = "compact"

# Name of the hook event, when the payload does not carry it.
_HOOK_EVENT_NAME: Final = "SessionStart"

# Context added after a compaction when the person writes Japanese.
_JAPANESE_REMINDER: Final = (
    "Reply language: Japanese. The conversation was just compacted and the summary is in English, but the user "
    "writes Japanese (latest message: {person_excerpt}). Write every reply, progress note and question put to the "
    "user in Japanese until the user writes English. Subagent reports, notifications and tool output are not the user."
)


def reminder_for(payload: dict[str, Any]) -> str | None:
    """Return the reminder to add to the context, or None when nothing is to be added."""
    if payload.get("source") != SOURCE_AFTER_COMPACTION:
        return None

    person_language = person_language_of(payload.get("transcript_path"))
    if person_language.language != LANGUAGE_JAPANESE:
        return None

    return _JAPANESE_REMINDER.format(person_excerpt=person_language.excerpt)


def main() -> int:
    """Read the payload of a session start from standard input and print the reminder as additional context."""
    payload = read_payload()
    if payload is None:
        return EXIT_SUCCESS

    reminder = reminder_for(payload)
    if reminder is not None:
        write_output(
            {
                "hookSpecificOutput": {
                    "hookEventName": str(payload.get("hook_event_name") or _HOOK_EVENT_NAME),
                    "additionalContext": reminder,
                },
            }
        )

    return EXIT_SUCCESS


if __name__ == "__main__":
    sys.exit(main())
