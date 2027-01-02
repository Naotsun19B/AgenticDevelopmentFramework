"""Tests for what the updater refuses and what it lets the providers in use prove."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import paseo_updater  # noqa: E402
from paseo_updater import UpdateError, UpdaterPaths  # noqa: E402


class UpdateModeTests(unittest.TestCase):
    """Paseo must not install anything by itself while an update is prepared."""

    def setUp(self) -> None:
        """Point the application data at an empty folder."""
        scratch_directory = tempfile.TemporaryDirectory()
        self.addCleanup(scratch_directory.cleanup)
        self.settings_path = Path(scratch_directory.name) / "Paseo" / "desktop-settings.json"
        self.settings_path.parent.mkdir()
        patcher = mock.patch.dict(os.environ, {"APPDATA": scratch_directory.name})
        patcher.start()
        self.addCleanup(patcher.stop)

    def write_mode(self, mode: str) -> None:
        """Store an update mode the way Paseo does."""
        self.settings_path.write_text(json.dumps({"settings": {"updates": {"mode": mode}}}), encoding="utf-8")

    def test_modes_without_automatic_installation_are_accepted(self) -> None:
        """Accept a Paseo that asks first or does not look for updates."""
        for mode in ("notify", "off"):
            with self.subTest(mode=mode):
                self.write_mode(mode)
                paseo_updater._require_no_automatic_updates()

    def test_every_other_mode_is_refused(self) -> None:
        """Refuse the automatic mode, a missing file and a value that Paseo reads as automatic."""
        with self.assertRaises(UpdateError):
            paseo_updater._require_no_automatic_updates()

        for mode in ("automatic", "manual"):
            with self.subTest(mode=mode):
                self.write_mode(mode)
                with self.assertRaises(UpdateError):
                    paseo_updater._require_no_automatic_updates()


class ChatCheckTests(unittest.TestCase):
    """The chat check looks at the providers the person uses, whichever they are."""

    def check(self, providers: list[dict[str, object]], silent_provider: str = "") -> tuple[int, int, str]:
        """Run the check against a Paseo that names these providers."""
        with tempfile.TemporaryDirectory() as scratch_directory:
            scratch = Path(scratch_directory)
            paths = UpdaterPaths(scratch, scratch, scratch / "running", scratch, scratch / "work")
            paths.work.mkdir()
            with (
                # A busy Paseo leaves the providers out at first.
                mock.patch.object(
                    paseo_updater, "_running_paseo",
                    side_effect=[(0, "{}")] + [(0, json.dumps({"providers": providers}))] * 20,
                ),
                mock.patch.object(paseo_updater.time, "sleep"),
                mock.patch.object(
                    paseo_updater, "_chat_answer",
                    side_effect=lambda _paths, provider, _directory: "silent" * (provider == silent_provider),
                ),
            ):
                return paseo_updater._check_chats(paths)

    def test_every_provider_in_use_has_to_answer(self) -> None:
        """Ask all available providers and no other, and report the one that is silent."""
        providers: list[dict[str, object]] = [
            {"provider": "codex-custom", "available": True},
            {"provider": "something-new", "available": True},
            {"provider": "not-installed", "available": False},
        ]
        count, problem_count, detail = self.check(providers)
        self.assertEqual((count, problem_count), (2, 0))
        self.assertIn("codex-custom, something-new", detail)
        count, problem_count, detail = self.check(providers, "something-new")
        self.assertEqual((count, problem_count), (2, 1))
        self.assertIn("something-new", detail)

    def test_no_provider_is_not_a_pass(self) -> None:
        """Report a problem when there was nothing to ask."""
        count, problem_count, _detail = self.check([])
        self.assertEqual((count, problem_count), (0, 1))


@unittest.skipUnless(sys.platform == "win32", "covers what only Windows does")
class CleanupTests(unittest.TestCase):
    """Cleaning up must get to its end, whatever the update has left."""

    def test_read_only_files_are_removed(self) -> None:
        """Remove what Git marks as read-only."""
        with tempfile.TemporaryDirectory() as scratch_directory:
            directory = Path(scratch_directory) / "upstream"
            directory.mkdir()
            file_path = directory / "pack.idx"
            file_path.touch()
            file_path.chmod(0o444)
            paseo_updater._remove_tree(directory)
            self.assertFalse(directory.exists())

    def test_missing_task_is_nothing_to_remove(self) -> None:
        """Accept that there is no task."""
        with mock.patch.object(paseo_updater, "_TASK_NAME", "ADF Paseo update that does not exist"):
            paseo_updater._remove_task()


if __name__ == "__main__":
    unittest.main()
