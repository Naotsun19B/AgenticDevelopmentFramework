"""Ask a subagent to report in the language the person writes in.

The case this exists for: a subagent writes its report in English, the main agent
reads it, and its next reply to the person drifts into English as well. The
Claude Code extension of this pack appends a request to the prompt of every
subagent. A harness whose hooks are plain commands cannot change that prompt, but
one that runs a hook when a subagent starts can add the same request to the
subagent's context.

That hook sees the subagent's own record, which holds the main agent's task text
and not the person's words. So this script answers two events:

- When the person submits a prompt, it remembers the language of that prompt for
  the session. A prompt that is only a command, with nothing to judge by, leaves
  the remembered language as it was.
- When a subagent starts, it adds the request when the remembered language is
  Japanese, or when nothing is remembered yet (Japanese is the default, as for the
  other language guards).

Contract with the harness: the payload arrives as JSON on standard input with the
session at ``session_id``, the event at ``hook_event_name``
(``UserPromptSubmit`` or ``SubagentStart``) and, for a prompt, its text at
``prompt``. The process always exits with code 0. It prints one JSON object with
the request as additional context when a subagent starts and gets one, and
nothing otherwise. Any failure lets the event pass unchanged.
"""

from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path
from typing import Any, Final

from hook_io import EXIT_SUCCESS, read_payload, write_output
from response_language import LANGUAGE_JAPANESE, detect_person_language

# Event of a prompt the person submitted.
EVENT_PROMPT_SUBMIT: Final = "UserPromptSubmit"

# Event of a subagent that starts.
EVENT_SUBAGENT_START: Final = "SubagentStart"

# Request added to a subagent's context. The same wording the Claude Code extension appends to a prompt.
LANGUAGE_REQUEST: Final = "（報告は日本語で書いてください。コード・識別子・ログの引用は原文のままで構いません。）"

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


def remember_prompt_language(root: Path, session_id: object, prompt: object) -> None:
    """Remember the language of a prompt the person submitted, unless it gives nothing to judge by."""
    state_path = _state_path(root, session_id)
    language = (detect_person_language(prompt) if isinstance(prompt, str) else None)
    if state_path is None or language is None:
        return

    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps({"language": language}), encoding="utf-8")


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


def handle(payload: dict[str, Any], root: Path) -> dict[str, Any] | None:
    """Return the output for one event, or None when there is nothing to print."""
    event = payload.get("hook_event_name")
    if event == EVENT_PROMPT_SUBMIT:
        remember_prompt_language(root, payload.get("session_id"), payload.get("prompt"))
        return None

    if event == EVENT_SUBAGENT_START and remembered_language(root, payload.get("session_id")) == LANGUAGE_JAPANESE:
        return {"hookSpecificOutput": {"hookEventName": EVENT_SUBAGENT_START, "additionalContext": LANGUAGE_REQUEST}}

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
