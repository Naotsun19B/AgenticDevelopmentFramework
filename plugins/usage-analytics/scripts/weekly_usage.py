"""Match local tokens to provider quota readings within each weekly reset window."""

import json
import os
import sqlite3
import sys
from bisect import bisect_right
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from time import time
from typing import Any, Final

from quota_weights import CLAUDE, RAW, Counters, amount, estimate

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


def _read_recorded(path: Path, should_set_aside: bool) -> Any | None:
    """Return a file this script recorded, or None when it is missing or damaged.

    Losing power can leave a file with its full length but no content. Failing on it would stop every
    later analysis, so a recording run keeps the damaged file under another name and starts over.
    """
    if not path.is_file():
        return None

    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except ValueError as error:
        print(f"weekly_usage: ignoring the damaged {path.name}: {error}", file=sys.stderr)

    if should_set_aside:
        path.replace(path.with_name(f"{path.stem}.damaged-{int(time() * 1000)}{path.suffix}"))
    return None


def _save(path: Path, value: Any) -> None:
    """Replace a file only after its new content is on the disk, so losing power keeps one of the two."""
    temporary = path.with_suffix(f".{os.getpid()}.tmp")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(value, stream)
        stream.flush()
        os.fsync(stream.fileno())
    temporary.replace(path)


def _history(root: Path, now: int, incoming: list[_Reading]) -> list[_Reading]:
    """Keep one reading per account and sample time, including compatible older observations."""
    path = root / "state/usage-analytics/quota-history.json"
    readings: list[_Reading] = _read_recorded(path, bool(incoming)) or []
    if not readings:
        for name in ("weekly-samples.json", "weekly.json"):
            for sample in _read(root / "usage-analytics" / name):
                if sample["source"] in ("claude", "codex"):
                    readings.append({key: sample[key] for key in ("id", "source", "at", "reset", "percent")})

    unique = {
        (sample["id"], sample["at"]): sample for sample in readings + incoming
        if now - 13 * _WEEK <= sample["at"] <= now and sample["at"] < sample["reset"]
    }
    ordered = sorted(unique.values(), key=lambda sample: sample["at"])
    if incoming and (ordered != readings or not path.exists()):
        path.parent.mkdir(parents=True, exist_ok=True)
        _save(path, ordered)
    return ordered


def _active_samples(samples: list[_Reading]) -> list[_Reading]:
    """Isolate the current plan and actual reset schedule, including midweek upgrades."""
    latest = samples[-1]
    plan = latest.get("plan")
    active: list[_Reading] = []
    for sample in reversed(samples):
        same_window = abs(sample["reset"] - latest["reset"]) <= 60_000
        distance = latest["reset"] - sample["reset"]
        prior_window = abs(distance - round(distance / _WEEK) * _WEEK) <= 60_000
        if not (same_window or prior_window):
            break

        # Legacy readings without a plan are safe only in the same reset window.
        if sample.get("plan") != plan and (sample.get("plan") or not same_window):
            break

        active.append(sample)

    active.reverse()
    if len(active) < len(samples):
        previous = samples[-len(active) - 1]
        if previous["at"] >= active[0]["reset"] - _WEEK:
            active[0] = {**active[0], "baseline": True}
    return active


def _intervals(samples: list[_Reading], times: list[str], totals: list[Counters], imported: int) -> list[Counters]:
    """Use measured endpoints only, never a synthetic zero or an interval across a reset."""
    rows: list[Counters] = []
    anchor = samples[0]
    previous = anchor
    for sample in samples[1:]:
        if sample["at"] > imported:
            break

        delta = sample["percent"] - anchor["percent"]
        has_dropped = sample["percent"] < previous["percent"]
        previous = sample
        if abs(sample["reset"] - anchor["reset"]) > 60_000 or has_dropped:
            anchor = sample
            continue

        if delta < 3:
            continue

        before = totals[bisect_right(times, _iso(anchor["at"]))]
        after = totals[bisect_right(times, _iso(sample["at"]))]
        fresh, cached, output = ((end - start) / delta for start, end in zip(before, after))
        if fresh + cached + output > 0:
            rows.append((fresh, cached, output))
        anchor = sample
    return rows


