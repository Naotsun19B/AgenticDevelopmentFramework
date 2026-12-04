"""Normalize usage-bearing Claude Code assistant records."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Final

from usage_events import UsageEvent, counter, object_value, string_value, timestamp_of, total_of

ADAPTER_ID: Final = "claude-code"
ADAPTER_VERSION: Final = 1
_COUNTER_NAMES: Final = (
    "input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens",
)


def default_roots() -> tuple[Path, ...]:
    """Locate the project's transcripts, including nested subagent logs."""
    return (Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude") / "projects",)


def is_candidate(line: bytes) -> bool:
    """Skip lines that cannot contain a provider-generated usage object."""
    return b'"assistant"' in line and b'"usage"' in line or b"\\u" in line


def read_event(record: dict[str, Any], state: dict[str, Any]) -> tuple[UsageEvent | None, bool]:
    """Return an observed response and flag a usage record that lacks a trustworthy identity or timestamp."""
    del state
    if record.get("type") != "assistant":
        return None, False

    message = object_value(record.get("message"))
    usage = object_value(message.get("usage"))
    if not usage:
        return None, False

    identity = string_value(message.get("id")) or string_value(record.get("requestId"))
    timestamp = timestamp_of(record.get("timestamp"))
    if identity is None or timestamp is None:
        return None, True

    model = string_value(message.get("model"))
    if model == "<synthetic>":
        return None, False

    counters = {name: counter(usage.get(name)) for name in _COUNTER_NAMES}
    cache_creation = object_value(usage.get("cache_creation"))
    counters.update({
        name: counter(cache_creation.get(name))
        for name in ("ephemeral_5m_input_tokens", "ephemeral_1h_input_tokens")
        if name in cache_creation
    })
    normal_input, output, cache_read, cache_write = (counters[name] for name in _COUNTER_NAMES)
    tokens = {
        "input": normal_input, "output": output, "cache_read": cache_read, "cache_write": cache_write,
        "reasoning": None, "total": total_of(normal_input, output, cache_read, cache_write),
    }
    sidechain = record.get("isSidechain")
    is_subagent = True if string_value(record.get("agentId")) else (sidechain if isinstance(sidechain, bool) else None)
    return UsageEvent(
        identity=identity,
        timestamp=timestamp,
        session=string_value(record.get("sessionId")),
        provider="anthropic",
        model=model,
        directory=string_value(record.get("cwd")),
        parent=string_value(record.get("parentSessionId")),
        is_subagent=is_subagent,
        tokens=tokens,
        source_counters=counters,
        granularity="response",
        measurement="measured",
    ), False
