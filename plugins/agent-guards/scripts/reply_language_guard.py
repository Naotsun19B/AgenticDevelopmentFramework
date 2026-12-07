"""Stop hook: end a turn in the language the person writes in.

The case this exists for: after a context compaction, a whole autonomous run went
on in English although the person writes Japanese. The summary of a compaction is
written in English, the run then has no message from the person for a long time,
and every tool result, delegated report and code edit in it is English. The rule
to answer in the person's language was in the instructions, and it had already
been broken and noted five times; a note does not help at the moment it is
furthest out of mind. So this checks the final message of the turn itself.

The person's language is taken from the most recent message they actually typed
(see ``conversation_record``). When that is Japanese and the final text of the
turn has no Japanese in its prose, stopping is refused and the agent is told to
write the reply again in Japanese. What counts as prose, and how many words make
a reply English, is decided in ``response_language``.

The refusal is made once per stop: when the hook already sent the agent back
(``stop_hook_active``), the next stop is let through, so a reply that cannot be
judged correctly never loops. Any failure to read the payload or the record lets
the stop through as well. A session without a record (Claude Code started with
``--no-session-persistence`` names a file it never writes) shows nothing of the
person's language, and its stop is let through even when the payload carries an
English reply: the request of such a run is often English.

Contract with the harness: the payload arrives as JSON on standard input with
``stop_hook_active``, the final text at ``last_assistant_message`` (read from the
record at ``transcript_path`` when the payload does not carry it), and the path
of the session's record. The process always exits with code 0. To refuse the stop
it prints one JSON object with ``decision`` "block", the reason, and a line for
the person at ``systemMessage``; to let the turn end it prints nothing.

One line per run is appended to a log in the user data area, so that whether the
hook runs at all can be checked. The line holds the time and the decision, and
nothing of the conversation.
"""

from __future__ import annotations

import datetime
import os
import sys
from pathlib import Path
from typing import Any, Final

from conversation_record import excerpt_of, final_reply_of, person_language_of
from hook_io import EXIT_SUCCESS, read_payload, write_output
from response_language import LANGUAGE_JAPANESE, is_english_reply

# Environment variable that moves the user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# The log of decisions, relative to the user data area.
DECISION_LOG_FILE: Final = "state/agent-guards/reply-language.log"

# Size at which the log is cut back to its newer half, in bytes.
MAXIMUM_LOG_BYTES: Final = 256 * 1024

# The stop was let through because the hook had already sent the agent back once.
DECISION_ALREADY_SENT_BACK: Final = "pass-already-sent-back"

# The stop was let through because the person does not write Japanese.
DECISION_NOT_JAPANESE: Final = "pass-user-not-japanese"

# The stop was let through because the record cannot be read, so the person's language is unknown.
DECISION_LANGUAGE_UNKNOWN: Final = "pass-user-language-unknown"

# The stop was let through because the reply is fine, or there is none to judge.
DECISION_PASS: Final = "pass"

# The stop was refused.
DECISION_REFUSE: Final = "refuse"

# Refusal shown to the agent.
_REFUSAL_MESSAGE: Final = (
    "Stop refused: the user writes Japanese, but the final message of this turn has no Japanese prose.\n"
    "Write the reply to the user again, in Japanese, as the final message. Do not repeat tool calls.\n"
    "If the reply had a 【次の推奨コマンド】 block, keep it unchanged (the same lines and arguments) at the very end "
    "of the rewritten reply. Do not run a command you recommended yourself.\n"
    "Last user message used for the judgement: {person_excerpt}\n"
    "Final message judged: {reply_excerpt}"
)

# Line shown to the person beside the harness's own label for a refused stop, which names no
# guard and reads like a failure. The refusal only happens when the person writes Japanese.
NOTICE_MESSAGE: Final = "応答の言語のガード: 英語で書かれた最後の応答を差し戻し、日本語で書き直させました（正常な動作です）"


def decide(payload: dict[str, Any]) -> tuple[str, str | None]:
    """Return the decision for one stop and, when the stop is refused, the reason for the agent."""
    if payload.get("stop_hook_active"):
        return DECISION_ALREADY_SENT_BACK, None

    record_path = payload.get("transcript_path")
    person_language = person_language_of(record_path, payload.get("last_user_input"))
    if person_language.language is None:
        return DECISION_LANGUAGE_UNKNOWN, None

    if person_language.language != LANGUAGE_JAPANESE:
        return DECISION_NOT_JAPANESE, None

    reply = _final_reply_of(payload, record_path)
    if reply is None or not is_english_reply(reply):
        return DECISION_PASS, None

    reason = _REFUSAL_MESSAGE.format(person_excerpt=person_language.excerpt, reply_excerpt=excerpt_of(reply))
    return DECISION_REFUSE, reason


def decision_log_path() -> Path:
    """Return the path of the log of decisions."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    user_data_directory = (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)
    return user_data_directory / DECISION_LOG_FILE


def write_log(log_path: Path, decision: str, now: datetime.datetime) -> None:
    """Append one line recording what the hook decided. A failure to write is ignored.

    The log exists to show that the hook runs; it must never be the reason a turn cannot end.
    """
    try:
        log_path.parent.mkdir(parents=True, exist_ok=True)
        if log_path.is_file() and log_path.stat().st_size > MAXIMUM_LOG_BYTES:
            log_lines = log_path.read_text(encoding="utf-8").splitlines(keepends=True)
            log_path.write_text("".join(log_lines[len(log_lines) // 2:]), encoding="utf-8")

        with log_path.open("a", encoding="utf-8") as log_file:
            log_file.write(f"{now.isoformat(timespec='seconds')}\t{decision}\n")
    except (OSError, UnicodeDecodeError):
        pass


def main() -> int:
    """Read the payload of a stop from standard input and refuse the stop when the reply is in the wrong language."""
    payload = read_payload()
    if payload is None:
        return EXIT_SUCCESS

    decision, reason = decide(payload)
    write_log(decision_log_path(), decision, datetime.datetime.now())
    if reason is not None:
        write_output({"decision": "block", "reason": reason, "systemMessage": NOTICE_MESSAGE})

    return EXIT_SUCCESS


def _final_reply_of(payload: dict[str, Any], record_path: object) -> str | None:
    """Return the final text of the turn: from the payload when it carries one, else from the record."""
    carried_reply = payload.get("last_assistant_message")
    if isinstance(carried_reply, str) and carried_reply.strip():
        return carried_reply.strip()

    return final_reply_of(record_path)


if __name__ == "__main__":
    sys.exit(main())
