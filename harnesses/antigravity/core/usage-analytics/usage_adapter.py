"""Import token counters from completed Antigravity CLI model invocations."""

from __future__ import annotations

from pathlib import Path
from typing import Any, Final

from usage_events import UsageEvent, counter, digest, string_value, timestamp_of, total_of

ADAPTER_ID: Final = "antigravity"
ADAPTER_VERSION: Final = 1


def default_roots() -> tuple[Path, ...]:
    """Discover CLI transcripts without scanning unrelated files in the configuration directory."""
    brain = Path.home() / ".gemini" / "antigravity-cli" / "brain"
    return tuple(brain.glob("*/.system_generated/logs/transcript.jsonl"))


def initial_state(path: Path) -> dict[str, Any]:
    """Derive the conversation identity from the directory, since the rows omit it."""
    if path.name == "transcript.jsonl" and path.parent.name == "logs" and path.parent.parent.name == ".system_generated":
        return {"session": path.parents[2].name}

    return {"session": digest(path.as_posix())}


def is_candidate(line: bytes) -> bool:
    """Skip the user, tool and other rows that have no invocation counters."""
    return b'"PLANNER_RESPONSE"' in line


def read_event(record: dict[str, Any], state: dict[str, Any]) -> tuple[UsageEvent | None, bool]:
    """Collect one row per recorded model invocation with known usage."""
    if record.get("source") != "MODEL" or record.get("type") != "PLANNER_RESPONSE" or record.get("status") != "DONE":
        return None, False

    input_tokens = counter(record.get("input_tokens"))
    cache_read = counter(record.get("cache_read_tokens"))
    output_tokens = counter(record.get("output_tokens"))
    if input_tokens is None and cache_read is None and output_tokens is None:
        return None, False

    timestamp = timestamp_of(record.get("created_at"))
    step_index = counter(record.get("step_index"))
    session = string_value(state.get("session"))
    if timestamp is None or step_index is None or session is None:
        return None, True

    return UsageEvent(
        identity=f"{session}:{step_index}:{timestamp}",
        timestamp=timestamp,
        session=session,
        provider="antigravity",
        model=string_value(record.get("model")),
        directory=None,
        parent=None,
        is_subagent=None,
        tokens={
            "input": input_tokens,
            "cache_read": cache_read,
            "output": output_tokens,
            "total": total_of(input_tokens, cache_read, output_tokens),
        },
        source_counters={"input_tokens": input_tokens, "cache_read_tokens": cache_read, "output_tokens": output_tokens},
        granularity="usage_event",
        measurement="measured",
    ), False
