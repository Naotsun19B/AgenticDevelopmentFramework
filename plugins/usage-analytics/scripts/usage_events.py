"""The allowlisted fields exchanged by usage adapters and the importer."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256
from typing import Any, Final

TOKEN_FIELDS: Final = ("input", "output", "cache_read", "cache_write", "reasoning", "total")


@dataclass(frozen=True)
class UsageEvent:
    """An observed usage event carrying only fields used for statistics."""

    # Stable source identity, independent of the filename.
    identity: str

    # UTC timestamp in ISO 8601 format with fixed precision.
    timestamp: str

    # Session identity within the adapter.
    session: str | None

    # Provider and model reported by the source.
    provider: str | None
    model: str | None

    # Paths are used transiently for project resolution.
    directory: str | None

    # Optional source-provided parent session and subagent status.
    parent: str | None
    is_subagent: bool | None

    # Canonical token values and allowlisted source counter values.
    tokens: dict[str, int | None]
    source_counters: dict[str, int | None]

    # The event granularity and how the counters were obtained.
    granularity: str
    measurement: str


def object_value(value: object) -> dict[str, Any]:
    """Return a JSON object or an empty object if the input has another shape."""
    return value if isinstance(value, dict) else {}


def string_value(value: object) -> str | None:
    """Return a nonempty metadata string."""
    return value if isinstance(value, str) and value else None


def counter(value: object) -> int | None:
    """Keep unknown, invalid and explicit zero counters distinguishable."""
    return value if type(value) is int and 0 <= value <= 2**63 - 1 else None


def timestamp_of(value: object) -> str | None:
    """Normalize a timezone-aware timestamp for ordered SQLite queries."""
    if not isinstance(value, str):
        return None

    try:
        timestamp = datetime.fromisoformat(value.removesuffix("Z") + ("+00:00" if value.endswith("Z") else ""))
        if timestamp.tzinfo is not None:
            return timestamp.astimezone(timezone.utc).isoformat(timespec="microseconds")
    except (ValueError, OverflowError):
        return None

    return None


def digest(value: str) -> str:
    """Derive a stable opaque identifier without storing the original value."""
    return sha256(value.encode("utf-8")).hexdigest()


def total_of(*values: int | None) -> int | None:
    """Sum known components when every required component is available."""
    if any(value is None for value in values):
        return None

    return counter(sum(value for value in values if value is not None))
