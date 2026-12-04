"""Collect opt-in local Git activity alongside the usage timeline."""

from __future__ import annotations

import subprocess
from collections import Counter
from datetime import date, datetime, time, timezone, tzinfo
from pathlib import Path
from typing import Any

from usage_store import ProjectResolver


def git_activity(
    repositories: dict[str, Any],
    date_bounds: tuple[date | None, date | None],
    zone: tzinfo,
    resolver: ProjectResolver,
) -> dict[str, Any]:
    """Count unique local commits per project and month without reading commit contents."""
    start, end = date_bounds
    lower = datetime.combine(start, time.min, zone).astimezone(timezone.utc) if start is not None else None
    upper = datetime.combine(end, time.min, zone).astimezone(timezone.utc) if end is not None else None
    limits = []
    if lower is not None:
        limits.append(f"--since-as-filter={lower.isoformat()}")
    if upper is not None:
        limits.append(f"--until={upper.isoformat()}")

    projects = []
    unavailable = 0
    for identifier, directories in sorted(repositories.items()):
        if not isinstance(directories, list) or any(not isinstance(path, str) for path in directories):
            raise ValueError("git_repositories values must be arrays of paths")
        if identifier in resolver.excluded_projects:
            continue

        counts: Counter[str] = Counter()
        hashes: set[str] = set()
        for directory in directories:
            path = Path(directory).expanduser()
            if not path.is_absolute():
                raise ValueError("Git repository paths must be absolute")
            _, is_excluded = resolver.resolve(str(path))
            if is_excluded:
                continue

            try:
                completed = subprocess.run(
                    ["git", "-C", str(path), "log", "--all", "--format=%H%x09%cI", *limits, "--"],
                    capture_output=True, encoding="utf-8", errors="replace", timeout=30, check=False,
                )
            except (OSError, subprocess.TimeoutExpired):
                unavailable += 1
                continue

            if completed.returncode != 0:
                unavailable += 1
                continue

            for line in completed.stdout.splitlines():
                commit, separator, timestamp = line.partition("\t")
                if not separator or commit in hashes:
                    continue
                committed = datetime.fromisoformat(timestamp).astimezone(zone)
                if (start is None or start <= committed.date()) and (end is None or committed.date() < end):
                    counts[f"{committed:%Y-%m}"] += 1
                    hashes.add(commit)

        if counts:
            projects.append({
                "project": identifier, "commits": len(hashes),
                "months": [{"month": month, "commits": count} for month, count in sorted(counts.items())],
            })

    return {"projects": projects, "unavailable_repositories": unavailable}
