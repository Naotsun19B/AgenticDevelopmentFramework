"""Verify weekly analytics against a temporary event database and quota history."""

import json
import os
import sqlite3
import subprocess
import sys
import unittest
from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from typing import Any, Final

_SCRIPT: Final = Path(__file__).resolve().parents[1] / "scripts" / "weekly_usage.py"
_HOUR: Final = 3600000
_WEEK: Final = 168 * _HOUR


class WeeklyUsageTests(unittest.TestCase):
    """Exercise the CLI used by both plugins."""

    def setUp(self) -> None:
        """Seed a prior week and two recent bursts of activity."""
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        # Isolated data area.
        self.root = Path(folder.name)
        # End of the three-hour rate interval.
        self.now = int(time() * 1000) - 10000
        # Local usage database.
        self.path = self.root / "state/usage-analytics/usage.sqlite3"
        self.path.parent.mkdir(parents=True)
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute(
            "CREATE TABLE events(timestamp TEXT, adapter TEXT, total INTEGER, model TEXT, input INTEGER, "
            "cache_read INTEGER, cache_write INTEGER, output INTEGER, source_counters TEXT DEFAULT '{}')",
        )
        for hours, tokens in ((-170, 240), (-6, 100), (-2, 120), (-1, 180)):
            stamp = datetime.fromtimestamp((self.now + hours * _HOUR) / 1000, timezone.utc)
            database.execute(
                "INSERT INTO events(timestamp, adapter, total, model) VALUES (?, 'codex', ?, '')",
                (stamp.isoformat(timespec="microseconds"), tokens),
            )
        database.commit()

    def _sample(self, hours: int, percent: int, offset: int = 0) -> dict[str, Any]:
        return {
            "source": "codex",
            "id": "codex:test",
            "at": self.now + hours * _HOUR,
            "reset": self.now + 12 * _HOUR + offset,
            "percent": percent,
        }

    def _run_all(self, *samples: dict[str, Any]) -> list[dict[str, Any]]:
        output = subprocess.run(
            [sys.executable, str(_SCRIPT), *(["--record"] if samples else [])],
            input=json.dumps(samples),
            env={**os.environ, "ADF_HOME": str(self.root)},
            capture_output=True,
            encoding="utf-8",
            check=True,
        )
        return json.loads(output.stdout)

    def _run(self, *samples: dict[str, Any]) -> dict[str, Any]:
        return self._run_all(*samples)[0]

    def test_reset_and_weighted_average(self) -> None:
        """Do not connect resets or lose tokens at an unchanged reading."""
        samples = (
            self._sample(-168, 60, -_WEEK),
            self._sample(-5, 10, 500),
            self._sample(-2, 10),
            self._sample(0, 25),
        )
        result = self._run(*samples)
        self.assertEqual(result, self._run(*samples))
        self.assertEqual(result, self._run())
        self.assertEqual([point["value"] for point in result["points"]], [4, 10, 20])
        self.assertEqual(result["previous"], 4)
        self.assertEqual(result["current"], 16)
        self.assertEqual(result["remaining"], 1200)
        self.assertEqual(result["rate"], 100)
        self.assertEqual(result["eta"], self.now + 12 * _HOUR)
        self.assertEqual(result["capacity"], 1600)
        self.assertEqual([row["capacity"] for row in result["windows"]], [400, 1600])
        self.assertEqual([row["percent"] for row in result["windows"]], [60, 25])
        self.assertEqual([row["offset"] for row in result["windows"]], [1, 0])
        self.assertEqual([point["capacity"] for point in result["points"]], [400, 1000, 1600])

    def test_history_blanked_by_a_power_loss(self) -> None:
        """Set an unreadable history aside once and start over, without touching it when only reading."""
        path = self.path.parent / "quota-history.json"
        damaged = bytes(4096)
        path.write_bytes(damaged)
        self.assertEqual(self._run_all(), [])
        self.assertEqual(path.read_bytes(), damaged)

        self.assertEqual(self._run(self._sample(-5, 10), self._sample(0, 25))["current"], 16)
        self.assertEqual(len(json.loads(path.read_text(encoding="utf-8"))), 2)
        kept = list(path.parent.glob("quota-history.damaged-*.json"))
        self.assertEqual([copy.read_bytes() for copy in kept], [damaged])

        self._run(self._sample(0, 25))
        self.assertEqual(list(path.parent.glob("quota-history.damaged-*.json")), kept)

    def test_weights_blanked_by_a_power_loss(self) -> None:
        """Fall back to unweighted totals when the frozen weights cannot be read."""
        samples = (self._sample(-5, 10), self._sample(0, 25))
        identity = json.dumps(["codex", "codex:test", None])
        path = self.path.parent / ("weights-" + sha256(identity.encode("utf-8")).hexdigest() + ".json")
        path.write_bytes(bytes(47))
        self.assertEqual(self._run(*samples)["basis"], "raw")
        self.assertFalse(path.exists())

    def test_archived_full_quotas(self) -> None:
        """Keep both full quotas of a reset week, using only the last for weekly comparisons."""
        sample = self._sample(0, 25)
        archive = []
        for offset in (13, 12, 11, 4, 3, 2, 1, 1):
            end = sample["reset"] - offset * _WEEK
            is_restart = bool(archive and archive[-1]["reset"] == end)
            archive.append({
                "source": sample["source"],
                "id": sample["id"],
                "reset": end,
                "start": end - _WEEK + (2 * _HOUR if is_restart else 0),
                "at": (end - _HOUR if is_restart else end - _WEEK + _HOUR),
                "used": (2000 if is_restart else 1000),
                "boundary": ("reset" if is_restart else None),
            })
        (self.path.parent / "quota-archive.json").write_text(json.dumps(archive), encoding="utf-8")
        result = self._run(sample)
        self.assertEqual([row["offset"] for row in result["windows"]], [11, 4, 3, 2, None, 1, 0])
        self.assertEqual(result["previous"], 20)
        self.assertEqual(result["windows"][-2]["percent"], 100)
        self.assertEqual(result["windows"][-2]["capacity"], 2000)
        self.assertEqual(result["windows"][-2]["boundary"], "reset")
        self.assertEqual(result["intervals"], 0)

    def test_history_beyond_two_weeks(self) -> None:
        """Missing weeks must not shift an older reading into the preceding week."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        date = datetime.fromtimestamp((self.now - 4 * _WEEK - _HOUR) / 1000, timezone.utc)
        database.execute(
            "INSERT INTO events(timestamp, adapter, total, model) VALUES (?, 'codex', 2400, '')",
            (date.isoformat(timespec="microseconds"),),
        )
        database.commit()
        result = self._run(self._sample(-672, 100, -4 * _WEEK), self._sample(0, 20))
        self.assertEqual([row["offset"] for row in result["windows"]], [4, 0])
        self.assertEqual(result["windows"][0]["capacity"], 2400)
        self.assertIsNone(result["previous"])

    def test_stale_and_zero(self) -> None:
        """Do not forecast from old data or a zero denominator."""
        self.assertIsNone(self._run(self._sample(-5, 10))["eta"])
        result = self._run(self._sample(0, 0))
        self.assertIsNone(result["current"])
        self.assertIsNone(result["eta"])

    def test_idle(self) -> None:
        """Do not predict exhaustion with no recent consumption."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute("DELETE FROM events WHERE total != 100")
        database.commit()
        result = self._run(self._sample(0, 10))
        self.assertEqual(result["rate"], 0)
        self.assertIsNone(result["eta"])

    def test_stale_import(self) -> None:
        """An unrelated database write must not make a stale import fresh."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute("CREATE TABLE last_import (completed_ms INTEGER)")
        database.execute("INSERT INTO last_import VALUES (?)", (self.now - 2 * _HOUR,))
        database.commit()
        result = self._run(self._sample(-5, 10), self._sample(0, 25))
        self.assertEqual(result["current"], 10)
        self.assertIsNone(result["eta"])

    def test_upgrade_then_unscheduled_reset(self) -> None:
        """Only the last Pro window contributes even if the plan did not change at the second reset."""
        result = self._run(
            # Include the fixture's first token burst at hour -170 in the old plan.
            {**self._sample(-9, 85, -20 * _HOUR), "plan": "Plus"},
            {**self._sample(-8, 0, _WEEK - 20 * _HOUR), "plan": "Pro100"},
            {**self._sample(-5, 4, _WEEK - 20 * _HOUR), "plan": "Pro100"},
            {**self._sample(-3, 0, _WEEK - 15 * _HOUR), "plan": "Pro100"},
            {**self._sample(0, 6, _WEEK - 15 * _HOUR), "plan": "Pro100"},
        )
        self.assertEqual(result["plan"], "Pro100")
        self.assertEqual(result["windows"][-1]["boundary"], "reset")
        self.assertEqual([row["plan"] for row in result["windows"]], ["Plus", "Pro100", "Pro100"])
        self.assertEqual(result["windows"][1]["boundary"], "plan")
        self.assertIsNone(result["windows"][0]["offset"])
        self.assertEqual(result["current"], 50)
        self.assertEqual(result["rate"], 100)
        self.assertEqual(result["intervals"], 1)
        self.assertEqual(len(result["points"]), 1)
        self.assertIsNone(result["previous"])

    def test_plan_change_without_new_reset_date(self) -> None:
        """A changed subscription also starts a new baseline when the reset date stays the same."""
        result = self._run(
            {**self._sample(-4, 85), "plan": "Plus"},
            {**self._sample(-3, 5), "plan": "Pro100"},
            {**self._sample(0, 10), "plan": "Pro100"},
        )
        self.assertEqual(result["current"], 60)
        self.assertEqual(result["basis"], "raw")
        self.assertEqual(len(result["points"]), 1)

    def test_claude_research_weights(self) -> None:
        """Match the investigation's two cache write lifetimes, cache hits and output."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute(
            "UPDATE events SET adapter='claude-code', input=100, cache_read=1000, cache_write=120, "
            "output=12, source_counters=? WHERE total=180",
            (json.dumps({"ephemeral_1h_input_tokens": 20}),),
        )
        database.commit()
        result = self._run({**self._sample(0, 5), "source": "claude"})
        self.assertEqual(result["basis"], "claude")
        self.assertEqual(result["current"], 85)
        self.assertEqual(result["remaining"], 8075)
        self.assertEqual(result["rate"], 142)

    def test_calibration_and_freeze(self) -> None:
        """Fit on diverse intervals and reuse the same weights for the account until the plan changes."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute("DELETE FROM events")
        samples = [{**self._sample(-12, 0), "plan": "Pro100"}]
        mixes = ((2700, 0, 100), (1500, 6000, 100), (900, 0, 700))
        for index in range(12):
            fresh, cached, output = mixes[index % 3]
            sample = {**self._sample(index - 11, 3 * (index + 1)), "plan": "Pro100"}
            samples.append(sample)
            stamp = datetime.fromtimestamp(sample["at"] / 1000, timezone.utc).isoformat(timespec="microseconds")
            database.execute(
                "INSERT INTO events VALUES (?, 'codex', ?, '', ?, ?, 0, ?, '{}')",
                (stamp, fresh + cached + output, fresh, cached, output),
            )
        database.commit()
        self.assertEqual(self._run(*samples[:-1])["basis"], "raw")
        result = self._run(samples[-1])
        self.assertEqual(result["basis"], "fitted")
        self.assertEqual(result["current"], 1000)
        self.assertAlmostEqual(result["weights"][1], 0.2)
        self.assertAlmostEqual(result["weights"][2], 3)
        database.execute("UPDATE events SET total=total+output, output=output*2")
        database.commit()
        self.assertEqual(self._run(samples[-1])["weights"], result["weights"])
        self.assertEqual(self._run({**samples[-1], "plan": "Plus"})["basis"], "raw")

    def test_gemini_excludes_unrelated_models_and_a_drop(self) -> None:
        """A rebound must not span a meter decrease, even below the calibration threshold."""
        database = sqlite3.connect(self.path)
        self.addCleanup(database.close)
        database.execute("UPDATE events SET adapter='antigravity', model='gemini-test'")
        database.execute("UPDATE events SET model='other' WHERE total=120")
        database.commit()
        samples = [
            {**self._sample(hours, percent), "source": "antigravity", "id": "antigravity:test"}
            for hours, percent in ((-7, 0), (-5, 2), (-3, 1), (0, 3))
        ]
        result = self._run(*samples)
        self.assertEqual(result["basis"], "raw")
        self.assertEqual(result["intervals"], 0)
        self.assertEqual(result["current"], 90)
        self.assertEqual(result["rate"], 60)
        self.assertEqual(len(result["points"]), 1)
