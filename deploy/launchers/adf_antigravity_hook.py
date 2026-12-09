"""Run a shared ADF hook using Antigravity's native hook protocol.

Run as ``adf_antigravity_hook.py <pack> <script> [<server>]`` for a pack's hook, and as
``adf_antigravity_hook.py --deliver-context`` before each model call, to hand the model
the context that tool hooks added since the last call.

Antigravity has no event for a submitted prompt. A pack's prompt hook is registered on the
event before each model call instead, and the adapter runs it only when the person's latest
input differs from the one it last ran for, handing it the input as the prompt.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Final

# First argument that makes the adapter deliver queued context instead of running a pack's hook.
DELIVER_CONTEXT_ARGUMENT: Final = "--deliver-context"

# Folder, below the ADF home, of the context tool hooks left for each conversation's next model call.
PENDING_CONTEXT_DIRECTORY: Final = "state/antigravity-hooks/context"

# Antigravity event before each model call, which stands in for the event of a submitted prompt.
BEFORE_MODEL_CALL_EVENT: Final = "PreInvocation"

# Neutral name of the event of a submitted prompt, which the shared scripts read.
PROMPT_SUBMIT_EVENT: Final = "UserPromptSubmit"

# Folder, below the ADF home, of the latest input each prompt hook ran for, per conversation.
SEEN_PROMPT_DIRECTORY: Final = "state/antigravity-hooks/prompts"

# What a conversation identifier may look like; anything else is not used in a file name.
CONVERSATION_ID_PATTERN: Final = re.compile(r"[A-Za-z0-9-]+")


def neutral_questions(raw_questions: Any) -> list[dict[str, Any]]:
    """Return the questions of an ask_question call in the neutral shape the question hooks read.

    Antigravity passes the questions as JSON text, each with ``question``, ``is_multi_select`` and
    ``options`` given as plain strings. An option has no separate description, so its text becomes
    the label. Text that is not such a list yields no questions.
    """
    try:
        parsed = (json.loads(raw_questions) if isinstance(raw_questions, str) else raw_questions)
    except ValueError:
        return []

    questions: list[dict[str, Any]] = []
    for item in (parsed if isinstance(parsed, list) else []):
        if not isinstance(item, dict):
            continue

        options = item.get("options")
        questions.append({
            "question": str(item.get("question") or ""),
            "header": "",
            "multiSelect": item.get("is_multi_select") is True,
            "options": [{"label": str(option)} for option in (options if isinstance(options, list) else [])],
        })
    return questions


def is_continued_stop(payload: dict[str, Any]) -> bool:
    """Return whether a stop comes after a Stop hook already kept the agent going in this turn.

    Antigravity documents ``continuationActive`` for this, but in practice it stays false: a run
    whose reply stayed English was sent back nine times in a row until Antigravity's own limit on
    forced continuations ended it. ``executionNum`` does tell: it is 0 at the first stop of a turn,
    tool calls included, and counts up once for each continuation a Stop hook forced.
    """
    execution_number = payload.get("executionNum")
    has_forced_execution = (
        isinstance(execution_number, int) and
        not isinstance(execution_number, bool) and
        execution_number > 0
    )
    return payload.get("continuationActive") is True or has_forced_execution


def neutral_input(payload: dict[str, Any], server: str = "") -> dict[str, Any] | None:
    """Normalize the event and ignore MCP calls outside the configured server prefix."""
    tool_call = payload.get("toolCall") or {}
    tool_name = tool_call.get("name", "")
    tool_input = dict(tool_call.get("args") or {})
    if tool_name == "run_command":
        tool_input["command"] = tool_input.get("CommandLine", "")

    if tool_name == "ask_question":
        tool_input["questions"] = neutral_questions(tool_input.get("questions"))

    if tool_name == "call_mcp_tool":
        server_name = str(tool_input.get("ServerName", ""))
        if server and not server_name.startswith(server):
            return None

        tool_name = f"mcp__{server_name}__{tool_input.get('ToolName', '')}"
        tool_input = tool_input.get("Arguments") or {}
    elif server:
        if not tool_name.startswith(f"mcp_{server}"):
            return None

        tool_name = f"mcp__{tool_name[4:]}"

    return {
        "session_id": payload.get("conversationId"),
        "cwd": payload.get("cwd"),
        "hook_event_name": payload.get("hookEventName"),
        "transcript_path": payload.get("transcriptPath"),
        "last_user_input": payload.get("lastUserInput"),
        "stop_hook_active": is_continued_stop(payload),
        "stop_is_idle": payload.get("fullyIdle"),
        "stop_reason": payload.get("terminationReason"),
        "native_stop_error": (payload.get("error") if payload.get("terminationReason") == "ERROR" else None),
        "tool_name": tool_name,
        "tool_use_id": tool_call.get("id"),
        "tool_input": tool_input,
    }


def native_output(event: str, output: dict[str, Any]) -> dict[str, Any] | None:
    """Translate the result without granting permissions beyond Antigravity policy."""
    specific = output.get("hookSpecificOutput") or {}
    if event == "PreToolUse":
        if specific.get("permissionDecision") == "deny":
            return {"decision": "deny", "reason": specific.get("permissionDecisionReason", "")}

        # No decision leaves the tool call subject to Antigravity's own permission policy.
        return None

    if event == "Stop" and output.get("decision") == "block":
        return {"decision": "continue", "reason": output.get("reason", "")}

    context = specific.get("additionalContext")
    if event in ("SessionStart", BEFORE_MODEL_CALL_EVENT) and context:
        return {"injectSteps": [{"systemMessage": {"systemMessage": context}}]}

    return {}


def is_new_prompt(adf_home: Path, conversation_id: object, hook_key: str, prompt: object) -> bool:
    """Return whether a prompt hook has not yet run for the person's latest input, and remember that it has.

    The event before a model call comes several times for one input of the person (once for
    each model call of the turn), so a prompt hook runs for the first of them. The same input
    sent twice in a row counts once. An input that cannot be told apart runs nothing.
    """
    if (
        not isinstance(prompt, str) or
        not prompt.strip() or
        not isinstance(conversation_id, str) or
        not CONVERSATION_ID_PATTERN.fullmatch(conversation_id)
    ):
        return False

    hook_file_name = hashlib.sha256(hook_key.encode("utf-8")).hexdigest()[:16]
    seen_path = adf_home / SEEN_PROMPT_DIRECTORY / conversation_id / f"{hook_file_name}.txt"
    prompt_digest = hashlib.sha256(prompt.encode("utf-8")).hexdigest()
    try:
        if seen_path.read_text(encoding="utf-8") == prompt_digest:
            return False
    except OSError:
        pass

    seen_path.parent.mkdir(parents=True, exist_ok=True)
    seen_path.write_text(prompt_digest, encoding="utf-8")
    return True


def _pending_context_path(adf_home: Path, conversation_id: object) -> Path | None:
    """Return the file that holds a conversation's context waiting for the next model call, or None."""
    if not isinstance(conversation_id, str) or not re.fullmatch(r"[A-Za-z0-9-]+", conversation_id):
        return None

    return adf_home / PENDING_CONTEXT_DIRECTORY / f"{conversation_id}.jsonl"


