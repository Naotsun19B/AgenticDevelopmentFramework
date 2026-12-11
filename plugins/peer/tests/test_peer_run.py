"""Tests of starting a peer, waiting for it, stopping it, and keeping its records.

The peers are fake Python scripts. Run from the repository root:

    python -m unittest discover -s plugins/peer/tests
"""

from __future__ import annotations

import json
import sys
import time
import unittest
from datetime import datetime, timezone
from pathlib import Path
from typing import Final
from unittest import mock

from peer_fixtures import IsolatedTestCase

import peer_run  # noqa: E402
import peer_settings  # noqa: E402


class RunAndWaitTests(IsolatedTestCase):
    """Running one fake peer to its end."""

    def _run(
        self,
        behaviour: str,
        idle_timeout_seconds: float = 30.0,
        watches_last_message: bool = False,
        extra_arguments: tuple[str, ...] = (),
        on_tick: peer_run.TickCallback | None = None,
    ) -> tuple[peer_run.RunOutcome, Path, float]:
        """Run the fake peer with a prompt; return how it ended, its run folder, and the seconds it took."""
        run_folder = peer_run.create_run_folder(self.runs_directory, "opinion", "fake")
        (run_folder / peer_run.PROMPT_FILE_NAME).write_bytes("日本語の問い\n".encode("utf-8"))
        project_root = self.temporary_root / "project"
        project_root.mkdir(exist_ok=True)
        stored_peer = self.fake_peer(behaviour, extra_arguments=extra_arguments)
        arguments = peer_settings.expand_arguments(
            tuple(stored_peer["readArguments"]),
            project_root,
            run_folder / peer_run.LAST_MESSAGE_FILE_NAME,
            run_folder / peer_run.PROMPT_FILE_NAME,
        )
        started_time = time.monotonic()
        run_outcome = peer_run.run_and_wait(
            [sys.executable, str(self.fake_peer_path), *arguments],
            project_root,
            run_folder,
            idle_timeout_seconds,
            watches_last_message,
            on_tick,
        )
        return (run_outcome, run_folder, time.monotonic() - started_time)

    def _report(self, run_folder: Path) -> dict[str, object]:
        """Return what the fake peer reported on its first line of output."""
        first_line = (run_folder / peer_run.OUTPUT_FILE_NAME).read_text(encoding="utf-8").splitlines()[0]
        return json.loads(first_line)

    def test_peer_gets_the_prompt_in_the_project_root(self) -> None:
        """The prompt arrives whole on standard input, and the peer runs in the project root."""
        run_outcome, run_folder, _seconds = self._run("stdout", extra_arguments=("--exit-code", "5"))
        self.assertEqual(run_outcome, peer_run.RunOutcome(process_exit_code=5, is_stopped=False))
        peer_report = self._report(run_folder)
        self.assertEqual(peer_report["prompt"], "日本語の問い\n")
        self.assertEqual(Path(str(peer_report["cwd"])).resolve(), (self.temporary_root / "project").resolve())
        self.assertEqual(peer_report["root"], str(self.temporary_root / "project"))

    def test_output_log_holds_both_streams(self) -> None:
        """Standard output and standard error of the peer go to one log."""
        _run_outcome, run_folder, _seconds = self._run("stdout")
        output_text = (run_folder / peer_run.OUTPUT_FILE_NAME).read_text(encoding="utf-8")
        self.assertIn("plain answer: 日本語の問い", output_text)
        self.assertIn("fake peer done", output_text)

    def test_last_message_from_the_peer_file(self) -> None:
        """A peer that writes its last message to the named file has that file as its answer."""
        _run_outcome, run_folder, _seconds = self._run("file", watches_last_message=True)
        last_message = peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_FILE)
        self.assertEqual(last_message, "answer from file: 日本語の問い")

    def test_last_message_from_stream_json(self) -> None:
        """The last line of type "result" is the answer; other lines and earlier results are not."""
        _run_outcome, run_folder, _seconds = self._run("stream-json")
        last_message = peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_STREAM_JSON)
        self.assertEqual(last_message, "final answer: 日本語の問い")
        saved_message = (run_folder / peer_run.LAST_MESSAGE_FILE_NAME).read_text(encoding="utf-8")
        self.assertEqual(saved_message, last_message)

    def test_last_message_from_stream_json_of_events(self) -> None:
        """A line whose event is "result" carries the answer as the response of its result."""
        run_folder = peer_run.create_run_folder(self.runs_directory, "opinion", "fake")
        events = [
            {"event": "step_update", "step_update": {"text": "working"}},
            {"event": "result", "result": {"status": "SUCCESS", "response": "答え"}},
            {"event": "result", "result": {"status": "SUCCESS"}},
        ]
        output_text = "\n".join(json.dumps(event) for event in events)
        (run_folder / peer_run.OUTPUT_FILE_NAME).write_text(output_text, encoding="utf-8")
        last_message = peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_STREAM_JSON)
        self.assertEqual(last_message, "答え")

    def test_last_message_from_standard_output(self) -> None:
        """Without a better way, the whole log is the answer."""
        _run_outcome, run_folder, _seconds = self._run("stdout")
        last_message = peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_STDOUT)
        self.assertIsNotNone(last_message)
        self.assertIn("plain answer: 日本語の問い", str(last_message))

    def test_missing_last_message_is_none(self) -> None:
        """A peer that never writes its file of the last message has none, and none is made up."""
        _run_outcome, run_folder, _seconds = self._run("stdout", watches_last_message=True)
        self.assertIsNone(peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_FILE))
        self.assertIsNone(peer_run.extract_last_message(run_folder, peer_settings.LAST_MESSAGE_STREAM_JSON))

    def test_silent_peer_is_stopped(self) -> None:
        """A peer that writes nothing for the idle timeout is stopped, and the log says so."""
        run_outcome, run_folder, elapsed_seconds = self._run("silent", idle_timeout_seconds=1.0)
        self.assertTrue(run_outcome.is_stopped)
        self.assertLess(elapsed_seconds, 20.0)
        self.assertGreaterEqual(elapsed_seconds, 1.0)
        output_text = (run_folder / peer_run.OUTPUT_FILE_NAME).read_text(encoding="utf-8")
        self.assertIn("[peer] stopped after 1 s without output", output_text)

    def test_talking_peer_is_not_stopped(self) -> None:
        """A peer that keeps writing runs longer than the idle timeout, which is the control of the test above."""
        run_outcome, _run_folder, elapsed_seconds = self._run("talking", idle_timeout_seconds=1.0)
        self.assertEqual(run_outcome, peer_run.RunOutcome(process_exit_code=0, is_stopped=False))
        self.assertGreater(elapsed_seconds, 2.0)

    def test_growing_last_message_file_keeps_the_peer_alive(self) -> None:
        """Writing only to the file of the last message counts as output for a peer that writes one."""
        run_outcome, _run_folder, elapsed_seconds = self._run(
            "file-talking",
            idle_timeout_seconds=1.0,
            watches_last_message=True,
        )
        self.assertFalse(run_outcome.is_stopped)
        self.assertGreater(elapsed_seconds, 2.0)

    def test_stopping_ends_the_whole_process_tree(self) -> None:
        """The processes the peer started end with it."""
        ticks_path = self.temporary_root / "ticks.txt"
        tick_sizes: list[int] = []

        def _sample_ticks() -> None:
            """Remember how far the child of the peer has written."""
            tick_size = (ticks_path.stat().st_size if ticks_path.exists() else 0)
            tick_sizes.append(tick_size)

        run_outcome, _run_folder, _seconds = self._run(
            "silent-with-child",
            idle_timeout_seconds=1.5,
            extra_arguments=("--ticks", str(ticks_path)),
            on_tick=_sample_ticks,
        )
        self.assertTrue(run_outcome.is_stopped)
        self.assertGreater(max(tick_sizes), min(tick_sizes), "the child was never seen running")
        size_after_stop = ticks_path.stat().st_size
        time.sleep(1.0)
        self.assertEqual(ticks_path.stat().st_size, size_after_stop, "the child still runs after the stop")

    def test_command_that_cannot_start_raises(self) -> None:
        """A program that does not exist cannot be started."""
        run_folder = peer_run.create_run_folder(self.runs_directory, "opinion", "fake")
        (run_folder / peer_run.PROMPT_FILE_NAME).write_bytes(b"question")
        with self.assertRaises(OSError):
            peer_run.run_and_wait(
                [str(self.temporary_root / "missing-program.exe")],
                self.temporary_root,
                run_folder,
                1.0,
                False,
            )