def _weights(directory: Path, latest: _Reading, intervals: list[Counters], should_record: bool) -> Counters:
    """Freeze the first validated fit for this account and plan across future weeks."""
    if latest["source"] == "claude":
        return CLAUDE

    identity = json.dumps([latest["source"], latest["id"], latest.get("plan")])
    path = directory / ("weights-" + sha256(identity.encode("utf-8")).hexdigest() + ".json")
    recorded = _read_recorded(path, should_record)
    if recorded is not None:
        fresh, cached, output = recorded
        return fresh, cached, output

    fitted = (estimate(intervals) if should_record else None)
    if fitted is None:
        return RAW

    _save(path, fitted)
    return fitted


def _series(
    samples: list[_Reading],
    times: list[str],
    totals: list[Counters],
    now: int,
    imported: int,
    directory: Path,
    should_record: bool,
) -> _Reading:
    """Keep each observed quota separate, including resets during a scheduled week."""
    latest = samples[-1]
    active = _active_samples(samples)
    intervals = _intervals(active, times, totals, imported)
    weights = _weights(directory, latest, intervals, should_record)
    reset = latest["reset"]
    while reset <= now:
        reset += _WEEK

    result: _Reading = {
        "plan": latest.get("plan"),
        "basis": ("claude" if latest["source"] == "claude" else ("raw" if weights == RAW else "fitted")),
        "weights": weights,
        "intervals": len(intervals),
        "id": latest["id"],
        "source": latest["source"],
        "at": latest["at"],
        "reset": reset,
        "points": [],
        "windows": [],
        "capacity": None,
        "current": None,
        "previous": None,
        "rate": None,
        "remaining": None,
        "eta": None,
    }

    def tokens_at(milliseconds: int, coefficients: Counters) -> float:
        return amount(totals[bisect_right(times, _iso(milliseconds))], coefficients)

    groups: list[list[_Reading]] = []
    for sample in samples:
        prior = (groups[-1][-1] if groups else None)
        if (
            not prior or
            abs(sample["reset"] - prior["reset"]) > 60_000 or
            sample["percent"] < prior["percent"] or
            (prior.get("plan") and sample.get("plan") and sample["plan"] != prior["plan"])
        ):
            groups.append([])
        groups[-1].append(sample)

    rate_start = reset - _WEEK
    for index, group in enumerate(groups):
        last = group[-1]
        end = last["reset"]
        if end <= reset - 12 * _WEEK:
            continue

        first = group[0]
        start = end - _WEEK
        boundary = None
        baseline = 0.0
        if index:
            prior = groups[index - 1][-1]
            if prior.get("plan") and last.get("plan") and prior["plan"] != last["plan"]:
                boundary = "plan"
            elif start < prior["reset"] - 60_000:
                boundary = "reset"

            if prior["at"] >= start:
                start = first["at"]
                baseline = first["percent"]

        is_current = index == len(groups) - 1 and end > now
        if is_current:
            rate_start = start

        # Never reuse coefficients from a different subscription.
        coefficients = (weights if last.get("plan") == latest.get("plan") else _weights(directory, last, [], False))
        anchor = start
        percent = baseline
        consumed = 0.0
        change = 0.0
        observed_at = start
        offset = round((reset - end) / _WEEK)
        is_aligned = abs(reset - end - offset * _WEEK) <= 60_000
        is_comparable = (
            is_aligned and
            last.get("plan") == latest.get("plan") and
            last["at"] >= active[0]["at"] and
            not (index + 1 < len(groups) and groups[index + 1][0]["at"] < end - 60_000)
        )
        for sample in group:
            at = sample["at"]
            delta = sample["percent"] - percent
            if not start <= at < end or at > imported or delta < 0.01:
                continue

            tokens = tokens_at(at, coefficients) - tokens_at(anchor, coefficients)
            if tokens > 0:
                consumed += tokens
                change += delta
                observed_at = at
                if is_current or (is_comparable and offset == 1):
                    result["points"].append({
                        "at": at,
                        "value": round(tokens / delta),
                        "percent": sample["percent"],
                        "capacity": round(100 * consumed / change),
                        "previous": not is_current,
                    })
            anchor, percent = at, sample["percent"]

        if not change:
            continue

        capacity = round(100 * consumed / change)
        result["windows"].append({
            "start": start,
            "at": observed_at,
            "reset": end,
            "plan": last.get("plan"),
            "boundary": boundary,
            "offset": (offset if is_comparable or is_current else None),
            "used": round(consumed),
            "percent": change,
            "capacity": capacity,
            "isCurrent": is_current,
            "isWeighted": coefficients != RAW,
        })
        if is_current:
            result["capacity"] = capacity
            result["current"] = round(consumed / change)
        elif is_comparable and offset == 1:
            result["previous"] = round(consumed / change)

    if not result["capacity"] or now - latest["at"] > _HOUR:
        return result

    stop = min(imported, latest["at"])
    start = max(stop - 3 * _HOUR, rate_start)
    if stop - start < 60_000 or now - stop > _HOUR:
        return result

    rate = (tokens_at(stop, weights) - tokens_at(start, weights)) * _HOUR / (stop - start)
    result["rate"] = round(rate)
    result["remaining"] = round((100 - latest["percent"]) * result["capacity"] / 100)
    if rate > 0:
        result["eta"] = latest["at"] + round(result["remaining"] / rate * _HOUR)
    return result


