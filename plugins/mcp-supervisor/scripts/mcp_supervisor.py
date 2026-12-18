"""Relays a stdio MCP server unchanged and replaces its process on request, keeping the client's connection.

Usage (in an MCP client configuration, in place of the server's own command):

    python mcp_supervisor.py --name <label> -- <server command> [<server arguments>...]

Every byte the client and the server exchange is relayed as it is: the tool list, the capabilities
and every result reach the client exactly as the server wrote them. The supervisor only reads the
messages to remember the client's `initialize` handshake and which requests are still open.

A restart is asked for outside the MCP stream, through a loopback control channel that
`restart_server.py` reaches, so the server's tool list never gains a tool of the supervisor's.
On a restart the old process is stopped the way a disconnecting client stops it (its stdin is
closed), a new one is started with the same command, and the remembered handshake is replayed to
it. Requests the old process left unanswered are answered with an error. When the new process
lists different tools than the client last saw, `notifications/tools/list_changed` is sent if the
server declared `tools.listChanged`; otherwise the restart reports that the client must reconnect,
because a client ignores the notification from a server that did not declare it.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import secrets
import socket
import subprocess
import sys
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, BinaryIO, Final

import session_process

_logger = logging.getLogger(__name__)

# How long a stopping server may take to exit after its stdin is closed, before it is terminated.
_GRACEFUL_STOP_SECONDS: Final = 15.0

# How long a terminated server may take to exit before the restart gives up waiting for it.
_TERMINATE_WAIT_SECONDS: Final = 5.0

# How long the new server may take to answer the replayed handshake and the tool list.
_HANDSHAKE_TIMEOUT_SECONDS: Final = 60.0

# JSON-RPC error code sent for a request the replaced server never answered (internal error).
_ABANDONED_REQUEST_ERROR_CODE: Final = -32603

# Prefix of the request IDs the supervisor uses for its own requests, so their answers are not relayed.
_OWN_REQUEST_ID_PREFIX: Final = "mcp-supervisor:"


@dataclass
class _OwnRequest:
    """A request the supervisor sent to the server itself, waiting for its answer."""

    # Set when the answer has arrived.
    answered_event: threading.Event = field(default_factory=threading.Event)

    # The decoded answer, once it has arrived.
    response: dict[str, Any] | None = None


class _ServerGeneration:
    """One process of the supervised server, with the thread relaying its stdout to the client."""

    def __init__(self, supervisor: Supervisor, generation_number: int) -> None:
        # The supervisor this process reports to.
        self._supervisor = supervisor

        # Counts the processes started so far; the first one is 1.
        self.generation_number = generation_number

        # The running server process. Its stderr is the supervisor's, as the client gave it.
        self.process = subprocess.Popen(
            supervisor.server_command,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=None,
        )

        # Relays this process's stdout until it closes.
        self._reader_thread = threading.Thread(
            target=self._relay_stdout,
            name=f"server-stdout-{generation_number}",
            daemon=True,
        )
        self._reader_thread.start()

    def write_line(self, line: bytes) -> bool:
        """Write one message line to the server's stdin; False when the pipe is already closed."""
        if self.process.stdin is None:
            return False
        try:
            self.process.stdin.write(line)
            self.process.stdin.flush()
        except (BrokenPipeError, OSError, ValueError):
            return False
        return True

    def close_stdin(self) -> None:
        """Close the server's stdin, which an MCP stdio server takes as the client going away."""
        if self.process.stdin is not None:
            try:
                self.process.stdin.close()
            except OSError:
                pass

    def wait_for_relay_end(self, timeout_seconds: float) -> None:
        """Wait until every line the process wrote has been relayed."""
        self._reader_thread.join(timeout_seconds)

    def _relay_stdout(self) -> None:
        """Hand each line the server writes to the supervisor, then report the end of the stream."""
        assert self.process.stdout is not None
        for line in iter(self.process.stdout.readline, b""):
            self._supervisor.handle_server_line(self, line)
        self._supervisor.handle_server_stdout_closed(self)


