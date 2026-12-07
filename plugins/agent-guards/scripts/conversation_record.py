"""Read from a session's record what the person last wrote and what the agent last answered.

A harness hands a hook the path of the session's record: one JSON document per
line, appended as the session goes on. The guards need two things from it: the
language of the most recent message the person actually typed, and the agent's
final text after that message.

What a record looks like is up to the harness that writes it, so the record is
read by shape. Three shapes are known, all measured on real records:

- One message per line, with ``type`` saying who it is from and ``message.content``
  holding the text. A message from the person carries ``origin.kind`` "human".
  Hand-backs of delegated agents, task notifications and tool results are stored
  as messages from the user as well, and are not the person writing.
- One event per line, where a finished item is ``type`` "event_msg" with
  ``payload.type`` "item_completed" and the item says whether it is the person's
  message or the agent's.
- Antigravity steps, with explicit user input and completed model responses
  distinguished from tool output by ``type`` and ``source``.

A line of neither shape is skipped.

A record that cannot be read gives no language at all, and the guards then check
nothing. A harness may name a record it never writes: Claude Code run with
``--no-session-persistence`` (how other agents start it for a second opinion)
passes a path to a file that does not exist. Such a run has no trace of who asked
or in which language, so assuming Japanese there only sends an English answer to
an English request back. A record that can be read but holds no message of the
person that can be judged is different: the person is there, but has typed only
commands, and the default language is used.
"""

from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Any, Final

from response_language import LANGUAGE_JAPANESE, detect_person_language

# The entry holds what the person typed.
AUTHOR_PERSON: Final = "person"

# The entry holds what the agent wrote.
AUTHOR_AGENT: Final = "agent"

# Language assumed when the record can be read but no message of the person can be judged, as in a
# session driven by command buttons: the guards exist for people who write Japanese, and a guard
# that gave up here would let the drift it is meant to catch pass.
DEFAULT_LANGUAGE: Final = LANGUAGE_JAPANESE

# Longest excerpt of a message quoted back to the agent.
EXCERPT_LENGTH: Final = 80

# Excerpt reported when the record cannot be read, and the language is unknown.
_UNREADABLE_RECORD_NOTE: Final = "(session record unreadable - language unknown)"

# Excerpt reported when the record holds no message of the person that can be judged.
_NO_MESSAGE_NOTE: Final = "(no judgeable user message - defaulting to Japanese)"

# Item types of the event shape, by author.
_EVENT_ITEM_AUTHORS: Final = {"UserMessage": AUTHOR_PERSON, "AgentMessage": AUTHOR_AGENT}


@dataclass(frozen=True)
class RecordEntry:
    """One message of a session's record."""

    # Who wrote the message: the person or the agent.
    author: str

    # Text of the message, without tool calls, tool results and images.
    text: str


@dataclass(frozen=True)
class PersonLanguage:
    """The language the person writes in, and what it was judged from."""

    # Language of the most recent message that could be judged, or the default. None when the record
    # cannot be read: nothing shows which language the person writes in, and the guards check nothing.
    language: str | None

    # Start of the message the language was judged from, or a note saying why the default was used or
    # why the language is unknown.
    excerpt: str


def excerpt_of(text: str) -> str:
    """Return the start of a text on one line, short enough to quote back to the agent."""
    return text.strip().replace("\n", " ")[:EXCERPT_LENGTH]


def entry_of(line_document: object) -> RecordEntry | None:
    """Return the message one line of a record holds, or None when it is neither the person's nor the agent's."""
    if not isinstance(line_document, dict):
        return None

    if line_document.get("type") == "event_msg":
        return _event_entry_of(line_document.get("payload"))

    if "step_index" in line_document and "source" in line_document:
        return _antigravity_entry_of(line_document)

    return _message_entry_of(line_document)


def _antigravity_entry_of(step: dict[str, Any]) -> RecordEntry | None:
    """Read explicit prompts and model text, skipping thinking, tools, and generated input."""
    content = step.get("content")
    if step.get("status") != "DONE" or not isinstance(content, str):
        return None

    if step.get("source") == "USER_EXPLICIT" and step.get("type") == "USER_INPUT":
        return RecordEntry(author=AUTHOR_PERSON, text=_antigravity_request_of(content))

    if step.get("source") == "MODEL" and step.get("type") == "PLANNER_RESPONSE" and not step.get("tool_calls"):
        return RecordEntry(author=AUTHOR_AGENT, text=content)

    return None


