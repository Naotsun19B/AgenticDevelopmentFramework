"""Match local tokens to provider quota readings within each weekly reset window."""

import json
import os
import sqlite3
import sys
from bisect import bisect_right
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from time import time
from typing import Any, Final

_HOUR: Final = 3_600_000
_WEEK: Final = 168 * _HOUR
_SOURCES: Final = {"claude-code": "claude", "codex": "codex", "antigravity": "antigravity"}
_Reading = dict[str, Any]


def _iso(milliseconds: int) -> str:
    return datetime.fromtimestamp(milliseconds / 1000, timezone.utc).isoformat(timespec="microseconds")


def _read(path: Path) -> list[_Reading]:
    if not path.is_file():
        return []
    return json.loads(path.read_text(encoding="utf-8"))


def _history(root: Path, now: int, incoming: list[_Reading]) -> list[_Reading]:
    """Keep one reading per account and sample time, including compatible older observations."""
    path = root / "state/usage-analytics/quota-history.json"
    readings = _read(path)
    if not readings:
        for name in ("weekly-samples.json", "weekly.json"):
            for sample in _read(root / "usage-analytics" / name):
                if sample["source"] in ("claude", "codex"):
                    readings.append({key: sample[key] for key in ("id", "source", "at", "reset", "percent")})

    unique = {
        (sample["id"], sample["at"]): sample for sample in readings + incoming
        if now - 2 * _WEEK <= sample["at"] <= now and sample["at"] < sample["reset"]
    }
    ordered = sorted(unique.values(), key=lambda sample: sample["at"])
    if incoming and (ordered != readings or not path.exists()):
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(f".{os.getpid()}.tmp")
        temporary.write_text(json.dumps(ordered), encoding="utf-8")
        temporary.replace(path)
    return ordered


def _series(samples: list[_Reading], times: list[str], totals: list[int], now: int, imported: int) -> _Reading:
    """Count unchanged readings toward the next increase and weight the mean by percentage points."""
    latest = samples[-1]
    reset = latest["reset"] + (_WEEK if latest["reset"] <= now else 0)
    result: _Reading = {
        "id": latest["id"], "source": latest["source"], "at": latest["at"], "reset": reset,
        "points": [], "current": None, "previous": None, "rate": None, "remaining": None, "eta": None,
    }

    def tokens_at(milliseconds: int) -> int:
        return totals[bisect_right(times, _iso(milliseconds))]

    for offset, key in ((1, "previous"), (0, "current")):
        end = reset - offset * _WEEK
        start = end - _WEEK
        anchor = start
        percent = 0.0
        consumed = 0
        change = 0.0
        for sample in samples:
            at = sample["at"]
            # Some services round the reset timestamp differently on each poll.
            if abs(sample["reset"] - end) > 60_000 or not start <= at < end or at > imported:
                continue

            if sample["percent"] < percent:
                anchor, percent = at, sample["percent"]
                consumed, change = 0, 0.0
                continue

            delta = sample["percent"] - percent
            if delta < 0.01:
                continue

            tokens = tokens_at(at) - tokens_at(anchor)
            if tokens > 0:
                consumed += tokens
                change += delta
                result["points"].append({"at": at, "value": round(tokens / delta), "previous": bool(offset)})
            anchor, percent = at, sample["percent"]

        if change > 0:
            result[key] = round(consumed / change)

    if not result["current"] or now >= reset or now - latest["at"] > _HOUR:
        return result

    # Use the last three wall-clock hours, including idle time, clipped at the reset.
    stop = min(imported, latest["at"])
    start = max(stop - 3 * _HOUR, reset - _WEEK)
    if stop - start < 60_000 or now - stop > _HOUR:
        return result

    rate = (tokens_at(stop) - tokens_at(start)) * _HOUR / (stop - start)
    result["rate"] = round(rate)
    result["remaining"] = round((100 - latest["percent"]) * result["current"])
    if rate > 0:
        result["eta"] = latest["at"] + round(result["remaining"] / rate * _HOUR)
    return result


def analyze(root: Path, now: int, incoming: list[_Reading]) -> list[_Reading]:
    """Read the indexed event range once for all providers without changing the usage database."""
    groups: dict[str, list[_Reading]] = defaultdict(list)
    for sample in _history(root, now, incoming):
        groups[sample["id"]].append(sample)
    path = root / "state/usage-analytics/usage.sqlite3"
    if not groups or not path.is_file():
        return []

    times: dict[str, list[str]] = defaultdict(list)
    totals: dict[str, list[int]] = defaultdict(lambda: [0])
    earliest = min(group[-1]["reset"] - 2 * _WEEK for group in groups.values())
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as database:
        database.execute("BEGIN")
        has_marker = database.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='last_import'").fetchone()
        # Older stores have no marker. Ignore WAL timestamps, since opening the store can create an empty WAL.
        imported = (
            database.execute("SELECT completed_ms FROM last_import").fetchone()[0]
            if has_marker
            else int(path.stat().st_mtime * 1000)
        )
        rows = database.execute(
            "SELECT timestamp, adapter, total, model FROM events WHERE timestamp >= ? AND total > 0 ORDER BY timestamp",
            (_iso(earliest),),
        )
        for timestamp, adapter, tokens, model in rows:
            source = _SOURCES.get(adapter)
            if not source or (source == "antigravity" and "gemini" not in (model or "").lower()):
                continue
            times[source].append(timestamp)
            totals[source].append(totals[source][-1] + tokens)

    return [
        _series(group, times[group[-1]["source"]], totals[group[-1]["source"]], now, imported)
        for group in groups.values() if group[-1]["reset"] > now - _WEEK
    ]


if __name__ == "__main__":
    observations = (json.load(sys.stdin) if "--record" in sys.argv else [])
    home = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf")
    print(json.dumps(analyze(home, int(time() * 1000), observations)))