class Supervisor:
    """Owns the client's stdio, the current server process and the control channel."""

    def __init__(self, server_name: str, server_command: list[str]) -> None:
        # Label the restart script selects this supervisor by.
        self.server_name = server_name

        # Command line that starts the supervised server, unchanged across restarts.
        self.server_command = server_command

        # Guards every field below that more than one thread touches.
        self._state_lock = threading.Lock()

        # Serializes writes to the client's stdout so lines never interleave.
        self._client_output_lock = threading.Lock()

        # Lets one restart run at a time.
        self._restart_lock = threading.Lock()

        # The client's stdout, written in binary so bytes pass through unchanged.
        self._client_output: BinaryIO = sys.stdout.buffer

        # The server process the client is talking to now.
        self._current_generation: _ServerGeneration | None = None

        # Number of server processes started so far.
        self._generation_count = 0

        # True while a restart is replacing the process; client lines wait in `_held_client_lines`.
        self._is_restarting = False

        # True once the client closed stdin, so the server's end is the supervisor's own shutdown.
        self._is_client_gone = False

        # Client lines received during a restart, forwarded once the new process is ready.
        self._held_client_lines: list[tuple[bytes, dict[str, Any] | None]] = []

        # The client's `initialize` request, as decoded JSON, replayed to every new process.
        self._initialize_request: dict[str, Any] | None = None

        # The client's `notifications/initialized` line, replayed as it is.
        self._initialized_notification_line: bytes | None = None

        # Whether the server declared `tools.listChanged` in its latest `initialize` answer.
        self._does_server_announce_tool_changes = False

        # Requests forwarded to the current process and not answered yet: encoded ID to the ID itself.
        self._open_client_requests: dict[str, Any] = {}

        # Encoded IDs of open client `tools/list` requests, so their answers update `_client_visible_tools`.
        self._open_tools_list_ids: set[str] = set()

        # The tools of the last `tools/list` answer the client received, or None before the first one.
        self._client_visible_tools: list[Any] | None = None

        # Requests the supervisor sent itself, by their encoded ID.
        self._own_requests: dict[str, _OwnRequest] = {}

        # Number of requests the supervisor has sent itself, to make their IDs unique.
        self._own_request_count = 0

        # Shared secret the restart script must present on the control channel.
        self._control_token = secrets.token_hex(32)

        # Registry file announcing the control channel; removed when the supervisor exits.
        self._registry_path = session_process.REGISTRY_DIRECTORY / f"{os.getpid()}.json"

    def run(self) -> int:
        """Start the server and the control channel, relay the client's stdin, and return the exit code."""
        self._current_generation = self._start_generation()
        control_socket = self._open_control_channel()
        self._write_registry_entry(control_socket.getsockname()[1])
        try:
            for line in iter(sys.stdin.buffer.readline, b""):
                self._handle_client_line(line)
        finally:
            self._registry_path.unlink(missing_ok=True)
            control_socket.close()

        # The client went away: stop the server the same way the client would have stopped it.
        with self._restart_lock:
            with self._state_lock:
                self._is_client_gone = True
                final_generation = self._current_generation
        assert final_generation is not None
        final_generation.close_stdin()
        exit_code = final_generation.process.wait()
        final_generation.wait_for_relay_end(_TERMINATE_WAIT_SECONDS)
        return exit_code

    def handle_server_line(self, generation: _ServerGeneration, line: bytes) -> None:
        """Relay one line from a server process to the client, unless it answers the supervisor."""
        message = _decode_message(line)
        if message is not None and _is_response(message):
            encoded_id = _encode_id(message.get("id"))
            with self._state_lock:
                own_request = self._own_requests.pop(encoded_id, None)
                if own_request is None and generation is self._current_generation:
                    self._record_client_response(encoded_id, message)
            if own_request is not None:
                own_request.response = message
                own_request.answered_event.set()
                return

        with self._state_lock:
            is_current = generation is self._current_generation
        if is_current:
            self._write_to_client(line)

    def handle_server_stdout_closed(self, generation: _ServerGeneration) -> None:
        """Exit with the server's code when the current server ends unasked, as the server alone would."""
        with self._state_lock:
            has_ended_unasked = (
                generation is self._current_generation and
                not self._is_restarting and
                not self._is_client_gone
            )
        if not has_ended_unasked:
            return

        exit_code = generation.process.wait()
        _logger.info("Server process %d exited with code %d; exiting too.", generation.process.pid, exit_code)
        self._registry_path.unlink(missing_ok=True)
        with self._client_output_lock:
            self._client_output.flush()
        os._exit(exit_code)

    def restart(self) -> dict[str, Any]:
        """Replace the server process, replay the handshake and report what happened."""
        with self._restart_lock:
            with self._state_lock:
                if self._is_client_gone:
                    return {"ok": False, "error": "The client has disconnected; nothing was restarted."}
                self._is_restarting = True
                old_generation = self._current_generation
            assert old_generation is not None

            started_at = time.monotonic()
            old_exit_code = self._stop_generation(old_generation)
            # Let the old process's last answers reach the client first, so no request is answered twice.
            old_generation.wait_for_relay_end(_TERMINATE_WAIT_SECONDS)
            abandoned_request_count = self._answer_abandoned_requests()

            new_generation = self._start_generation()
            with self._state_lock:
                self._current_generation = new_generation
                initialize_request = self._initialize_request
                initialized_line = self._initialized_notification_line
                previous_tools = self._client_visible_tools

            report: dict[str, Any] = {
                "ok": True,
                "server_name": self.server_name,
                "old_pid": old_generation.process.pid,
                "old_exit_code": old_exit_code,
                "new_pid": new_generation.process.pid,
                "abandoned_request_count": abandoned_request_count,
                "handshake_replayed": False,
                "tools_changed": None,
                "list_changed_sent": False,
                "needs_reconnect": False,
            }
            try:
                if initialize_request is not None:
                    self._replay_handshake(new_generation, initialize_request, initialized_line, report)

                if report["ok"] and report["handshake_replayed"] and previous_tools is not None:
                    self._compare_tools(new_generation, previous_tools, report)
            except TimeoutError as timeout_error:
                report["ok"] = False
                report["error"] = str(timeout_error)
            finally:
                self._finish_restart(new_generation)

            report["elapsed_seconds"] = round(time.monotonic() - started_at, 3)
            report["message"] = _describe_report(report)
            return report

    def _record_client_response(self, encoded_id: str, message: dict[str, Any]) -> None:
        """Note what an answer to a client request tells about the server; the caller holds the state lock."""
        self._open_client_requests.pop(encoded_id, None)
        if encoded_id in self._open_tools_list_ids:
            self._open_tools_list_ids.discard(encoded_id)
            tools = message.get("result", {}).get("tools")
            if isinstance(tools, list):
                self._client_visible_tools = tools

        if self._initialize_request is not None and encoded_id == _encode_id(self._initialize_request.get("id")):
            self._does_server_announce_tool_changes = _declares_tool_list_changes(message)

    def _replay_handshake(
        self,
        generation: _ServerGeneration,
        initialize_request: dict[str, Any],
        initialized_line: bytes | None,
        report: dict[str, Any],
    ) -> None:
        """Send the client's remembered handshake to a new process, recording the outcome in the report."""
        initialize_response = self._send_own_request(generation, initialize_request)
        report["handshake_replayed"] = True
        report["server_info"] = initialize_response.get("result", {}).get("serverInfo")
        if "error" in initialize_response:
            report["ok"] = False
            report["error"] = initialize_response["error"]
            return

        with self._state_lock:
            self._does_server_announce_tool_changes = _declares_tool_list_changes(initialize_response)
        if initialized_line is not None:
            generation.write_line(initialized_line)

    def _compare_tools(self, generation: _ServerGeneration, previous_tools: list[Any], report: dict[str, Any]) -> None:
        """Tell the client about a changed tool list the way the server's declaration allows."""
        current_tools = self._list_all_tools(generation)
        report["tools_changed"] = current_tools != previous_tools
        if not report["tools_changed"]:
            return

        with self._state_lock:
            does_announce = self._does_server_announce_tool_changes
        if does_announce:
            self._write_to_client(_encode_message({"jsonrpc": "2.0", "method": "notifications/tools/list_changed"}))
            report["list_changed_sent"] = True
        else:
            report["needs_reconnect"] = True

    def _start_generation(self) -> _ServerGeneration:
        """Start one more server process."""
        with self._state_lock:
            self._generation_count += 1
            generation_number = self._generation_count
        return _ServerGeneration(self, generation_number)

    def _stop_generation(self, generation: _ServerGeneration) -> int | None:
        """Stop a server the way a disconnecting client does, terminating it only if it does not exit."""
        generation.close_stdin()
        try:
            return generation.process.wait(_GRACEFUL_STOP_SECONDS)
        except subprocess.TimeoutExpired:
            _logger.warning("Server process %d ignored its closed stdin; terminating it.", generation.process.pid)
        generation.process.terminate()
        try:
            return generation.process.wait(_TERMINATE_WAIT_SECONDS)
        except subprocess.TimeoutExpired:
            return None

    def _answer_abandoned_requests(self) -> int:
        """Answer every request the stopped server left open with an error, and return how many there were."""
        with self._state_lock:
            abandoned_ids = list(self._open_client_requests.values())
            self._open_client_requests.clear()
            self._open_tools_list_ids.clear()
        for request_id in abandoned_ids:
            self._write_to_client(_encode_message({
                "jsonrpc": "2.0",
                "id": request_id,
                "error": {
                    "code": _ABANDONED_REQUEST_ERROR_CODE,
                    "message": "The MCP server process was restarted before it answered this request.",
                },
            }))
        return len(abandoned_ids)

    def _finish_restart(self, new_generation: _ServerGeneration) -> None:
        """Leave restart mode and forward the client lines that arrived meanwhile."""
        while True:
            with self._state_lock:
                if not self._held_client_lines:
                    self._is_restarting = False
                    break
                held_lines = self._held_client_lines
                self._held_client_lines = []
            for line, message in held_lines:
                self._forward_client_line(new_generation, line, message)

    def _send_own_request(self, generation: _ServerGeneration, request: dict[str, Any]) -> dict[str, Any]:
        """Send a request of the supervisor's own to a server and wait for its answer."""
        with self._state_lock:
            self._own_request_count += 1
            request_id = f"{_OWN_REQUEST_ID_PREFIX}{self._own_request_count}"
            own_request = _OwnRequest()
            self._own_requests[_encode_id(request_id)] = own_request
        generation.write_line(_encode_message({**request, "id": request_id}))
        if not own_request.answered_event.wait(_HANDSHAKE_TIMEOUT_SECONDS):
            raise TimeoutError(f"The new server process did not answer {request.get('method')} in time.")
        assert own_request.response is not None
        return own_request.response

    def _list_all_tools(self, generation: _ServerGeneration) -> list[Any]:
        """Return every tool the server lists, following pagination."""
        tools: list[Any] = []
        cursor: str | None = None
        while True:
            params = ({} if cursor is None else {"cursor": cursor})
            response = self._send_own_request(generation, {"jsonrpc": "2.0", "method": "tools/list", "params": params})
            result = response.get("result", {})
            tools.extend(result.get("tools", []))
            cursor = result.get("nextCursor")
            if not cursor:
                return tools

    def _handle_client_line(self, line: bytes) -> None:
        """Remember what a client line means for a restart, then forward it or hold it."""
        message = _decode_message(line)
        with self._state_lock:
            if message is not None:
                method = message.get("method")
                if method == "initialize" and "id" in message:
                    self._initialize_request = message
                elif method == "notifications/initialized":
                    self._initialized_notification_line = line

            if self._is_restarting:
                self._held_client_lines.append((line, message))
                return
            current_generation = self._current_generation
        assert current_generation is not None
        self._forward_client_line(current_generation, line, message)

    def _forward_client_line(
        self,
        generation: _ServerGeneration,
        line: bytes,
        message: dict[str, Any] | None,
    ) -> None:
        """Forward one client line to a server, recording it first when it is a request."""
        if message is not None and "method" in message and "id" in message:
            encoded_id = _encode_id(message["id"])
            with self._state_lock:
                self._open_client_requests[encoded_id] = message["id"]
                if message["method"] == "tools/list":
                    self._open_tools_list_ids.add(encoded_id)
        generation.write_line(line)

    def _write_to_client(self, line: bytes) -> None:
        """Write one line to the client's stdout."""
        with self._client_output_lock:
            self._client_output.write(line)
            self._client_output.flush()

    def _open_control_channel(self) -> socket.socket:
        """Listen on a loopback port for restart requests, serving them on a background thread."""
        control_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        control_socket.bind(("127.0.0.1", 0))
        control_socket.listen()
        threading.Thread(
            target=self._serve_control_channel,
            args=(control_socket,),
            name="control-channel",
            daemon=True,
        ).start()
        return control_socket

    def _serve_control_channel(self, control_socket: socket.socket) -> None:
        """Answer one JSON request per connection: `status` or `restart`, with the token."""
        while True:
            try:
                connection, _address = control_socket.accept()
            except OSError:
                return
            with connection:
                try:
                    request_line = connection.makefile("rb").readline()
                    reply = self._handle_control_request(request_line)
                    connection.sendall(_encode_message(reply))
                except OSError as socket_error:
                    _logger.warning("A control connection failed: %s", socket_error)

    def _handle_control_request(self, request_line: bytes) -> dict[str, Any]:
        """Check the token and run the requested operation."""
        request = _decode_message(request_line)
        if request is None or not secrets.compare_digest(str(request.get("token", "")), self._control_token):
            return {"ok": False, "error": "The control request was malformed or its token did not match."}

        operation = request.get("operation")
        if operation == "restart":
            return self.restart()
        if operation == "status":
            with self._state_lock:
                current_generation = self._current_generation
                has_handshake = self._initialize_request is not None
            return {
                "ok": True,
                "server_name": self.server_name,
                "server_pid": (None if current_generation is None else current_generation.process.pid),
                "has_handshake": has_handshake,
            }
        return {"ok": False, "error": f"Unknown operation: {operation!r}."}

    def _write_registry_entry(self, control_port: int) -> None:
        """Publish how the restart script reaches this supervisor."""
        session_process.REGISTRY_DIRECTORY.mkdir(mode=0o700, parents=True, exist_ok=True)
        registry_entry = {
            "protocol_version": session_process.CONTROL_PROTOCOL_VERSION,
            "supervisor_pid": os.getpid(),
            "session_pid": session_process.find_session_pid(should_trust_pid_variables=False),
            "paseo_agent_id": os.environ.get("PASEO_AGENT_ID"),
            "server_name": self.server_name,
            "server_command": self.server_command,
            "working_directory": os.getcwd(),
            "control_port": control_port,
            "control_token": self._control_token,
        }
        temporary_path = self._registry_path.with_suffix(".tmp")
        temporary_path.write_text(json.dumps(registry_entry, indent=2), encoding="utf-8")
        os.replace(temporary_path, self._registry_path)


