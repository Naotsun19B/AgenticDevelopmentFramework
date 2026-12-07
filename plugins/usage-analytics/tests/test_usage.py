"""Exercise the same usage CLI entry point used by humans and environment plugins."""

import base64
import hashlib
import importlib
import json
import os
import re
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Final
from unittest import mock

_SCRIPT: Final = Path(__file__).resolve().parents[1] / "scripts" / "usage.py"

# Fixed offset of the CLI's default Asia/Tokyo calendar, which has no daylight saving time.
_TOKYO: Final = timezone(timedelta(hours=9))


def _cli(root: Path, *arguments: str) -> subprocess.CompletedProcess[str]:
    """Keep all test writes and configuration within a temporary directory."""
    return subprocess.run(
        [sys.executable, str(_SCRIPT), "--database", str(root / "usage.sqlite"),
         "--config", str(root / "config.json"), *arguments],
        capture_output=True, encoding="utf-8", check=True,
    )


def _write(path: Path, *rows: dict[str, Any]) -> None:
    """Append synthetic JSONL input."""
    with path.open("a", encoding="utf-8", newline="\n") as stream:
        for row in rows:
            stream.write(json.dumps(row) + "\n")


def _response(identity: str, output: int, directory: str = "/public") -> dict[str, Any]:
    """Return one usage-bearing assistant record."""
    return {
        "type": "assistant", "timestamp": "2026-01-04T16:03:00Z", "sessionId": "synthetic-session",
        "cwd": directory,
        "message": {
            "id": identity, "model": "synthetic-model", "content": "secret-content",
            "usage": {
                "input_tokens": 4, "cache_read_input_tokens": 6,
                "cache_creation_input_tokens": 0, "output_tokens": output,
            },
        },
    }


def _dated_response(identity: str, timestamp: str) -> dict[str, Any]:
    """Return one usage-bearing assistant record observed at the given UTC time."""
    record = _response(identity, 5)
    record["timestamp"] = timestamp
    return record


def _touch(path: Path, local_time: str) -> None:
    """Set a file's modification time to a wall-clock time in Tokyo."""
    moment = datetime.fromisoformat(local_time).replace(tzinfo=_TOKYO).timestamp()
    os.utime(path, (moment, moment))


def _snapshot(timestamp: str, total: int, last: int) -> dict[str, Any]:
    """Return one increment paired with the running counter."""
    return {
        "type": "event_msg", "timestamp": timestamp,
        "payload": {
            "type": "token_count",
            "info": {
                "total_token_usage": {"total_tokens": total},
                "last_token_usage": {
                    "total_tokens": last, "input_tokens": last - 2, "cached_input_tokens": 3,
                    "output_tokens": 2, "reasoning_output_tokens": 1,
                },
            },
        },
    }


