"""Limit one ADF task tree and report its share of the user's CPU budget."""

from __future__ import annotations

import atexit
import ctypes
import json
import logging
import os
import sys
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Final

_LOGGER: Final = logging.getLogger(__name__)
_HANDLE: Final = ctypes.c_void_p
_NUMBER: Final = ctypes.c_uint32
_SIZE: Final = ctypes.c_size_t
_KERNEL: Final = ctypes.WinDLL("kernel32", use_last_error=True)


class _ProcessEntry(ctypes.Structure):
    """PROCESSENTRY32W for enumerating executable names without opening processes."""

    # Layout includes the pointer-sized heap identifier.
    _fields_ = [
        ("size", _NUMBER),
        ("usage", _NUMBER),
        ("pid", _NUMBER),
        ("heap", _SIZE),
        ("details", _NUMBER * 5),
        ("name", ctypes.c_wchar * 260),
    ]


class _Limits(ctypes.Structure):
    """JOBOBJECT_BASIC_LIMIT_INFORMATION, including the priority ceiling."""

    # Native alignment varies with the interpreter's pointer size.
    _fields_ = [
        ("times", ctypes.c_int64 * 2),
        ("flags", _NUMBER),
        ("working_set", _SIZE * 2),
        ("processes", _NUMBER),
        ("affinity", _SIZE),
        ("priority", _NUMBER),
        ("scheduling", _NUMBER),
    ]


def _check(result: int) -> None:
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())


def _processes() -> list[tuple[str, int]]:
    """Read only image names and process IDs, without inspecting command lines."""
    _KERNEL.CreateToolhelp32Snapshot.restype = _HANDLE
    snapshot = _HANDLE(_KERNEL.CreateToolhelp32Snapshot(2, 0))
    if snapshot.value == _HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())

    try:
        entry = _ProcessEntry()
        entry.size = ctypes.sizeof(entry)
        _check(_KERNEL.Process32FirstW(snapshot, ctypes.byref(entry)))
        entries = [(entry.name, entry.pid)]
        while _KERNEL.Process32NextW(snapshot, ctypes.byref(entry)):
            entries.append((entry.name, entry.pid))

        return entries
    finally:
        _KERNEL.CloseHandle(snapshot)


def _applications() -> set[str]:
    """Match the persisted name even after a process restarts with a new PID."""
    return {name.casefold() for name, _ in _processes()}


def _choices(entries: list[tuple[str, int]]) -> list[dict[str, Any]]:
    """Present a single choice for all instances matched by one application rule."""
    groups: dict[str, dict[str, Any]] = {}
    for name, pid in entries:
        key = name.casefold()
        if pid == os.getpid() or not key.endswith(".exe"):
            continue

        groups.setdefault(key, {"name": name, "pids": []})["pids"].append(pid)

    return [groups[key] for key in sorted(groups)]


def _policy(settings: dict[str, Any], clock: str, now: float, applications: set[str]) -> tuple[int, str]:
    """Use local wall time for schedules and epoch milliseconds for temporary overrides."""
    if settings.get("until", 0) > now:
        return settings["temporary"], "temporary"

    start_time = settings.get("start", "23:00")
    end_time = settings.get("end", "07:00")
    is_night = (
        start_time <= clock < end_time
        if start_time <= end_time
        else clock >= start_time or clock < end_time
    )
    candidates = {"manual": settings.get("limit", 100)}
    if settings.get("night") and is_night:
        candidates["night"] = settings["presets"][0]

    if any(name.casefold() in applications for name in settings.get("apps", [])):
        candidates["game"] = settings["presets"][1]

    reason = min(candidates, key=candidates.__getitem__)
    return candidates[reason], reason


def _snapshot(directory: Path) -> dict[str, Any]:
    """Ignore abandoned records after a forced stop, even if Windows reuses the PID."""
    try:
        settings = json.loads((directory / "settings.json").read_text(encoding="utf-8"))
    except FileNotFoundError:
        settings = {}

    now = time.time()
    applications = (_applications() if settings.get("apps") else set())
    limit, reason = _policy(settings, time.strftime("%H:%M"), now * 1000, applications)
    tasks = []
    for record in directory.glob("task-*.json"):
        try:
            if now - record.stat().st_mtime < 8:
                tasks.append(json.loads(record.read_text(encoding="utf-8")))
            elif now - record.stat().st_mtime > 86400:
                record.unlink(missing_ok=True)
        except (FileNotFoundError, PermissionError):
            continue

    return {"limit": limit, "reason": reason, "tasks": tasks, "settings": settings}