def _describe_report(report: dict[str, Any]) -> str:
    """Summarize a restart report in one sentence for whoever asked for the restart."""
    if not report["ok"]:
        return f"The restart failed: {report.get('error')}"
    if report["needs_reconnect"]:
        return (
            "The new server process is running, but its tool list differs from the one the client holds and "
            "the server does not declare tools.listChanged, so the client keeps the old list. Ask the user to "
            "reconnect the MCP server to load the new tool definitions."
        )
    if report["list_changed_sent"]:
        return "The new server process is running and the client was told its tool list changed."
    return "The new server process is running with the same tool list."


def _declares_tool_list_changes(initialize_response: dict[str, Any]) -> bool:
    """Return whether an `initialize` answer declares `tools.listChanged`."""
    capabilities = initialize_response.get("result", {}).get("capabilities", {})
    tools_capability = capabilities.get("tools")
    return isinstance(tools_capability, dict) and tools_capability.get("listChanged") is True


def _decode_message(line: bytes) -> dict[str, Any] | None:
    """Decode one JSON-RPC line, or return None when it is not a JSON object."""
    try:
        message = json.loads(line)
    except ValueError:
        return None
    return (message if isinstance(message, dict) else None)


def _encode_message(message: dict[str, Any]) -> bytes:
    """Encode a message the supervisor writes itself as one newline-terminated line."""
    return json.dumps(message, ensure_ascii=False, separators=(",", ":")).encode("utf-8") + b"\n"