class UsageCliTests(unittest.TestCase):
    """Run the usage CLI and its import loop against synthetic logs in a temporary directory."""

    def setUp(self) -> None:
        """Give each test its own temporary directory, removed when the test ends."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Holds the database, the configuration and every synthetic log of one test.
        self._root = Path(temporary_directory.name)

    def test_import_resumes_and_deduplicates_across_sources(self) -> None:
        """Repeated rows, active appends, archival copies and removal retain consistent totals."""
        response = self._root / "response.jsonl"
        rollout = self._root / "rollout.jsonl"
        _write(response, _response("response", 2), _response("response", 5))
        response_copy = self._root / "response-copy.jsonl"
        response_copy.write_bytes(response.read_bytes())
        _write(
            rollout,
            {"type": "session_meta", "payload": {"id": "rollout-session", "model_provider": "openai"}},
            {"type": "turn_context", "payload": {"model": "test-model"}},
            _snapshot("2026-01-04T02:00:00Z", 10, 10),
            _snapshot("2026-01-04T02:02:00Z", 10, 10),
        )
        arguments = (
            "import", "--source", f"claude-code={response}", "--source", f"claude-code={response_copy}",
            "--source", f"codex={rollout}",
        )
        with ThreadPoolExecutor() as pool:
            for result in pool.map(lambda _: _cli(self._root, *arguments), range(2)):
                self.assertEqual(result.returncode, 0)

        payload = json.dumps(_snapshot("2026-01-05T02:00:00Z", 30, 20))
        with rollout.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(payload[:50])
        partial = json.loads(_cli(self._root, *arguments).stdout)
        self.assertEqual(partial["sources"]["codex"]["partial_files"], 1)
        with rollout.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(payload[50:] + "\n")
        _cli(self._root, *arguments)
        repeat = json.loads(_cli(self._root, *arguments).stdout)
        self.assertEqual(repeat["sources"]["codex"]["observed_records"], 0)
        response.unlink()
        response_copy.unlink()
        rollout.unlink()

        report = json.loads(_cli(self._root, "summary", "--group-by", "week").stdout)
        self.assertEqual(report["records"], 3)
        self.assertEqual(report["responses"], 1)
        self.assertEqual(report["usage_events"], 2)
        self.assertEqual(report["tokens"]["total"], 45)
        self.assertEqual(report["tokens"]["without_cache_read"], 33)
        self.assertEqual(report["known_records"]["cache_write"], 1)
        self.assertEqual([row["key"] for row in report["groups"]], ["2025-12-29", "2026-01-05"])
        self.assertEqual([row["tokens"]["total"] for row in report["groups"]], [10, 35])
        for group, expected in (("day", ["2026-01-04", "2026-01-05"]), ("month", ["2026-01"]), ("year", ["2026"])):
            report = json.loads(_cli(self._root, "summary", "--group-by", group).stdout)
            self.assertEqual([row["key"] for row in report["groups"]], expected)

        backup = self._root / "backup.sqlite"
        _cli(self._root, "backup", "--output", str(backup))
        # The connection's context manager only ends the transaction, so the file is closed explicitly.
        database = sqlite3.connect(backup)
        try:
            self.assertEqual(database.execute("SELECT COUNT(*) FROM events").fetchone()[0], 3)
        finally:
            database.close()
        self.assertNotIn(b"secret-content", backup.read_bytes())

    def test_public_report_removes_private_activity_and_performs_dated_pricing(self) -> None:
        """Use the publication allowlist before all statistics and price only known rates."""
        config = {
            "projects": {"/public": "public-project", "/secret": "private-project"},
            "share_projects": ["public-project"],
            "rates": [
                {"provider": "anthropic", "model": "synthetic-model", "from": "2026-01-01",
                 "until": "2026-02-01", "input": 10, "output": 20, "cache_read": 1},
                {"provider": "anthropic", "model": "synthetic-model", "from": "2026-02-01",
                 "input": 100, "output": 200, "cache_read": 10},
            ],
        }
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        response = self._root / "response.jsonl"
        _write(response, _response("public", 5), _response("private", 100, "/secret"))
        _cli(self._root, "import", "--source", f"claude-code={response}")

        period = ("summary", "--project", "public-project", "--pricing")
        report = json.loads(_cli(self._root, *period).stdout)
        self.assertEqual(report["pricing"]["estimated_cost"], "0.000146")
        newer = json.loads(_cli(self._root, *period, "--pricing-date", "2026-02-01").stdout)
        self.assertEqual(newer["pricing"]["estimated_cost"], "0.00146")
        projects = json.loads(_cli(self._root, "summary", "--group-by", "project").stdout)
        self.assertEqual({row["key"] for row in projects["groups"]}, {"public-project", "private-project"})

        arguments = ("wrapped", "--year", "2026", "--public")
        public = _cli(self._root, *arguments).stdout
        self.assertEqual(public, _cli(self._root, *arguments).stdout)
        self.assertNotIn("private-project", public)
        self.assertNotIn("public-project", public)
        wrapped_report = json.loads(public)
        self.assertEqual(wrapped_report["overview"]["tokens"]["total"], 15)
        self.assertEqual(wrapped_report["peak_day"]["key"], "2026-01-05")
        self.assertEqual(wrapped_report["longest_streak_days"], 1)

    def test_current_rates_account_for_cache_durations_and_long_context(self) -> None:
        """Price a complete long prompt and flag one without a write retention breakdown."""
        transcript = self._root / "transcript.jsonl"
        request = _response("long-context", 5)
        request["message"]["model"] = "claude-haiku-5-5"
        request["message"]["usage"].update({
            "input_tokens": 100_000, "cache_creation_input_tokens": 20,
            "cache_creation": {"ephemeral_5m_input_tokens": 10, "ephemeral_1h_input_tokens": 10},
        })
        without_retention = _response("without-retention", 5)
        without_retention["message"]["model"] = "claude-haiku-5-5"
        without_retention["message"]["usage"].update({"cache_creation_input_tokens": 20})
        _write(transcript, request, without_retention)
        _cli(self._root, "import", "--source", f"claude-code={transcript}")
        report = json.loads(_cli(self._root, "summary", "--pricing", "--group-by", "month").stdout)
        self.assertEqual(report["pricing"]["estimated_cost"], "0.05002905")
        self.assertEqual(report["pricing"]["priced_records"], 1)
        self.assertEqual(report["pricing"]["unpriced_records"], 1)
        self.assertEqual(report["pricing"]["groups"][0]["key"], "2026-01")

    def test_wrapped_uses_local_git_and_milestones_only_in_private_reports(self) -> None:
        """Keep local repository names, milestones, and commit counters out of public output."""
        repository = self._root / "repository"
        repository.mkdir()
        hooks = self._root / "empty-hooks"
        hooks.mkdir()
        environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        environment.update({"GIT_AUTHOR_DATE": "2026-01-05T08:00:00Z", "GIT_COMMITTER_DATE": "2026-01-05T08:00:00Z"})
        subprocess.run(["git", "init", "-q"], cwd=repository, env=environment, check=True)
        # Git takes any identity text; it is not written as an e-mail address so that the
        # repository's publication check, which rejects anything shaped like one, stays quiet.
        subprocess.run(
            [
                "git", "-c", "user.name=Test", "-c", "user.email=test",
                "-c", "commit.gpgsign=false", "-c", f"core.hooksPath={hooks}",
                "commit", "--allow-empty", "-qm", "private commit contents",
            ],
            cwd=repository, env=environment, check=True,
        )
        config = {
            "git_repositories": {"internal-repository": [str(repository), str(repository)]},
            "milestones": [{"date": "2026-01-05", "title": "Internal milestone"}],
        }
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        report = json.loads(_cli(self._root, "wrapped", "--year", "2026").stdout)
        self.assertEqual(
            report["git_activity"]["projects"],
            [{"project": "internal-repository", "commits": 1, "months": [{"month": "2026-01", "commits": 1}]}],
        )
        self.assertEqual(report["milestones"], config["milestones"])
        public = json.loads(_cli(self._root, "wrapped", "--year", "2026", "--public").stdout)
        self.assertNotIn("git_activity", public)
        self.assertNotIn("milestones", public)

    def test_sharing_updates_settings_without_reimporting_or_revealing_names(self) -> None:
        """Select projects independently while keeping import checkpoints and public output intact."""
        config_path = self._root / "config.json"
        config = {"projects": {"/public": "first", "/another": "second"}, "project_labels": {"first": "Local label"}}
        config_path.write_text(json.dumps(config), encoding="utf-8")
        transcript = self._root / "transcript.jsonl"
        _write(transcript, _response("one", 5), _response("two", 15, "/another"), _response("three", 100, "/unknown"))
        import_arguments = ("import", "--source", f"claude-code={transcript}")
        _cli(self._root, *import_arguments)
        for identifier in ("first", "second"):
            _cli(self._root, "set-project-sharing", "--project", identifier, "--enabled", "yes")
        _cli(self._root, "set-project-sharing", "--project", "second", "--enabled", "no")
        self.assertEqual(json.loads(config_path.read_text(encoding="utf-8")), {**config, "share_projects": ["first"]})
        projects = json.loads(_cli(self._root, "projects").stdout)["projects"]
        self.assertIn({"id": "first", "name": "Local label", "isShared": True}, projects)
        self.assertIn({"id": None, "name": None, "isShared": False}, projects)
        repeat = json.loads(_cli(self._root, *import_arguments).stdout)
        self.assertEqual(repeat["sources"]["claude-code"]["observed_records"], 0)
        public = _cli(self._root, "wrapped", "--year", "2026", "--public").stdout
        self.assertEqual(json.loads(public)["overview"]["records"], 1)
        self.assertNotIn("Local label", public)

    def test_project_markers_and_explicit_roots_group_non_git_work(self) -> None:
        """Keep Lore, P4, plain project subdirectories and unclassified work in the totals."""
        roots = {name: self._root / name for name in ("LoreWorld", "P4Game", "Plain", "Unspecified", "UnrealGame")}
        for root in roots.values():
            (root / "Content").mkdir(parents=True)
        (roots["LoreWorld"] / ".lore").mkdir()
        (roots["P4Game"] / ".p4config").write_text("", encoding="utf-8")
        (roots["UnrealGame"] / "Game.uproject").write_text("{}", encoding="utf-8")
        config = {"projects": {str(roots["Plain"]): "My Plain Project"}}
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        transcript = self._root / "fixture.jsonl"
        _write(transcript, *(_response(name, 5, str(root / "Content")) for name, root in roots.items()))
        _cli(self._root, "import", "--source", f"claude-code={transcript}")
        projects = json.loads(_cli(self._root, "projects").stdout)["projects"]
        self.assertEqual(
            {item["name"] for item in projects},
            {"LoreWorld", "P4Game", "My Plain Project", "UnrealGame", None},
        )
        report = json.loads(_cli(self._root, "summary").stdout)
        self.assertEqual(report["records"], 5)

    def test_exchange_rate_converts_aggregates_and_omits_public_pricing(self) -> None:
        """Select a display currency without changing usage or revealing public costs."""
        transcript = self._root / "fixture.jsonl"
        _write(transcript, _response("priced", 5))
        config = {"rates": [{"provider": "anthropic", "model": "synthetic-model", "from": "2026-01-01",
                             "input": "10", "output": "20", "cache_read": "1"}]}
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        _cli(self._root, "import", "--source", f"claude-code={transcript}")
        report = json.loads(
            _cli(self._root, "summary", "--group-by", "day", "--pricing", "--currency", "JPY").stdout,
        )
        self.assertEqual(report["tokens"]["total"], 15)
        pricing = report["pricing"]
        self.assertEqual(pricing["currency"], "JPY")
        self.assertEqual(pricing["exchange_rate_date"], "2026-12-03")
        expected_cost = 0.000146 * 173.61 / 1.0827
        # The same relative tolerance as a default approximate comparison: one part in a million.
        self.assertAlmostEqual(float(pricing["estimated_cost"]), expected_cost, delta=expected_cost * 1e-6)
        self.assertEqual(pricing["groups"][0]["estimated_cost"], pricing["estimated_cost"])
        public = json.loads(_cli(self._root, "wrapped", "--year", "2026", "--public", "--currency", "JPY").stdout)
        self.assertNotIn("pricing", public)

    def test_filter_options_list_visible_models_and_local_years(self) -> None:
        """Offer only models outside excluded projects and every local year between the first and last use."""
        config = {"projects": {"/secret": "private-project"}, "exclude_projects": ["private-project"]}
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        visible = _response("visible", 5)
        hidden = _response("hidden", 5, "/secret")
        hidden["message"]["model"] = "hidden-model"
        # 2023-12-31T15:30Z is already 2024 in the default Asia/Tokyo timezone.
        earlier = _response("earlier", 5)
        earlier["timestamp"] = "2023-12-31T15:30:00Z"
        earlier["message"]["model"] = "earlier-model"
        transcript = self._root / "transcript.jsonl"
        _write(transcript, visible, hidden, earlier)
        _cli(self._root, "import", "--source", f"claude-code={transcript}")

        options = json.loads(_cli(self._root, "filter-options").stdout)
        self.assertEqual(options, {"models": ["earlier-model", "synthetic-model"], "years": [2026, 2025, 2024]})
        utc = json.loads(_cli(self._root, "filter-options", "--timezone", "UTC").stdout)
        self.assertEqual(utc["years"], [2026, 2025, 2024, 2023])

    def test_delete_report_removes_only_the_selected_saved_report(self) -> None:
        """Delete one saved report, keep the others, and accept a repeated deletion."""
        transcript = self._root / "transcript.jsonl"
        _write(transcript, _response("saved", 5))
        _cli(self._root, "import", "--source", f"claude-code={transcript}")
        with mock.patch.dict(os.environ, {"ADF_HOME": str(self._root)}):
            private = json.loads(_cli(self._root, "wrapped", "--year", "2026", "--save").stdout)
            public = json.loads(_cli(self._root, "wrapped", "--year", "2026", "--public", "--save").stdout)
            saved = json.loads(_cli(self._root, "reports").stdout)["reports"]
            self.assertEqual({report["id"] for report in saved}, {private["id"], public["id"]})

            remaining = json.loads(_cli(self._root, "delete-report", "--id", private["id"]).stdout)["reports"]
            self.assertEqual([report["id"] for report in remaining], [public["id"]])
            repeated = json.loads(_cli(self._root, "delete-report", "--id", private["id"]).stdout)["reports"]
            self.assertEqual(repeated, remaining)
            with self.assertRaises(subprocess.CalledProcessError):
                _cli(self._root, "delete-report", "--id", "../outside")
        self.assertFalse((self._root / "state" / "usage-analytics" / "reports" / f"{private['id']}.json").exists())

    def test_wrapped_html_is_localized_escaped_and_allows_only_its_own_script(self) -> None:
        """Render both languages, keep private chapters out of public HTML, and pin the script by hash."""
        config = {"milestones": [{"date": "2026-01-05", "title": "<b>Launch</b>"}]}
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        hostile = _response("hostile", 5)
        hostile["message"]["model"] = "<script>alert(1)</script>"
        transcript = self._root / "transcript.jsonl"
        _write(transcript, hostile)
        _cli(self._root, "import", "--source", f"claude-code={transcript}")

        english = _cli(self._root, "wrapped", "--year", "2026", "--format", "html").stdout
        japanese = _cli(self._root, "wrapped", "--year", "2026", "--format", "html", "--language", "ja").stdout
        self.assertIn('<html lang="en">', english)
        self.assertIn("Your year<br>in <em>AI.</em>", english)
        self.assertIn('<html lang="ja">', japanese)
        self.assertIn("あなたと<em>AI</em>の<br>一年間。", japanese)
        for document in (english, japanese):
            self.assertIn("&lt;script&gt;alert(1)&lt;/script&gt;", document)
            self.assertNotIn("<script>alert", document)
            self.assertIn("&lt;b&gt;Launch&lt;/b&gt;", document)
            self.assertNotIn("@@", document)
            # Exactly one script element, allowed by the hash of its own text.
            scripts = re.findall(r"<script>(.*?)</script>", document, flags=re.DOTALL)
            self.assertEqual(len(scripts), 1)
            digest = base64.b64encode(hashlib.sha256(scripts[0].encode("utf-8")).digest()).decode("ascii")
            self.assertIn(f"script-src 'sha256-{digest}'", document)
            self.assertNotIn("\r", document)

        public = _cli(self._root, "wrapped", "--year", "2026", "--public", "--format", "html").stdout
        self.assertIn("PUBLIC REPORT", public)
        for private_anchor in ('id="projects"', 'id="cost"', 'id="milestones"', "Launch"):
            self.assertNotIn(private_anchor, public)
        self.assertIn('id="milestones"', english)

    def test_wrapped_html_names_only_projects_allowed_in_public_reports(self) -> None:
        """Show shared projects by name, label the rest private, and apply current settings to saved reports."""
        config = {
            "projects": {"/public": "public-project", "/secret": "private-project"},
            "project_labels": {"public-project": "Shared label"},
            "share_projects": ["public-project"],
        }
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        transcript = self._root / "transcript.jsonl"
        _write(
            transcript,
            _response("shared", 5),
            _response("private", 7, "/secret"),
            _response("unclassified", 9, "/unknown"),
        )
        _cli(self._root, "import", "--source", f"claude-code={transcript}")

        with mock.patch.dict(os.environ, {"ADF_HOME": str(self._root)}):
            saved = json.loads(_cli(self._root, "wrapped", "--year", "2026", "--save").stdout)
            document = _cli(self._root, "report", "--id", saved["id"], "--format", "html").stdout
            self.assertIn("Shared label", document)
            self.assertIn("Private project", document)
            self.assertIn("Unclassified", document)
            self.assertNotIn("private-project", document)
            self.assertNotIn("public-project", document)

            _cli(self._root, "set-project-sharing", "--project", "public-project", "--enabled", "no")
            withdrawn = _cli(self._root, "report", "--id", saved["id"], "--format", "html").stdout
        self.assertNotIn("Shared label", withdrawn)
        self.assertEqual(withdrawn.count("Private project"), 2)

    def test_unclassified_usage_follows_the_top_ten_projects_without_a_place(self) -> None:
        """Keep unclassified usage out of the ten places even when it is the largest total."""
        directories = {f"/project-{index:02}": f"project-{index:02}" for index in range(11)}
        config = {"projects": directories, "share_projects": list(directories.values())}
        (self._root / "config.json").write_text(json.dumps(config), encoding="utf-8")
        transcript = self._root / "transcript.jsonl"
        _write(
            transcript,
            *(_response(name, 10 + index, directory) for index, (directory, name) in enumerate(directories.items())),
            _response("unclassified", 1_000, "/unknown"),
        )
        _cli(self._root, "import", "--source", f"claude-code={transcript}")

        report = json.loads(_cli(self._root, "wrapped", "--year", "2026").stdout)
        keys = [row["key"] for row in report["projects"]]
        self.assertEqual(keys, [f"project-{index:02}" for index in range(10, 0, -1)] + [None])

        document = _cli(self._root, "wrapped", "--year", "2026", "--format", "html").stdout
        chapter = document[document.index('id="projects"'):]
        chapter = chapter[:chapter.index("</section>")]
        places = re.findall(r'<span class="rank-no">(\d+)</span>', chapter)
        self.assertEqual(places, [f"{place:02}" for place in range(1, 11)])
        self.assertLess(chapter.index("project-01"), chapter.index('<ul class="ranking unranked">'))
        unranked_row = '<span class="rank-no">—</span><div class="rank-main"><div class="rank-label"><strong>Unclassified'
        self.assertIn(unranked_row, chapter)

        # A report saved before the change ranks unclassified usage among the projects.
        script_directory = str(_SCRIPT.parent)
        sys.path.insert(0, script_directory)
        self.addCleanup(sys.path.remove, script_directory)
        renderer = importlib.import_module("usage_wrapped_html")
        report["projects"].insert(0, report["projects"].pop())
        older = renderer.wrapped_html(report, project_names={"project-10": "project-10"})
        older_chapter = older[older.index('id="projects"'):]
        older_chapter = older_chapter[:older_chapter.index("</section>")]
        self.assertLess(older_chapter.index("project-10"), older_chapter.index("Unclassified"))
        self.assertEqual(len(re.findall(r'<span class="rank-no">\d+</span>', older_chapter)), 10)

    def test_import_reports_completed_files_at_two_second_intervals(self) -> None:
        """Use elapsed time for intermediate counts and always report the completed total."""
        script_directory = str(_SCRIPT.parent)
        sys.path.insert(0, script_directory)
        self.addCleanup(sys.path.remove, script_directory)
        store = importlib.import_module("usage_store")
        adapter, *_ = store.load_adapters(_SCRIPT.parent)
        for index in range(5):
            _write(self._root / f"fixture-{index}.jsonl", _response(f"event-{index}", 5))
        ticks = iter((0.0, 0.9, 2.0, 2.2, 4.2, 4.3))
        updates: list[tuple[str, int, int]] = []
        database = store.open_store(self._root / "usage.sqlite3")
        try:
            with mock.patch.object(store, "monotonic", new=lambda: next(ticks)):
                store.import_logs(
                    database, (adapter,), {adapter.ADAPTER_ID: [self._root]}, {},
                    lambda source, current, total: updates.append((source, current, total)),
                )
        finally:
            database.close()
        self.assertEqual(updates, [(adapter.ADAPTER_ID, current, 5) for current in (0, 2, 4, 5)])

    def test_since_last_day_reads_only_files_changed_from_the_last_local_day(self) -> None:
        """Skip files untouched before the last day's Tokyo midnight and read every file changed on that day."""
        logs = self._root / "logs"
        logs.mkdir()
        older = logs / "older.jsonl"
        current = logs / "current.jsonl"
        _write(older, _dated_response("older", "2026-01-02T03:00:00Z"))
        _touch(older, "2026-01-02T12:00:00")
        # 16:03 UTC on January 4 is already January 5 in Tokyo, which makes January 5 the last day.
        _write(current, _dated_response("current", "2026-01-04T16:03:00Z"))
        _touch(current, "2026-01-05T01:05:00")
        source = ("--source", f"claude-code={logs}")
        first = json.loads(_cli(self._root, "import", *source).stdout)
        self.assertEqual(first["sources"]["claude-code"]["observed_records"], 2)
        self.assertNotIn("since_last_day", first)

        # A record added to the older file while its time stays before the last day must not be read.
        _write(older, _dated_response("late-older", "2026-01-02T04:00:00Z"))
        _touch(older, "2026-01-02T12:00:00")
        # A new file changed early on the last day, before its latest stored record, must be read.
        same_day = logs / "same-day.jsonl"
        _write(same_day, _dated_response("same-day", "2026-01-04T15:10:00Z"))
        _touch(same_day, "2026-01-05T00:30:00")
        _write(current, _dated_response("continued", "2026-01-05T02:00:00Z"))
        _touch(current, "2026-01-05T11:00:00")

        incremental = _cli(self._root, "import", *source, "--since-last-day", "--progress")
        payload = json.loads(incremental.stdout)
        self.assertEqual(payload["since_last_day"], {"timezone": "Asia/Tokyo", "dates": {"claude-code": "2026-01-05"}})
        result = payload["sources"]["claude-code"]
        self.assertEqual(
            (result["scanned_files"], result["skipped_files"], result["observed_records"]),
            (2, 1, 2),
        )
        self.assertEqual(incremental.stderr.splitlines()[-1], "claude-code: file 2 of 2")
        summary = json.loads(_cli(self._root, "summary").stdout)
        self.assertEqual(summary["records"], 4)

        # The full import still opens every file, so it picks up the record left in the older file.
        full = json.loads(_cli(self._root, "import", *source).stdout)
        self.assertEqual(full["sources"]["claude-code"]["scanned_files"], 3)
        self.assertEqual(full["sources"]["claude-code"]["observed_records"], 1)

    def test_since_last_day_reads_every_file_without_imported_records(self) -> None:
        """Fall back to reading all files, however old, when the store has no records yet."""
        transcript = self._root / "transcript.jsonl"
        _write(transcript, _response("first", 5))
        _touch(transcript, "2020-01-01T00:00:00")
        payload = json.loads(_cli(
            self._root, "import", "--source", f"claude-code={transcript}", "--since-last-day", "--timezone", "UTC",
        ).stdout)
        self.assertEqual(payload["since_last_day"], {"timezone": "UTC", "dates": {"claude-code": None}})
        result = payload["sources"]["claude-code"]
        self.assertEqual(
            (result["scanned_files"], result["skipped_files"], result["observed_records"]),
            (1, 0, 1),
        )


if __name__ == "__main__":
    unittest.main()