def _apply(job: ctypes.c_void_p, rate: int, is_low: bool, was_low: bool) -> None:
    """Set JobObjectCpuRateControlInformation and JobObjectBasicLimitInformation."""
    # ENABLE | HARD_CAP. Windows rejects disabling a never-enabled rate controller.
    control = (_NUMBER * 2)(5, rate)
    _check(_KERNEL.SetInformationJobObject(job, 15, ctypes.byref(control), ctypes.sizeof(control)))
    if is_low == was_low:
        return

    # Removing a ceiling alone leaves existing processes at Below Normal.
    limits = _Limits()
    limits.flags = 0x20
    limits.priority = (0x4000 if is_low else 0x20)
    _check(_KERNEL.SetInformationJobObject(job, 2, ctypes.byref(limits), ctypes.sizeof(limits)))
    if not is_low:
        limits.flags = 0
        _check(_KERNEL.SetInformationJobObject(job, 2, ctypes.byref(limits), ctypes.sizeof(limits)))


def _usage(job: ctypes.c_void_p) -> float:
    """Read cumulative user and kernel seconds, including completed children."""
    counters = (ctypes.c_int64 * 6)()
    _check(_KERNEL.QueryInformationJobObject(job, 1, ctypes.byref(counters), ctypes.sizeof(counters), None))
    return (counters[0] + counters[1]) / 10_000_000


def start(home: Path, task_name: str) -> None:
    """Join an anonymous job before the launcher runs the selected script."""
    directory = home / "state" / "resource-control"
    directory.mkdir(parents=True, exist_ok=True)
    identifier = uuid.uuid4().hex
    record = directory / f"task-{identifier}.json"
    temporary = record.with_suffix(".tmp")
    # Keep the original name for clients connected before a rolling update.
    task = {
        "id": identifier,
        "name": f"{Path.cwd().name} · {task_name} ({os.getpid()})",
        "project": Path.cwd().name,
        "kind": task_name,
        "pid": os.getpid(),
        "usage": 0,
        "error": "",
    }
    _KERNEL.CreateJobObjectW.restype = _HANDLE
    job = _HANDLE(_KERNEL.CreateJobObjectW(None, None))
    _check(job.value)
    _check(_KERNEL.AssignProcessToJobObject(job, _HANDLE(-1)))
    os.environ["ADF_CPU_JOB"] = identifier
    stopped = threading.Event()
    previous_time = time.monotonic()
    previous_usage = _usage(job)
    applied = (10000, False)

    def update() -> None:
        nonlocal previous_time, previous_usage, applied
        try:
            snapshot = _snapshot(directory)
            settings = snapshot["settings"]
            excluded = settings.get("excluded", [])
            members = {item["id"] for item in snapshot["tasks"]} | {identifier}
            count = max(1, len(members.difference(excluded)))
            is_managed = identifier not in excluded
            rate = (max(1, snapshot["limit"] * 100 // count) if is_managed and snapshot["limit"] < 100 else 10000)
            is_low = is_managed and settings.get("low", False)
            if applied != (rate, is_low):
                _apply(job, rate, is_low, applied[1])
                applied = (rate, is_low)

            current_usage = _usage(job)
            current_time = time.monotonic()
            elapsed = max(0.1, current_time - previous_time)
            task["usage"] = round(100 * (current_usage - previous_usage) / elapsed / (os.cpu_count() or 1), 1)
            previous_time, previous_usage = current_time, current_usage
            task["rate"] = rate / 100
            task["error"] = ""
        except (ValueError, KeyError, OSError, TypeError) as error:
            task["error"] = str(error)

        try:
            temporary.write_text(json.dumps(task), encoding="utf-8")
            temporary.replace(record)
        except OSError as error:
            _LOGGER.warning("Cannot publish CPU status: %s", error)

    def monitor() -> None:
        while not stopped.wait(1):
            update()

    def close() -> None:
        stopped.set()
        worker.join(timeout=2)
        if not worker.is_alive():
            record.unlink(missing_ok=True)
            temporary.unlink(missing_ok=True)
            _KERNEL.CloseHandle(job)

    update()
    worker = threading.Thread(target=monitor, daemon=True, name="Resource Control")
    worker.start()
    atexit.register(close)


if __name__ == "__main__":
    # The daemon requests one snapshot per line and closes stdin on idle.
    if sys.argv[1:] == ["--processes"]:
        print(json.dumps(_choices(_processes())))
    elif sys.argv[2:] == ["--serve"]:
        for _ in sys.stdin:
            print(json.dumps(_snapshot(Path(sys.argv[1]))), flush=True)
    else:
        print(json.dumps(_snapshot(Path(sys.argv[1]))))
