"""A minimal stdio MCP server the supervisor tests run, driven by environment variables.

FIXTURE_TOOLS_FILE: JSON list of the tool names `tools/list` returns, read at startup.
FIXTURE_LIST_CHANGED: "1" to declare `tools.listChanged: true` (false otherwise, as the UAIP bridge does).

Tools: `slow` answers after FIXTURE_SLOW_SECONDS (default 30), `exit_now` ends the process with code 7,
and any other listed tool answers at once with the process ID.
"""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from typing import Any, Final

# Exit code of the `exit_now` tool, so a test can tell it from a normal exit.
_EXIT_NOW_CODE: Final = 7

# Serializes stdout writes from the main loop and the `slow` tool's thread.
_output_lock = threading.Lock()


def _send(message: dict[str, Any]) -> None:
    """Write one JSON-RPC message line to stdout."""
    with _output_lock:
        sys.stdout.write(json.dumps(message) + "\n")
        sys.stdout.flush()


def _answer_later(request_id: Any, delay_seconds: float) -> None:
    """Answer a `slow` call after a delay, without blocking the main loop."""
    time.sleep(delay_seconds)
    _send({"jsonrpc": "2.0", "id": request_id, "result": {"content": [{"type": "text", "text": "slow done"}]}})


def main() -> None:
    """Serve requests until stdin closes."""
    with open(os.environ["FIXTURE_TOOLS_FILE"], encoding="utf-8") as tools_stream:
        tool_names = json.load(tools_stream)
    does_declare_list_changed = os.environ.get("FIXTURE_LIST_CHANGED") == "1"
    slow_seconds = float(os.environ.get("FIXTURE_SLOW_SECONDS", "30"))

    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        method = request.get("method")
        request_id = request["id"]
        if method == "initialize":
            _send({"jsonrpc": "2.0", "id": request_id, "result": {
                "protocolVersion": request["params"]["protocolVersion"],
                "capabilities": {"tools": {"listChanged": does_declare_list_changed}},
                "serverInfo": {"name": "fixture", "version": "1.0.0"},
            }})
        elif method == "tools/list":
            tools = [
                {"name": tool_name, "description": f"Fixture tool {tool_name}.", "inputSchema": {"type": "object"}}
                for tool_name in tool_names
            ]
            _send({"jsonrpc": "2.0", "id": request_id, "result": {"tools": tools}})
        elif method == "tools/call" and request["params"]["name"] == "slow":
            threading.Thread(target=_answer_later, args=(request_id, slow_seconds), daemon=True).start()
        elif method == "tools/call" and request["params"]["name"] == "exit_now":
            os._exit(_EXIT_NOW_CODE)
        elif method == "tools/call":
            text = f"pid={os.getpid()}"
            _send({"jsonrpc": "2.0", "id": request_id, "result": {"content": [{"type": "text", "text": text}]}})
        else:
            _send({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": "Method not found"}})

    # Exit at once even while a `slow` answer is pending, as a server does when its client leaves.
    os._exit(0)


if __name__ == "__main__":
    main()