def _antigravity_request_of(content: str) -> str:
    """Extract the user request from an Antigravity prompt wrapped with session metadata."""
    request_tag = "<USER_REQUEST>"
    stripped = content.lstrip()
    if not stripped.startswith(request_tag):
        return content

    request, closing_tag, _ = stripped[len(request_tag):].partition("</USER_REQUEST>")
    return request.strip() if closing_tag else content


def entries_from_the_end(record_path: object) -> Iterator[RecordEntry] | None:
    """Return the messages of a record, newest first, or None when the record cannot be read."""
    if not isinstance(record_path, str) or not record_path:
        return None

    try:
        with open(record_path, encoding="utf-8") as record_file:
            record_lines = record_file.readlines()
    except (OSError, UnicodeDecodeError):
        return None

    return _entries_of(reversed(record_lines))


def person_language_of(record_path: object, last_user_input: object = None) -> PersonLanguage:
    """Return the language of the most recent message the person typed that can be judged.

    The language is None when the record cannot be read, and the default when it can be read but
    holds no message of the person that can be judged.
    """
    if isinstance(last_user_input, str):
        request = _antigravity_request_of(last_user_input)
        language = detect_person_language(request)
        if language is not None:
            return PersonLanguage(language=language, excerpt=excerpt_of(request))

    entries = entries_from_the_end(record_path)
    if entries is None:
        return PersonLanguage(language=None, excerpt=_UNREADABLE_RECORD_NOTE)

    for entry in entries:
        if entry.author != AUTHOR_PERSON:
            continue

        language = detect_person_language(entry.text)
        if language is not None:
            return PersonLanguage(language=language, excerpt=excerpt_of(entry.text))

    return PersonLanguage(language=DEFAULT_LANGUAGE, excerpt=_NO_MESSAGE_NOTE)


def final_reply_of(record_path: object) -> str | None:
    """Return the agent's last text after the person's latest message, or None when there is none."""
    entries = entries_from_the_end(record_path)
    if entries is None:
        return None

    for entry in entries:
        if entry.author == AUTHOR_PERSON:
            return None

        reply = entry.text.strip()
        if reply:
            return reply

    return None


def _entries_of(record_lines: Iterator[str]) -> Iterator[RecordEntry]:
    """Yield the message of each line that holds one, in the order the lines are given."""
    for record_line in record_lines:
        try:
            line_document = json.loads(record_line)
        except ValueError:
            continue

        entry = entry_of(line_document)
        if entry is not None:
            yield entry


def _message_entry_of(line_document: dict[str, Any]) -> RecordEntry | None:
    """Return the message of a line of the one-message-per-line shape."""
    message_type = line_document.get("type")
    if message_type == "assistant":
        return RecordEntry(author=AUTHOR_AGENT, text=_message_text_of(line_document))

    if message_type != "user" or not _is_typed_by_the_person(line_document):
        return None

    return RecordEntry(author=AUTHOR_PERSON, text=_message_text_of(line_document))


def _is_typed_by_the_person(line_document: dict[str, Any]) -> bool:
    """Return whether the person typed a message stored as coming from the user."""
    origin = line_document.get("origin")
    if isinstance(origin, dict):
        return origin.get("kind") == "human"

    # Older records carry no origin. Fall back to leaving out what the harness is known to mark.
    is_marked_by_the_harness = (
        line_document.get("isMeta") or
        line_document.get("isCompactSummary") or
        line_document.get("toolUseResult")
    )
    return not is_marked_by_the_harness


def _message_text_of(line_document: dict[str, Any]) -> str:
    """Return the text blocks of a message, joined. Tool results and images are not text anyone wrote."""
    message = line_document.get("message")
    content = (message.get("content") if isinstance(message, dict) else None)
    if isinstance(content, str):
        return content

    return _joined_text_of(content, text_block_types=("text",))


def _event_entry_of(payload: object) -> RecordEntry | None:
    """Return the message of a line of the one-event-per-line shape."""
    if not isinstance(payload, dict) or payload.get("type") != "item_completed":
        return None

    item = payload.get("item")
    if not isinstance(item, dict):
        return None

    author = _EVENT_ITEM_AUTHORS.get(str(item.get("type")))
    if author is None:
        return None

    return RecordEntry(author=author, text=_joined_text_of(item.get("content"), text_block_types=("text", "Text")))


def _joined_text_of(content: object, text_block_types: tuple[str, ...]) -> str:
    """Return the text of the blocks of the given types, one block per line."""
    if not isinstance(content, list):
        return ""

    return "\n".join(
        str(block.get("text") or "")
        for block in content
        if isinstance(block, dict) and block.get("type") in text_block_types
    )