def _encode_id(request_id: Any) -> str:
    """Encode a JSON-RPC ID so that the number 1 and the string "1" stay distinct keys."""
    return json.dumps(request_id)


def _is_response(message: dict[str, Any]) -> bool:
    """Return whether a message answers a request rather than asking or notifying."""
    return "id" in message and "method" not in message and ("result" in message or "error" in message)


def _parse_arguments(arguments: list[str]) -> argparse.Namespace:
    """Split the supervisor's own options from the server command after `--`."""
    if "--" not in arguments:
        raise SystemExit("usage: mcp_supervisor.py [--name NAME] -- <server command> [<arguments>...]")
    separator_index = arguments.index("--")
    parser = argparse.ArgumentParser(prog="mcp_supervisor.py")
    parser.add_argument("--name", help="Label restart_server.py selects this server by; use the server's key.")
    options = parser.parse_args(arguments[:separator_index])
    options.server_command = arguments[separator_index + 1:]
    if not options.server_command:
        raise SystemExit("mcp_supervisor.py: the server command after `--` is empty.")
    if options.name is None:
        options.name = Path(options.server_command[-1]).stem
    return options


def main() -> int:
    """Run the supervisor until the client disconnects or the server exits on its own."""
    logging.basicConfig(level=logging.INFO, format="mcp-supervisor: %(message)s", stream=sys.stderr)
    options = _parse_arguments(sys.argv[1:])
    return Supervisor(options.name, options.server_command).run()


if __name__ == "__main__":
    sys.exit(main())