def _include_archive(result: _Reading, archive: list[_Reading]) -> None:
    """Fill missing weeks from verified 100% observations, without training on historical summaries."""
    windows = result["windows"]
    for item in sorted(archive, key=lambda entry: entry["at"], reverse=True):
        if item["id"] != result["id"] or item["source"] != result["source"]:
            continue

        distance = result["reset"] - item["reset"]
        if not 0 < distance < 12 * _WEEK or any(abs(row["start"] - item["start"]) < 60_000 for row in windows):
            continue

        offset = round(distance / _WEEK)
        # Only the last independent quota in a reset week is the comparison baseline.
        comparable = (
            1 <= offset < 12 and
            abs(distance - offset * _WEEK) <= 60_000 and
            item.get("plan") == result["plan"] and
            not any(row["offset"] == offset for row in windows)
        )
        windows.append({
            "start": item["start"],
            "at": item["at"],
            "reset": item["reset"],
            "plan": item.get("plan"),
            "boundary": item.get("boundary"),
            "offset": (offset if comparable else None),
            "used": item["used"],
            "percent": 100,
            "capacity": item["used"],
            "isCurrent": False,
            "isWeighted": True,
            "isArchived": True,
        })
        if comparable and offset == 1:
            result["previous"] = round(item["used"] / 100)
    windows.sort(key=lambda row: row["start"])


def analyze(root: Path, now: int, incoming: list[_Reading]) -> list[_Reading]:
    """Read the indexed event range once for all providers without changing the usage database."""
    groups: dict[str, list[_Reading]] = defaultdict(list)
    for sample in _history(root, now, incoming):
        groups[sample["id"]].append(sample)
    path = root / "state/usage-analytics/usage.sqlite3"
    if not groups or not path.is_file():
        return []

    times: dict[str, list[str]] = defaultdict(list)
    totals: dict[str, list[Counters]] = defaultdict(lambda: [(0, 0, 0)])
    earliest = min(group[0]["reset"] - _WEEK for group in groups.values())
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
            "SELECT timestamp, adapter, total, model, input, cache_read, cache_write, output, source_counters "
            "FROM events WHERE timestamp >= ? AND total > 0 ORDER BY timestamp",
            (_iso(earliest),),
        )
        for timestamp, adapter, tokens, model, normal, cached, writes, output, counters in rows:
            source = _SOURCES.get(adapter)
            if not source or (source == "antigravity" and "gemini" not in (model or "").lower()):
                continue
            if source == "claude":
                hour = json.loads(counters).get("ephemeral_1h_input_tokens") or 0
                fresh = (normal or 0) + 1.25 * ((writes or 0) - hour) + 2 * hour
            else:
                # Reasoning is already included in output. Writes count as fresh input.
                fresh = max(0, tokens - (cached or 0) - (output or 0))
            times[source].append(timestamp)
            prior_fresh, prior_cached, prior_output = totals[source][-1]
            totals[source].append((prior_fresh + fresh, prior_cached + (cached or 0), prior_output + (output or 0)))

    results: list[_Reading] = []
    archive = _read(path.parent / "quota-archive.json")
    for group in groups.values():
        source = group[-1]["source"]
        if group[-1]["reset"] > now - 12 * _WEEK:
            result = _series(group, times[source], totals[source], now, imported, path.parent, bool(incoming))
            _include_archive(result, archive)
            results.append(result)
    return results


if __name__ == "__main__":
    observations = (json.load(sys.stdin) if "--record" in sys.argv else [])
    home = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf")
    print(json.dumps(analyze(home, int(time() * 1000), observations)))
