"""Run a shared ADF hook using Antigravity's native hook protocol."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any


def neutral_input(payload: dict[str, Any], server: str = "") -> dict[str, Any] | None:
    """Normalize the event and ignore MCP calls outside the configured server prefix."""
    tool_call = payload.get("toolCall") or {}
    tool_name = tool_call.get("name", "")
    tool_input = dict(tool_call.get("args") or {})
    if tool_name == "run_command":
        tool_input["command"] = tool_input.get("CommandLine", "")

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
        "stop_hook_active": payload.get("continuationActive", False),
        "stop_is_idle": payload.get("fullyIdle"),
        "stop_reason": payload.get("terminationReason"),
        "native_stop_error": (payload.get("error") if payload.get("terminationReason") == "ERROR" else None),
        "tool_name": tool_name,
        "tool_input": tool_input,
    }


def native_output(event: str, output: dict[str, Any]) -> dict[str, Any]:
    """Translate the result without granting permissions beyond Antigravity policy."""
    specific = output.get("hookSpecificOutput") or {}
    if event == "PreToolUse":
        if specific.get("permissionDecision") == "deny":
            return {"decision": "deny", "reason": specific.get("permissionDecisionReason", "")}

        # PreToolUse has no separate context field. Keep any advisory text in the decision reason.
        return {"decision": "allow", "reason": specific.get("additionalContext", "")}

    if event == "Stop" and output.get("decision") == "block":
        return {"decision": "continue", "reason": output.get("reason", "")}

    context = specific.get("additionalContext")
    if event == "SessionStart" and context:
        return {"injectSteps": [{"systemMessage": {"systemMessage": context}}]}

    return {}


def main(pack: str, script: str, server: str = "") -> int:
    """Dispatch a hook through the shared launcher and emit one JSON response."""
    try:
        payload = json.load(sys.stdin.buffer)
        hook_input = neutral_input(payload, server)
        event = payload.get("hookEventName", "")
        if hook_input is None:
            print(json.dumps(native_output(event, {})))
            return 0

        launcher = Path(__file__).resolve().with_name("adf_launch.py")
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
        print(json.dumps(native_output(event, output)))
    except (OSError, ValueError, AttributeError, TypeError, subprocess.SubprocessError) as error:
        print(f"ADF Antigravity hook {pack}/{script}: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
