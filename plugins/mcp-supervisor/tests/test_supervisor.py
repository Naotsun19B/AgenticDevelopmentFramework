"""Tests for mcp_supervisor.py and restart_server.py, played against the fixture server.

Run from the plugin folder:

    python -m unittest discover -s tests -v
"""

from __future__ import annotations

import json
import os
import random
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Any, Final

# Folder of the plugin under test.
_PLUGIN_DIRECTORY: Final = Path(__file__).resolve().parents[1]

# The supervisor script under test.
_SUPERVISOR_SCRIPT: Final = _PLUGIN_DIRECTORY / "scripts" / "mcp_supervisor.py"

# The restart script under test.
_RESTART_SCRIPT: Final = _PLUGIN_DIRECTORY / "scripts" / "restart_server.py"

# The MCP server the tests supervise.
_FIXTURE_SERVER: Final = _PLUGIN_DIRECTORY / "tests" / "fixtures" / "fixture_server.py"

# Upper bound for any single wait in these tests.
_WAIT_SECONDS: Final = 20.0

# The `initialize` request the test client sends.
_INITIALIZE_REQUEST: Final = {
    "jsonrpc": "2.0",
    "id": 1,
    "method": "initialize",
    "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "test", "version": "0"}},
}


class _TestClient:
    """Plays an MCP client over a child process's stdio, keeping every line it receives."""

    def __init__(self, command: list[str], environment: dict[str, str]) -> None:
        # The process the client talks to: the supervisor or the fixture server directly.
        self.process = subprocess.Popen(
            command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            env=environment,
        )

        # Every line received so far, as raw bytes.
        self.received_lines: list[bytes] = []

        # Wakes waiters when a line arrives.
        self._received_condition = threading.Condition()

        threading.Thread(target=self._read_stdout, daemon=True).start()

    def send(self, message: dict[str, Any]) -> None:
        """Send one message line."""
        assert self.process.stdin is not None
        self.process.stdin.write(json.dumps(message).encode("utf-8") + b"\n")
        self.process.stdin.flush()

    def wait_for(self, predicate: Any) -> tuple[bytes, dict[str, Any]]:
        """Return the first received line whose decoded message satisfies the predicate."""
        deadline = time.monotonic() + _WAIT_SECONDS
        with self._received_condition:
            while True:
                for line in self.received_lines:
                    message = json.loads(line)
                    if predicate(message):
                        return line, message
                remaining_seconds = deadline - time.monotonic()
                if remaining_seconds <= 0:
                    raise AssertionError("No matching message arrived in time.")
                self._received_condition.wait(remaining_seconds)

    def wait_for_id(self, request_id: Any) -> dict[str, Any]:
        """Return the answer to a request."""
        return self.wait_for(lambda message: message.get("id") == request_id and "method" not in message)[1]

    def count(self, predicate: Any) -> int:
        """Return how many received messages satisfy the predicate."""
        with self._received_condition:
            return sum(1 for line in self.received_lines if predicate(json.loads(line)))

    def handshake(self) -> tuple[bytes, bytes]:
        """Run initialize, initialized and tools/list; return the raw answer lines of the two requests."""
        self.send(_INITIALIZE_REQUEST)
        initialize_line, _message = self.wait_for(lambda message: message.get("id") == 1)
        self.send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        self.send({"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
        tools_line, _message = self.wait_for(lambda message: message.get("id") == 2)
        return initialize_line, tools_line

    def call_tool(self, request_id: Any, tool_name: str) -> None:
        """Send a tools/call request without waiting for its answer."""
        self.send({"jsonrpc": "2.0", "id": request_id, "method": "tools/call", "params": {"name": tool_name}})

    def close(self) -> int:
        """Close stdin and return the process's exit code."""
        assert self.process.stdin is not None
        self.process.stdin.close()
        return self.process.wait(_WAIT_SECONDS)

    def _read_stdout(self) -> None:
        """Collect stdout lines until the stream ends."""
        assert self.process.stdout is not None
        for line in iter(self.process.stdout.readline, b""):
            with self._received_condition:
                self.received_lines.append(line)
                self._received_condition.notify_all()


class SupervisorTests(unittest.TestCase):
    """The supervisor relays unchanged, restarts in place and stays within its own session."""

    def setUp(self) -> None:
        """Give each test its own tool list file and its own fake session."""
        self._temporary_directory = tempfile.TemporaryDirectory()
        self._tools_file = Path(self._temporary_directory.name) / "tools.json"
        self._write_tools(["fast", "slow", "exit_now"])
        self._session_pid = str(random.randint(10_000_000, 99_999_999))
        self._environment = {
            **os.environ,
            "FIXTURE_TOOLS_FILE": str(self._tools_file),
            "MCP_SUPERVISOR_SESSION_PID": self._session_pid,
        }
        self._clients: list[_TestClient] = []

    def tearDown(self) -> None:
        """Stop every process a test left running."""
        for client in self._clients:
            if client.process.poll() is None:
                client.process.kill()
                client.process.wait(_WAIT_SECONDS)
            for stream in (client.process.stdin, client.process.stdout):
                if stream is not None:
                    try:
                        stream.close()
                    except OSError:
                        pass
        self._temporary_directory.cleanup()

    def test_relays_handshake_and_tool_list_byte_for_byte(self) -> None:
        """The client receives exactly the bytes the server writes when it runs without the supervisor."""
        direct_lines = self._start_direct().handshake()
        supervised_lines = self._start_supervised().handshake()
        self.assertEqual(direct_lines, supervised_lines)

    def test_restart_replaces_process_and_keeps_connection(self) -> None:
        """After a restart the same connection reaches a new process; an unchanged tool list sends nothing."""
        client = self._start_supervised()
        client.handshake()
        client.call_tool(3, "fast")
        old_text = client.wait_for_id(3)["result"]["content"][0]["text"]

        restart_report = self._restart()
        client.call_tool(4, "fast")
        new_text = client.wait_for_id(4)["result"]["content"][0]["text"]

        self.assertTrue(restart_report["ok"])
        self.assertTrue(restart_report["handshake_replayed"])
        self.assertFalse(restart_report["tools_changed"])
        self.assertNotEqual(old_text, new_text)
        self.assertEqual(new_text, f"pid={restart_report['new_pid']}")
        self.assertEqual(client.count(lambda message: "mcp-supervisor:" in json.dumps(message)), 0)
        self.assertEqual(client.count(lambda message: message.get("method", "").startswith("notifications/")), 0)

    def test_changed_tools_send_list_changed_when_declared(self) -> None:
        """A server declaring tools.listChanged gets the notification sent for it."""
        self._environment["FIXTURE_LIST_CHANGED"] = "1"
        client = self._start_supervised()
        client.handshake()
        self._write_tools(["fast", "slow", "exit_now", "added"])

        restart_report = self._restart()
        client.wait_for(lambda message: message.get("method") == "notifications/tools/list_changed")

        self.assertTrue(restart_report["tools_changed"])
        self.assertTrue(restart_report["list_changed_sent"])
        self.assertFalse(restart_report["needs_reconnect"])

    def test_changed_tools_report_reconnect_when_not_declared(self) -> None:
        """A server not declaring tools.listChanged gets no notification; the report asks for a reconnect."""
        client = self._start_supervised()
        client.handshake()
        self._write_tools(["fast", "slow", "exit_now", "added"])

        restart_report = self._restart()

        self.assertTrue(restart_report["tools_changed"])
        self.assertFalse(restart_report["list_changed_sent"])
        self.assertTrue(restart_report["needs_reconnect"])
        self.assertIn("reconnect", restart_report["message"])
        self.assertEqual(client.count(lambda message: message.get("method") == "notifications/tools/list_changed"), 0)

    def test_open_request_is_answered_once_with_an_error(self) -> None:
        """A request the old process never answered gets one error answer and nothing later."""
        self._environment["FIXTURE_SLOW_SECONDS"] = "3"
        client = self._start_supervised()
        client.handshake()
        client.call_tool(9, "slow")
        time.sleep(0.3)

        restart_report = self._restart()
        error_answer = client.wait_for_id(9)
        time.sleep(4)

        self.assertEqual(restart_report["abandoned_request_count"], 1)
        self.assertEqual(error_answer["error"]["code"], -32603)
        self.assertEqual(client.count(lambda message: message.get("id") == 9), 1)

    def test_server_exit_ends_supervisor_with_the_same_code(self) -> None:
        """A server that exits on its own takes the supervisor with it, as the client would see without it."""
        client = self._start_supervised()
        client.handshake()
        client.call_tool(5, "exit_now")
        self.assertEqual(client.process.wait(_WAIT_SECONDS), 7)

    def test_client_disconnect_stops_the_server(self) -> None:
        """Closing the client's stdin closes the server's, and both exit normally."""
        client = self._start_supervised()
        client.handshake()
        restart_report = self._restart()
        self.assertEqual(client.close(), 0)
        time.sleep(0.5)
        self.assertNotIn(restart_report["new_pid"], _running_pids_of([restart_report["new_pid"]]))

    def test_other_session_is_not_touched(self) -> None:
        """The restart script of another session finds no supervisor and restarts nothing."""
        client = self._start_supervised()
        client.handshake()
        client.call_tool(3, "fast")
        old_text = client.wait_for_id(3)["result"]["content"][0]["text"]

        other_environment = {**self._environment, "MCP_SUPERVISOR_SESSION_PID": str(int(self._session_pid) + 1)}
        restart_result = self._run_restart_script(other_environment)
        client.call_tool(4, "fast")

        self.assertEqual(restart_result.returncode, 2)
        self.assertEqual(client.wait_for_id(4)["result"]["content"][0]["text"], old_text)

    def _start_direct(self) -> _TestClient:
        """Start the fixture server without the supervisor."""
        return self._track(_TestClient([sys.executable, str(_FIXTURE_SERVER)], self._environment))

    def _start_supervised(self) -> _TestClient:
        """Start the fixture server under the supervisor."""
        command = [
            sys.executable,
            str(_SUPERVISOR_SCRIPT),
            "--name",
            "fixture",
            "--",
            sys.executable,
            str(_FIXTURE_SERVER),
        ]
        client = self._track(_TestClient(command, self._environment))
        self._wait_for_registry()
        return client

    def _track(self, client: _TestClient) -> _TestClient:
        """Remember a client so tearDown stops it."""
        self._clients.append(client)
        return client

    def _wait_for_registry(self) -> None:
        """Wait until the supervisor of this test's session has published its control channel."""
        deadline = time.monotonic() + _WAIT_SECONDS
        while time.monotonic() < deadline:
            list_result = subprocess.run(
                [sys.executable, str(_RESTART_SCRIPT), "--list"],
                capture_output=True,
                text=True,
                env=self._environment,
            )
            if json.loads(list_result.stdout)["servers"]:
                return
            time.sleep(0.1)
        raise AssertionError("The supervisor never registered.")

    def _restart(self) -> dict[str, Any]:
        """Restart this test's supervised server and return the report."""
        restart_result = self._run_restart_script(self._environment)
        self.assertEqual(restart_result.returncode, 0, restart_result.stdout)
        return json.loads(restart_result.stdout)

    def _run_restart_script(self, environment: dict[str, str]) -> subprocess.CompletedProcess[str]:
        """Run the restart script for the fixture server."""
        return subprocess.run(
            [sys.executable, str(_RESTART_SCRIPT), "--name", "fixture"],
            capture_output=True,
            text=True,
            env=environment,
            timeout=_WAIT_SECONDS * 3,
        )

    def _write_tools(self, tool_names: list[str]) -> None:
        """Set the tool list the next fixture server process reads."""
        self._tools_file.write_text(json.dumps(tool_names), encoding="utf-8")


def _running_pids_of(pids: list[int]) -> list[int]:
    """Return which of the given PIDs belong to running processes."""
    sys.path.insert(0, str(_PLUGIN_DIRECTORY / "scripts"))
    # Imported here because the scripts folder is only on the path once the line above has run.
    import session_process

    return [pid for pid in pids if session_process.is_process_alive(pid)]


if __name__ == "__main__":
    unittest.main()