class RunFolderTests(IsolatedTestCase):
    """The folders of the runs and how they are pruned."""

    def test_folders_of_the_same_second_differ(self) -> None:
        """Two runs started in the same second by the same process get folders of their own."""
        first_folder = peer_run.create_run_folder(self.runs_directory, "work", "co/dex")
        second_folder = peer_run.create_run_folder(self.runs_directory, "work", "co/dex")
        self.assertNotEqual(first_folder, second_folder)
        self.assertRegex(first_folder.name, r"^\d{8}-\d{6}-work-co_dex-\d+")

    def test_oldest_runs_beyond_the_limit_are_removed(self) -> None:
        """The oldest folders go first; folders of another shape and the current run are never removed."""
        self.runs_directory.mkdir(parents=True)
        folder_names = [f"2026010{day}-120000-work-fake-1" for day in range(1, 6)]
        for folder_name in folder_names:
            (self.runs_directory / folder_name).mkdir()

        unrelated_folder = self.runs_directory / "notes"
        unrelated_folder.mkdir()
        current_folder = self.runs_directory / folder_names[0]
        peer_run.prune_runs(self.runs_directory, 2, current_folder)
        remaining_names = sorted(entry.name for entry in self.runs_directory.iterdir())
        self.assertEqual(remaining_names, sorted([folder_names[0], folder_names[4], "notes"]))

    def test_nothing_is_removed_below_the_limit(self) -> None:
        """Fewer folders than the limit are all kept."""
        self.runs_directory.mkdir(parents=True)
        for day in range(1, 4):
            (self.runs_directory / f"2026010{day}-120000-work-fake-1").mkdir()

        peer_run.prune_runs(self.runs_directory, 3, self.runs_directory / "absent")
        self.assertEqual(len(list(self.runs_directory.iterdir())), 3)


