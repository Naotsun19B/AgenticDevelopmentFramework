"""Restarts an MCP server that mcp_supervisor.py runs for the same agent session as this script.

Usage:

    python restart_server.py --list
    python restart_server.py [--name NAME]

Only supervisors that belong to this script's own session are considered, so a server another
session runs is never touched. Without `--name`, the one supervisor of this session is restarted;
when there are several, the name is required. The outcome is printed as JSON.
"""

from __future__ import annotations

import argparse
import json
import socket
import sys
from typing import Any, Final

import session_process

# How long to wait for a restart to finish, covering the server's stop and its new handshake.
_RESTART_REPLY_TIMEOUT_SECONDS: Final = 120.0

# How long to wait for the supervisor to accept the control connection.
_CONNECT_TIMEOUT_SECONDS: Final = 10.0


def _send_control_request(registry_entry: dict[str, Any], operation: str) -> dict[str, Any]:
    """Send one request on a supervisor's control channel and return its reply."""
    request = {"token": registry_entry["control_token"], "operation": operation}
    control_address = ("127.0.0.1", int(registry_entry["control_port"]))
    with socket.create_connection(control_address, timeout=_CONNECT_TIMEOUT_SECONDS) as connection:
        connection.settimeout(_RESTART_REPLY_TIMEOUT_SECONDS)
        connection.sendall(json.dumps(request).encode("utf-8") + b"\n")
        reply_line = connection.makefile("rb").readline()
    if not reply_line:
        return {"ok": False, "error": "The supervisor closed the control connection without replying."}
    return json.loads(reply_line)


def _print_json(value: dict[str, Any]) -> None:
    """Print a result for the caller to read."""
    print(json.dumps(value, indent=2, ensure_ascii=False))


def main() -> int:
    """List or restart this session's supervised servers; exit 0 on success, 1 on a failed restart, 2 on misuse."""
    parser = argparse.ArgumentParser(prog="restart_server.py")
    parser.add_argument("--name", help="The --name the supervisor was started with (the server's key).")
    parser.add_argument("--list", action="store_true", help="List this session's supervised servers.")
    options = parser.parse_args()

    session_pid = session_process.find_session_pid(should_trust_pid_variables=True)
    if session_pid is None:
        _print_json({
            "ok": False,
            "error": (
                "No agent session process was found for this script: no variable listed in "
                f"{session_process.SESSION_PID_VARIABLES_VARIABLE} holds the PID of a running process, and no "
                f"ancestor process has a name listed in {session_process.SESSION_PROCESS_NAMES_VARIABLE}. The "
                "launcher sets both variables."
            ),
        })
        return 2

    own_entries = [
        registry_entry
        for registry_entry in session_process.read_registry_entries()
        if registry_entry.get("session_pid") == session_pid
    ]
    if options.list:
        servers = [
            {
                "server_name": registry_entry.get("server_name"),
                "supervisor_pid": registry_entry.get("supervisor_pid"),
                "server_command": registry_entry.get("server_command"),
            }
            for registry_entry in own_entries
        ]
        _print_json({"ok": True, "session_pid": session_pid, "servers": servers})
        return 0

    candidates = (
        own_entries
        if options.name is None
        else [registry_entry for registry_entry in own_entries if registry_entry.get("server_name") == options.name]
    )
    if len(candidates) != 1:
        _print_json({
            "ok": False,
            "error": f"Expected exactly one supervised server in this session, found {len(candidates)}.",
            "session_pid": session_pid,
            "available_names": sorted(str(registry_entry.get("server_name")) for registry_entry in own_entries),
        })
        return 2

    target_entry = candidates[0]
    if target_entry.get("protocol_version") != session_process.CONTROL_PROTOCOL_VERSION:
        _print_json({
            "ok": False,
            "error": (
                f"The supervisor speaks control protocol {target_entry.get('protocol_version')!r} but this script "
                f"speaks {session_process.CONTROL_PROTOCOL_VERSION}. Ask the user to reconnect the MCP server so it "
                "starts with the installed supervisor."
            ),
        })
        return 2

    restart_reply = _send_control_request(target_entry, "restart")
    _print_json(restart_reply)
    return (0 if restart_reply.get("ok") else 1)


if __name__ == "__main__":
    sys.exit(main())
