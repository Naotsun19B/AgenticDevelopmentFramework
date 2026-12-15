"""Verify weekly analytics against a temporary event database and quota history."""

import json
import os
import sqlite3
import subprocess
import sys
import unittest
from datetime import datetime, timezone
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
        database.execute("CREATE TABLE events(timestamp TEXT, adapter TEXT, total INTEGER, model TEXT)")
        for hours, tokens in ((-170, 240), (-6, 100), (-2, 120), (-1, 180)):
            stamp = datetime.fromtimestamp((self.now + hours * _HOUR) / 1000, timezone.utc)
            database.execute(
                "INSERT INTO events VALUES (?, 'codex', ?, '')",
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

    def _run(self, *samples: dict[str, Any]) -> dict[str, Any]:
        output = subprocess.run(
            [sys.executable, str(_SCRIPT), *(["--record"] if samples else [])],
            input=json.dumps(samples),
            env={**os.environ, "ADF_HOME": str(self.root)},
            capture_output=True,
            encoding="utf-8",
            check=True,
        )
        return json.loads(output.stdout)[0]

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
