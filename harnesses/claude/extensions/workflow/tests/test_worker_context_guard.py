"""The context guard speaks once per limit, only to workers, and never gets in the way.

These tests run the hook as Claude Code does: a subprocess that receives the hook
input on stdin and answers on stdout. Transcripts are written the way the harness
writes them, with one model response possibly spanning several lines.

Run from the repository root:

    python -m unittest discover -s harnesses/claude/extensions/workflow/tests
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Final

# The hook under test, in the extension's hooks directory beside this tests directory.
SCRIPT_PATH: Final = Path(__file__).resolve().parent.parent / "hooks" / "worker_context_guard.py"

# Agent type of the workers the hook guards.
WORKER_AGENT_TYPE: Final = "workflow:impl-worker"

# Agent ID the hook input and the subagent transcript file name share.
AGENT_ID: Final = "abc123"


def assistant_line(message_id: str, context_size: int) -> str:
    """Return a transcript line for a model response of the given context size."""
    usage = {"input_tokens": 10, "cache_read_input_tokens": context_size - 110, "cache_creation_input_tokens": 100}
    return json.dumps({"type": "assistant", "message": {"id": message_id, "usage": usage}})


def write_transcript(session_path: Path, lines: list[str]) -> Path:
    """Write a subagent transcript beside the session transcript and return its path."""
    agent_path = session_path.with_suffix("") / "subagents" / f"agent-{AGENT_ID}.jsonl"
    agent_path.parent.mkdir(parents=True)
    agent_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return agent_path


def run_hook(hook_input: dict[str, object]) -> str:
    """Run the hook and return what it printed."""
    completed_process = subprocess.run(
        [sys.executable, str(SCRIPT_PATH)],
        input=json.dumps(hook_input).encode("utf-8"),
        capture_output=True,
        check=True,
    )
    return completed_process.stdout.decode("utf-8")


def worker_input(transcript_path: Path, agent_type: str = WORKER_AGENT_TYPE) -> dict[str, object]:
    """Return the hook input of a tool call inside a subagent."""
    return {"agent_id": AGENT_ID, "agent_type": agent_type, "transcript_path": str(transcript_path)}


class WorkerContextGuardTests(unittest.TestCase):
    """What the hook prints for a tool call, given the transcript behind it."""

    def setUp(self) -> None:
        """Create an empty directory for the transcripts of one test."""
        temporary_directory = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temporary_directory.cleanup)

        # Temporary directory that holds the session transcript and its subagent transcripts.
        self.transcript_directory = Path(temporary_directory.name).resolve()

    def test_notifies_when_the_limit_is_crossed(self) -> None:
        """A response that crosses the limit produces a notice naming the context size."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 240_000), assistant_line("second", 255_000)])

        output = json.loads(run_hook(worker_input(session_path)))

        self.assertEqual(output["hookSpecificOutput"]["hookEventName"], "PostToolUse")
        self.assertIn("255,000", output["hookSpecificOutput"]["additionalContext"])

    def test_accepts_the_subagent_transcript_path_directly(self) -> None:
        """The hook input may already name the subagent's own transcript."""
        agent_path = write_transcript(
            self.transcript_directory / "session.jsonl",
            [assistant_line("first", 240_000), assistant_line("second", 255_000)],
        )

        self.assertNotEqual(run_hook(worker_input(agent_path)), "")

    def test_stays_silent_below_the_limit(self) -> None:
        """A worker below the limit hears nothing."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 100_000), assistant_line("second", 120_000)])

        self.assertEqual(run_hook(worker_input(session_path)), "")

    def test_does_not_repeat_within_one_band(self) -> None:
        """A worker that was already told is not told again until the next limit."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 255_000), assistant_line("second", 260_000)])

        self.assertEqual(run_hook(worker_input(session_path)), "")

    def test_repeats_at_the_next_band(self) -> None:
        """A worker that keeps going is reminded at the next limit."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 275_000), assistant_line("second", 285_000)])

        self.assertNotEqual(run_hook(worker_input(session_path)), "")

    def test_one_response_spanning_lines_counts_once(self) -> None:
        """Lines of one response do not count as two responses."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(
            session_path,
            [
                assistant_line("first", 240_000),
                assistant_line("second", 255_000),
                assistant_line("second", 255_000),
            ],
        )

        self.assertNotEqual(run_hook(worker_input(session_path)), "")

    def test_stays_silent_after_compaction_lowers_the_context(self) -> None:
        """A falling context size is not a crossing."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 367_000), assistant_line("second", 88_000)])

        self.assertEqual(run_hook(worker_input(session_path)), "")

    def test_ignores_other_agents(self) -> None:
        """Only impl-workers are guarded."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(session_path, [assistant_line("first", 240_000), assistant_line("second", 255_000)])

        self.assertEqual(run_hook(worker_input(session_path, agent_type="Explore")), "")

    def test_ignores_the_main_session(self) -> None:
        """A tool call outside any subagent carries no agent ID and is ignored."""
        self.assertEqual(run_hook({"transcript_path": str(self.transcript_directory / "session.jsonl")}), "")

    def test_survives_a_missing_transcript(self) -> None:
        """A transcript that cannot be read leaves the worker undisturbed."""
        self.assertEqual(run_hook(worker_input(self.transcript_directory / "missing.jsonl")), "")

    def test_survives_broken_lines(self) -> None:
        """Unparsable lines and non-object JSON are skipped without failing."""
        session_path = self.transcript_directory / "session.jsonl"
        write_transcript(
            session_path,
            ['{"type": "assistant", broken', "[\"assistant\"]", assistant_line("only", 255_000)],
        )

        self.assertEqual(run_hook(worker_input(session_path)), "")


if __name__ == "__main__":
    unittest.main()
