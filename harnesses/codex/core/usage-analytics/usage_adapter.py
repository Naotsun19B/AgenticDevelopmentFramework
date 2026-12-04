"""Normalize Codex rollout usage without summing cumulative snapshots."""

from __future__ import annotations

import os
from pathlib import Path
from typing import Any, Final

from usage_events import UsageEvent, counter, object_value, string_value, timestamp_of

ADAPTER_ID: Final = "codex"
ADAPTER_VERSION: Final = 2
_COUNTER_NAMES: Final = (
    "input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens",
    "reasoning_output_tokens", "total_tokens",
)


def default_roots() -> tuple[Path, ...]:
    """Locate current and archived rollouts without using a live session."""
    root = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    return root / "sessions", root / "archived_sessions"


def is_candidate(line: bytes) -> bool:
    """Only decode rows that may affect the persisted metadata or usage counters."""
    return any(marker in line for marker in (b'"session_meta"', b'"turn_context"', b'"token_count"', b"\\u"))


def read_event(record: dict[str, Any], state: dict[str, Any]) -> tuple[UsageEvent | None, bool]:
    """Use source metadata and one increment per advancing cumulative snapshot."""
    payload = object_value(record.get("payload"))
    if record.get("type") == "session_meta":
        state["session"] = string_value(payload.get("id"))
        state["directory"] = string_value(payload.get("cwd"))
        state["provider"] = string_value(payload.get("model_provider"))
        state["parent"] = string_value(payload.get("parent_thread_id"))
        state["is_subagent"] = bool(state["parent"]) or "subagent" in object_value(payload.get("source"))
        return None, False

    if record.get("type") == "turn_context":
        state["model"] = string_value(payload.get("model"))
        state["directory"] = string_value(payload.get("cwd")) or state.get("directory")
        return None, False

    if record.get("type") != "event_msg" or payload.get("type") != "token_count":
        return None, False

    info = object_value(payload.get("info"))
    if not info:
        return None, False

    cumulative = object_value(info.get("total_token_usage"))
    current = counter(cumulative.get("total_tokens"))
    previous = counter(state.get("total"))
    if current is None:
        return None, True

    state["total"] = current
    if current == previous or current == 0:
        return None, False

    timestamp = timestamp_of(record.get("timestamp"))
    session = string_value(state.get("session"))
    if timestamp is None or session is None or (previous is not None and current < previous):
        return None, True

    last = object_value(info.get("last_token_usage"))
    counters = {name: counter(last.get(name)) for name in _COUNTER_NAMES}
    durations = object_value(last.get("cache_write_tokens_details"))
    counters.update({
        name: counter(durations.get(name))
        for name in ("ttl_30m_tokens", "ttl_12h_tokens")
        if name in durations
    })
    observed = counters["total_tokens"]
    if observed is None or observed == 0:
        return None, True

    # A larger delta indicates missing events, so only the observed increment is assigned to this timestamp.
    is_gap = (current - (previous or 0) != observed)
    input_tokens = counters["input_tokens"]
    cache_read = counters["cached_input_tokens"]
    cache_write = counters["cache_write_input_tokens"]
    normal_input = (
        counter(input_tokens - cache_read - cache_write)
        if input_tokens is not None and cache_read is not None and cache_write is not None
        else None
    )
    tokens = {
        "input": normal_input, "output": counters["output_tokens"], "cache_read": cache_read,
        "cache_write": counters["cache_write_input_tokens"], "reasoning": counters["reasoning_output_tokens"],
        "total": observed,
    }
    return UsageEvent(
        identity=f"{session}:{timestamp}:{current}",
        timestamp=timestamp,
        session=session,
        provider=string_value(state.get("provider")),
        model=string_value(state.get("model")),
        directory=string_value(state.get("directory")),
        parent=string_value(state.get("parent")),
        is_subagent=state.get("is_subagent"),
        tokens=tokens,
        source_counters=counters,
        granularity="usage_event",
        measurement="measured",
    ), is_gap
