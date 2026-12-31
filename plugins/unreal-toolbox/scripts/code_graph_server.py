"""Run one read-only MCP per connection and share refresh work between connections."""

import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import sys
import threading
import time
from typing import BinaryIO


def validate_index(command: list[str], root: Path, label: str) -> dict:
    """Refuse unrelated labels because the native server exposes its entire database."""
    listing = json.loads(subprocess.check_output([*command, "list"], timeout=30))
    row, = [item for item in listing["labels"] if item["label"] == label]
    if row.get("frozen") or not Path(row["root"]).samefile(root) or row["files"] < 1:
        raise ValueError("Index does not match this project")

    # Native MCP exposes every label. Only accept snapshots in this project's namespace and root.
    for item in listing["labels"]:
        if item is row:
            continue

        if (
            item.get("frozen") is not True or
            not item["label"].startswith(label + "@") or
            not Path(item["root"]).samefile(root)
        ):
            raise ValueError("Unexpected label in project database")
    return row


def read_paseo_records(paseo: Path, query: str, parameters: tuple[str, ...] = ()) -> list[dict] | None:
    """Return the JSON records a query selects, or None before Paseo 0.23, which has no database."""
    database = paseo / "paseo.db"
    if not database.exists():
        return None

    # Read-only, because the running daemon owns the database.
    connection = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True)
    try:
        return [json.loads(content) for content, in connection.execute(query, parameters)]
    finally:
        connection.close()


def _claim(stream: BinaryIO) -> bool:
    """An OS lock expires with its owner, including after an abrupt client exit."""
    try:
        if os.name == "nt":
            import msvcrt  # Windows byte-range locking.

            msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl  # POSIX advisory locking.

            fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except BlockingIOError:
        return False
    except PermissionError:
        return False


def _watch(command: list[str], label: str, lock: Path, stopped: threading.Event) -> None:
    """Let another connection take over after the current owner closes."""
    while not stopped.is_set():
        with lock.open("a+b") as stream:
            stream.seek(0)
            if _claim(stream):
                while not stopped.is_set():
                    delay = max(0, min(120, lock.stat().st_mtime + 120 - time.time()))
                    if stream.seek(0, os.SEEK_END) and stopped.wait(delay):
                        return

                    with subprocess.Popen(
                        [*command, "watch", label, "--once"],
                        stdin=subprocess.DEVNULL,
                        stdout=subprocess.DEVNULL,
                    ) as child:
                        while child.poll() is None:
                            if stopped.wait(0.5):
                                child.terminate()
                                return
                        if child.returncode:
                            print(f"UCG refresh failed ({child.returncode})", file=sys.stderr)
                    stream.seek(0, os.SEEK_END)
                    if not stream.tell():
                        stream.write(b"1")
                        stream.flush()
                    os.utime(lock, None)
        stopped.wait(3)


def _activity_environment(target: dict, environment: dict[str, str]) -> dict[str, str]:
    """Forward only verified per-chat identity. Unattributed clients get a fresh connection ID."""
    excluded = {
        "UCG_SESSION_ID", "UCG_SESSION_NAME", "PASEO_AGENT_ID", "PASEO_WORKSPACE_ID", "PASEO_AGENT_CWD",
        "CODEX_THREAD_ID", "CLAUDE_CODE_SESSION_ID",
    }
    child = {key: value for key, value in environment.items() if key.upper() not in excluded}
    agent = environment.get("PASEO_AGENT_ID", "")
    directory = environment.get("PASEO_AGENT_CWD", "")
    workspace = environment.get("PASEO_WORKSPACE_ID", "")
    if (
        not re.fullmatch(r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}", agent) or
        not workspace or workspace != target.get("workspace") or
        not directory or Path(directory) != Path(target["root"])
    ):
        return child

    paseo = Path(environment.get("PASEO_HOME") or Path.home() / ".paseo")
    try:
        if (paseo / "server-id").read_text(encoding="utf-8-sig").strip() != target.get("daemon"):
            return child

        # A shared provider runtime is not evidence of a particular conversation.
        records = read_paseo_records(paseo, "SELECT record_json FROM agents WHERE id = ?", (agent,))
        if records is None:
            path, = (paseo / "agents").glob(f"*/{agent}.json")
            records = [json.loads(path.read_text(encoding="utf-8-sig"))]
        record, = records
        if (
            record["id"] == agent and record["workspaceId"] == workspace and
            Path(record["cwd"]) == Path(directory) and not record.get("archivedAt") and
            record["provider"] in ("codex", "codex-custom")
        ):
            child.update(UCG_SESSION_ID=agent, PASEO_AGENT_ID=agent)
    except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
        # History is optional and must never prevent an ordinary search.
        return child
    return child


def serve(root: Path, registry: Path, label: str) -> None:
    """Resolve executable and DB exclusively from the local user's approved binding."""
    records = json.loads(registry.read_text(encoding="utf-8-sig"))
    target, = [item for item in records if Path(item["root"]) == root and item["label"] == label]
    executable = Path(target["bin"]) / ("ucg.exe" if os.name == "nt" else "ucg")
    database = Path(target["database"])
    if (
        not executable.is_absolute() or
        not database.is_absolute() or
        not executable.is_file() or
        not database.is_file() or
        executable.resolve().is_relative_to(root)
    ):
        raise ValueError("Invalid UCG installation")

    command = [str(executable), "--db", str(database)]
    validate_index(command, root, label)
    stopped = threading.Event()
    lock = root / ".agents/unreal-code-graph/watch.lock"
    if lock.resolve() != lock:
        raise ValueError("Unexpected watch lock location")
    worker = threading.Thread(target=_watch, args=(command, label, lock, stopped))
    environment = _activity_environment(target, dict(os.environ))
    with subprocess.Popen([*command, "mcp", "--brief"], stdin=subprocess.PIPE, env=environment) as server:
        assert server.stdin is not None
        if target.get("allowIndex") is True and not os.environ.get("ADF_UCG_PROBE"):
            worker.start()

        try:
            for line in sys.stdin.buffer:
                server.stdin.write(line)
                server.stdin.flush()
        finally:
            stopped.set()
            server.stdin.close()
            if worker.is_alive():
                worker.join()
            try:
                server.wait(timeout=3)
            except subprocess.TimeoutExpired:
                server.kill()


if __name__ == "__main__":
    serve(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
