"""Finds the agent session process that owns the current process, and the registry both sides share.

The supervisor (started by the agent as an MCP server) and the restart script (started by the
same agent session through its shell tool) both resolve the agent process they belong to. Equal
PIDs mean the two belong to the same session, so a restart never touches a server another session
runs.
"""

from __future__ import annotations

import ctypes
import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

# Variable that lists the executable names of the agent processes a session can run in, separated by
# commas. This module knows no agent by name: whoever starts the scripts states the names here.
SESSION_PROCESS_NAMES_VARIABLE: Final = "ADF_SESSION_PROCESS_NAMES"

# Variable that lists, separated by commas, the environment variables through which an agent tells the
# processes of its shell tool its own PID.
SESSION_PID_VARIABLES_VARIABLE: Final = "ADF_SESSION_PID_VARIABLES"

# Lets a caller pin the session PID when the ancestry cannot be read (tests, sandboxes).
SESSION_PID_OVERRIDE_VARIABLE: Final = "MCP_SUPERVISOR_SESSION_PID"

# Folder where each running supervisor publishes how to reach its control channel.
REGISTRY_DIRECTORY: Final = Path(tempfile.gettempdir()) / "mcp-supervisor"

# Version of the registry entry and control channel format; both scripts refuse a different one.
CONTROL_PROTOCOL_VERSION: Final = 1


@dataclass(frozen=True)
class ProcessEntry:
    """One row of the process table: a process and the process that started it."""

    # Process ID of the parent process.
    parent_pid: int

    # Executable file name, without its folder.
    executable_name: str


def _read_windows_process_table() -> dict[int, ProcessEntry]:
    """Return every process on the machine, read through a Win32 toolhelp snapshot."""
    # Imported here because the module only exists on Windows.
    import ctypes.wintypes as wintypes

    class _ProcessEntry32W(ctypes.Structure):
        """The Win32 PROCESSENTRY32W structure that Process32FirstW and Process32NextW fill."""

        # Field layout of PROCESSENTRY32W, in declaration order.
        _fields_ = [
            ("dwSize", wintypes.DWORD),
            ("cntUsage", wintypes.DWORD),
            ("th32ProcessID", wintypes.DWORD),
            ("th32DefaultHeapID", ctypes.c_void_p),
            ("th32ModuleID", wintypes.DWORD),
            ("cntThreads", wintypes.DWORD),
            ("th32ParentProcessID", wintypes.DWORD),
            ("pcPriClassBase", ctypes.c_long),
            ("dwFlags", wintypes.DWORD),
            ("szExeFile", ctypes.c_wchar * 260),
        ]

    snapshot_process_flag = 0x2
    kernel32 = ctypes.windll.kernel32
    kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    snapshot_handle = kernel32.CreateToolhelp32Snapshot(snapshot_process_flag, 0)
    process_entry = _ProcessEntry32W()
    process_entry.dwSize = ctypes.sizeof(_ProcessEntry32W)
    process_table: dict[int, ProcessEntry] = {}
    try:
        has_entry = kernel32.Process32FirstW(snapshot_handle, ctypes.byref(process_entry))
        while has_entry:
            process_table[int(process_entry.th32ProcessID)] = ProcessEntry(
                parent_pid=int(process_entry.th32ParentProcessID),
                executable_name=process_entry.szExeFile,
            )
            has_entry = kernel32.Process32NextW(snapshot_handle, ctypes.byref(process_entry))
    finally:
        kernel32.CloseHandle(snapshot_handle)
    return process_table


def _read_posix_process_table() -> dict[int, ProcessEntry]:
    """Return every process on the machine, read through `ps`."""
    ps_output = subprocess.run(
        ["ps", "-A", "-o", "pid=,ppid=,comm="],
        capture_output=True,
        text=True,
        check=True,
    ).stdout
    process_table: dict[int, ProcessEntry] = {}
    for line in ps_output.splitlines():
        columns = line.split(None, 2)
        if len(columns) == 3:
            process_table[int(columns[0])] = ProcessEntry(
                parent_pid=int(columns[1]),
                executable_name=os.path.basename(columns[2]),
            )
    return process_table


def read_process_table() -> dict[int, ProcessEntry]:
    """Return every process on the machine, keyed by PID."""
    return (_read_windows_process_table() if sys.platform == "win32" else _read_posix_process_table())


def _listed_names(variable_name: str) -> tuple[str, ...]:
    """Return the names a comma-separated environment variable lists."""
    return tuple(name.strip() for name in os.environ.get(variable_name, "").split(",") if name.strip())


def find_session_pid(should_trust_pid_variables: bool) -> int | None:
    """Return the PID of the agent process this one belongs to, or None when there is none.

    Some agents set a variable with their own PID for the processes of their shell tool. The restart
    script trusts such a variable: a shell that starts a program and exits (as msys tools do) breaks
    the Windows parent chain the walk follows. An MCP server must not trust it: an agent does not
    set the variable for its MCP servers, so the value an MCP server sees is one inherited from an
    outer session (an agent started from another agent's shell tool). The walk stops at the nearest
    agent process, which an MCP server is a direct child of.
    """
    override_text = os.environ.get(SESSION_PID_OVERRIDE_VARIABLE, "")
    if override_text.isdigit():
        return int(override_text)

    if should_trust_pid_variables:
        for pid_variable in _listed_names(SESSION_PID_VARIABLES_VARIABLE):
            pid_text = os.environ.get(pid_variable, "")
            if pid_text.isdigit() and is_process_alive(int(pid_text)):
                return int(pid_text)

    session_process_names = {name.lower() for name in _listed_names(SESSION_PROCESS_NAMES_VARIABLE)}
    if not session_process_names:
        return None

    process_table = read_process_table()
    visited_pids: set[int] = set()
    current_pid = os.getppid()
    while current_pid in process_table and current_pid not in visited_pids:
        visited_pids.add(current_pid)
        process_entry = process_table[current_pid]
        if process_entry.executable_name.lower() in session_process_names:
            return current_pid
        current_pid = process_entry.parent_pid
    return None


def is_process_alive(pid: int) -> bool:
    """Return whether a process with this PID is running now."""
    if sys.platform == "win32":
        query_limited_information = 0x1000
        still_active = 259
        kernel32 = ctypes.windll.kernel32
        process_handle = kernel32.OpenProcess(query_limited_information, False, pid)
        if not process_handle:
            return False
        try:
            exit_code = ctypes.c_ulong()
            has_exit_code = kernel32.GetExitCodeProcess(process_handle, ctypes.byref(exit_code))
            return bool(has_exit_code) and exit_code.value == still_active
        finally:
            kernel32.CloseHandle(process_handle)

    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def read_registry_entries() -> list[dict[str, Any]]:
    """Return the registry entry of every supervisor that is still running, removing stale ones."""
    if not REGISTRY_DIRECTORY.is_dir():
        return []

    registry_entries: list[dict[str, Any]] = []
    for entry_path in sorted(REGISTRY_DIRECTORY.glob("*.json")):
        try:
            registry_entry = json.loads(entry_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        supervisor_pid = registry_entry.get("supervisor_pid")
        if isinstance(supervisor_pid, int) and is_process_alive(supervisor_pid):
            registry_entries.append(registry_entry)
        else:
            entry_path.unlink(missing_ok=True)
    return registry_entries