def queue_context(adf_home: Path, conversation_id: object, context: str) -> None:
    """Keep context a tool hook added until the next model call of the conversation delivers it.

    Antigravity's tool hooks cannot add text the model reads, but a hook before
    each model call can, so the context waits in a file for that hook.
    """
    pending_path = _pending_context_path(adf_home, conversation_id)
    if pending_path is None or not context.strip():
        return

    pending_path.parent.mkdir(parents=True, exist_ok=True)
    with pending_path.open("a", encoding="utf-8") as pending_file:
        pending_file.write(json.dumps(context) + "\n")


def take_context(adf_home: Path, conversation_id: object) -> list[str]:
    """Return and forget the context waiting for a conversation's next model call."""
    pending_path = _pending_context_path(adf_home, conversation_id)
    if pending_path is None or not pending_path.is_file():
        return []

    lines = pending_path.read_text(encoding="utf-8").splitlines()
    pending_path.unlink()
    contexts: list[str] = []
    for line in lines:
        try:
            context = json.loads(line)
        except ValueError:
            continue

        if isinstance(context, str):
            contexts.append(context)
    return contexts


def deliver_context() -> int:
    """Answer a PreInvocation event with the context the tool hooks left for this conversation."""
    try:
        payload = json.load(sys.stdin.buffer)
        adf_home = Path(__file__).resolve().parent.parent
        contexts = take_context(adf_home, payload.get("conversationId"))
        if contexts:
            print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": "\n\n".join(contexts)}}]}))
    except (OSError, ValueError, AttributeError, TypeError) as error:
        print(f"ADF Antigravity hook context: {error}", file=sys.stderr)
        return 1

    return 0


def main(pack: str, script: str = "", server: str = "") -> int:
    """Dispatch a hook through the shared launcher and emit a decision when needed."""
    if pack == DELIVER_CONTEXT_ARGUMENT:
        return deliver_context()

    try:
        payload = json.load(sys.stdin.buffer)
        hook_input = neutral_input(payload, server)
        event = payload.get("hookEventName", "")
        if hook_input is None:
            return 0

        launcher = Path(__file__).resolve().with_name("adf_launch.py")
        if event == BEFORE_MODEL_CALL_EVENT:
            prompt = payload.get("lastUserInput")
            if not is_new_prompt(launcher.parent.parent, payload.get("conversationId"), f"{pack}/{script}", prompt):
                return 0

            hook_input = {**hook_input, "hook_event_name": PROMPT_SUBMIT_EVENT, "prompt": prompt}

        command = [sys.executable, str(launcher), pack, script]
        process = subprocess.run(
            command,
            input=json.dumps(hook_input).encode("utf-8"),
            stdout=subprocess.PIPE,
            cwd=payload.get("cwd") or None,
            env={**os.environ, "ADF_HOME": str(launcher.parent.parent), "PYTHONIOENCODING": "utf-8"},
            timeout=28,
            check=True,
        )
        output = json.loads(process.stdout or b"{}")
        context = (output.get("hookSpecificOutput") or {}).get("additionalContext")
        if event in ("PreToolUse", "PostToolUse") and isinstance(context, str):
            queue_context(launcher.parent.parent, payload.get("conversationId"), context)

        response = native_output(event, output)
        if response is not None:
            print(json.dumps(response))
    except (OSError, ValueError, AttributeError, TypeError, subprocess.SubprocessError) as error:
        print(f"ADF Antigravity hook {pack}/{script}: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