class AbandonedRunTests(IsolatedTestCase):
    """The heartbeat of a running request, and the closing of records that a killed request left open."""

    # Time the tests look at the records from.
    _NOW: Final = datetime(2026, 1, 1, 12, 30, 0, tzinfo=timezone.utc)

    def _write_run(self, folder_name: str, record: object) -> Path:
        """Create a run folder with the given record, and return the folder."""
        run_folder = self.runs_directory / folder_name
        run_folder.mkdir(parents=True)
        (run_folder / peer_run.RECORD_FILE_NAME).write_text(json.dumps(record), encoding="utf-8")
        return run_folder

    def _read_run(self, run_folder: Path) -> dict[str, object]:
        """Return the record of a run folder."""
        return json.loads((run_folder / peer_run.RECORD_FILE_NAME).read_text(encoding="utf-8"))

    def test_heartbeat_is_written_once_per_interval(self) -> None:
        """The first look writes the heartbeat; later looks write it again only after the interval."""
        run_folder = self.runs_directory / "20260101-120000-work-fake-1"
        run_folder.mkdir(parents=True)
        record: dict[str, object] = {"endedAt": None}
        heartbeat = peer_run.RecordHeartbeat(run_folder, record)
        heartbeat.beat_when_due()
        first_written = self._read_run(run_folder)
        self.assertIn("heartbeatAt", first_written)
        (run_folder / peer_run.RECORD_FILE_NAME).unlink()
        heartbeat.beat_when_due()
        self.assertFalse((run_folder / peer_run.RECORD_FILE_NAME).exists())
        with mock.patch.object(peer_run, "HEARTBEAT_INTERVAL_SECONDS", 0.0):
            heartbeat.beat_when_due()

        self.assertIn("heartbeatAt", self._read_run(run_folder))

    def test_heartbeat_that_cannot_be_written_does_not_raise(self) -> None:
        """A record that cannot be written leaves the run going."""
        heartbeat = peer_run.RecordHeartbeat(self.runs_directory / "absent", {})
        heartbeat.beat_when_due()

    def test_only_silent_open_records_are_closed(self) -> None:
        """Records that ended, or whose heartbeat is recent, or that cannot be read are left alone."""
        stale_folder = self._write_run(
            "20260101-120000-work-fake-1",
            {"startedAt": "2026-01-01T12:00:00+00:00", "heartbeatAt": "2026-01-01T12:20:00+00:00", "endedAt": None},
        )
        no_heartbeat_folder = self._write_run(
            "20260101-120001-work-fake-2",
            {"startedAt": "2026-01-01T12:00:01+00:00", "endedAt": None},
        )
        recent_record = {
            "startedAt": "2026-01-01T12:00:00+00:00",
            "heartbeatAt": "2026-01-01T12:28:00+00:00",
            "endedAt": None,
        }
        recent_folder = self._write_run("20260101-120002-work-fake-3", recent_record)
        ended_record = {"startedAt": "2026-01-01T12:00:00+00:00", "endedAt": "2026-01-01T12:01:00+00:00"}
        ended_folder = self._write_run("20260101-120003-work-fake-4", ended_record)
        broken_folder = self._write_run("20260101-120004-work-fake-5", ["not", "an", "object"])
        unrelated_folder = self._write_run("notes", {"startedAt": "2026-01-01T12:00:00+00:00", "endedAt": None})

        closed_folders = peer_run.close_abandoned_runs(self.runs_directory, self._NOW)
        self.assertEqual(closed_folders, [stale_folder, no_heartbeat_folder])
        stale_record = self._read_run(stale_folder)
        self.assertEqual(
            (stale_record["endedAt"], stale_record["interrupted"], stale_record["abandoned"]),
            ("2026-01-01T12:20:00+00:00", True, True),
        )
        self.assertEqual(self._read_run(no_heartbeat_folder)["endedAt"], "2026-01-01T12:00:01+00:00")
        self.assertEqual(self._read_run(recent_folder), recent_record)
        self.assertEqual(self._read_run(ended_folder), ended_record)
        self.assertEqual(self._read_run(broken_folder), ["not", "an", "object"])
        self.assertIsNone(self._read_run(unrelated_folder)["endedAt"])

    def test_missing_directory_closes_nothing(self) -> None:
        """Without a directory of runs there is nothing to close."""
        self.assertEqual(peer_run.close_abandoned_runs(self.runs_directory / "absent", self._NOW), [])


if __name__ == "__main__":
    unittest.main()
