"""Tell an impl-worker to hand off before its context grows out of proportion.

A worker cannot see how large its own context is, and the cost of every further
tool call grows with that size. Past-run measurements showed a small share of
workers spending almost half of all worker tokens, some of them running into
compaction, which also drops the path-scoped code style rules from their context.

A hard turn limit is no answer because it stops a worker without a journal. This
PostToolUse hook reads the real context size from the worker's own transcript
instead, and adds a notice once when the size crosses a limit. The worker then
finishes the edit in hand and returns, and the lead continues with a fresh worker.

The hook is stateless: it compares the two latest model responses, so each limit
is announced only on the call that crosses it. Any problem reading the transcript
leaves the worker undisturbed, because this is a cost guard and not a safety gate.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Final

WORKER_AGENT_SUFFIX: Final = "impl-worker"

# First context size, in tokens, at which the worker is asked to hand off. Replaying
# recorded workers put the net saving near its peak here, while interrupting about
# half as many workers as a limit of 200k would.
CONTEXT_LIMIT_TOKENS: Final = 250_000

# Distance between repeated notices for a worker that keeps going after the first.
CONTEXT_LIMIT_STEP_TOKENS: Final = 30_000

# Amount read from the end of the transcript; enough to hold two model responses
# even when large tool results sit between them.
TRANSCRIPT_TAIL_BYTES: Final = 2 * 1024 * 1024

NOTICE_TEMPLATE: Final = (
    "[workflow] この worker の文脈が約 {tokens:,} トークンに達した。"
    "いま進めている編集をファイルが壊れていない状態まで完了させ、"
    "新しい作業には着手せず、impl-worker の「文脈上限による引き継ぎ」に従って Journal を書いて返すこと。"
)


def resolve_transcript_path(transcript_path: Path, agent_id: str) -> Path:
    """Return the transcript of the subagent, given the path the hook received.

    The hook input may name either the subagent's own transcript or the transcript
    of the main session, which keeps its subagents in a sibling directory.
    """
    file_name = f"agent-{agent_id}.jsonl"
    if transcript_path.name == file_name:
        return transcript_path

    return transcript_path.with_suffix("") / "subagents" / file_name


def read_tail_lines(transcript_path: Path) -> list[bytes]:
    """Return the complete lines at the end of the transcript."""
    with transcript_path.open("rb") as transcript_file:
        file_size = transcript_file.seek(0, 2)
        start_offset = max(file_size - TRANSCRIPT_TAIL_BYTES, 0)
        transcript_file.seek(start_offset)
        tail = transcript_file.read()

    lines = tail.split(b"\n")
    return (lines[1:] if start_offset > 0 else lines)


def read_latest_context_sizes(transcript_path: Path) -> tuple[int, int] | None:
    """Return the context sizes of the two latest model responses, oldest first.

    One response can span several transcript lines, so sizes are keyed by message
    ID. Returns None when fewer than two responses are visible.
    """
    context_sizes: dict[str, int] = {}
    for line in read_tail_lines(transcript_path):
        if b'"assistant"' not in line:
            continue

        try:
            entry = json.loads(line)
        except ValueError:
            continue

        if not isinstance(entry, dict) or entry.get("type") != "assistant":
            continue

        message = entry.get("message")
        if not isinstance(message, dict):
            continue

        usage = message.get("usage") or {}
        context_size = (
            usage.get("input_tokens", 0) +
            usage.get("cache_read_input_tokens", 0) +
            usage.get("cache_creation_input_tokens", 0)
        )
        if context_size > 0:
            context_sizes[str(message.get("id"))] = context_size

    if len(context_sizes) < 2:
        return None

    previous_size, current_size = list(context_sizes.values())[-2:]
    return previous_size, current_size


def limit_band(context_size: int) -> int:
    """Return how many limits the context size has reached."""
    if context_size < CONTEXT_LIMIT_TOKENS:
        return 0

    return 1 + (context_size - CONTEXT_LIMIT_TOKENS) // CONTEXT_LIMIT_STEP_TOKENS


def build_notice(hook_input: dict[str, object]) -> str | None:
    """Return the notice for this tool call, or None when there is nothing to say."""
    agent_type = hook_input.get("agent_type")
    agent_id = hook_input.get("agent_id")
    transcript_path = hook_input.get("transcript_path")
    if (
        not isinstance(agent_type, str) or
        not agent_type.endswith(WORKER_AGENT_SUFFIX) or
        not isinstance(agent_id, str) or
        not isinstance(transcript_path, str)
    ):
        return None

    try:
        context_sizes = read_latest_context_sizes(resolve_transcript_path(Path(transcript_path), agent_id))
    except OSError:
        return None

    if context_sizes is None:
        return None

    previous_size, current_size = context_sizes
    if limit_band(current_size) <= limit_band(previous_size):
        return None

    return NOTICE_TEMPLATE.format(tokens=current_size)


def main() -> int:
    """Read the hook input and print the notice as additional context."""
    try:
        hook_input = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return 0

    notice = (build_notice(hook_input) if isinstance(hook_input, dict) else None)
    if notice is not None:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PostToolUse", "additionalContext": notice}}))

    return 0


if __name__ == "__main__":
    sys.exit(main())
