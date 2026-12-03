"""Tests of reading which repositories the sync keeps from the person's settings."""

from __future__ import annotations

import json
import unittest
from pathlib import Path
from typing import Any, Final

# Puts the pack's scripts on the import path, so it is imported before them.
from autosync_fixtures import BYTES_PER_MEGABYTE, IsolatedTestCase

import sync_settings

# Largest newly added file an entry commits when it does not say, in bytes.
_DEFAULT_MAXIMUM_FILE_BYTES: Final = sync_settings.DEFAULT_MAXIMUM_FILE_MEGABYTES * BYTES_PER_MEGABYTE


class ParseTargetsTests(IsolatedTestCase):
    """Which entries of a settings text become targets, and with which values."""

    def setUp(self) -> None:
        """Pick an absolute repository path inside the scratch folder."""
        super().setUp()

        # Absolute path the entries of these tests name.
        self.repository_path = self.scratch_directory / "dotdir"

    def _parse_entries(self, *entries: Any) -> list[sync_settings.SyncTarget]:
        """Return the targets of a settings text with the given entries."""
        return sync_settings.parse_targets(json.dumps({"repositories": list(entries)}))

    def _parse_one(self, **entry_fields: Any) -> sync_settings.SyncTarget:
        """Return the one target of an entry for the repository path with the given fields added."""
        targets = self._parse_entries({"path": str(self.repository_path), **entry_fields})
        self.assertEqual(len(targets), 1)
        return targets[0]

    def test_missing_broken_or_misshapen_text_names_nothing(self) -> None:
        """No text, text that is not JSON, and JSON of another shape give no target."""
        for settings_text in (
            None,
            "",
            "not json",
            "[]",
            "null",
            json.dumps({}),
            json.dumps({"repositories": {}}),
            json.dumps({"repositories": "dotdir"}),
        ):
            with self.subTest(settings_text=settings_text):
                self.assertEqual(sync_settings.parse_targets(settings_text), [])

    def test_unusable_entries_are_left_out(self) -> None:
        """Entries that are switched off, name no path, or name a relative path are left out."""
        for entry in (
            1,
            "dotdir",
            None,
            [str(self.repository_path)],
            {"path": str(self.repository_path), "enabled": False},
            {"path": str(self.repository_path), "enabled": "true"},
            {},
            {"path": ""},
            {"path": "   "},
            {"path": 1},
            {"path": None},
            {"path": "dotdir"},
            {"path": "nested/dotdir"},
        ):
            with self.subTest(entry=entry):
                self.assertEqual(self._parse_entries(entry), [])

    def test_unusable_entry_does_not_stop_the_others(self) -> None:
        """A usable entry after an unusable one is still read."""
        targets = self._parse_entries({"path": "relative"}, {"path": str(self.repository_path), "enabled": True})

        self.assertEqual([target.path for target in targets], [self.repository_path])

    def test_entry_with_only_a_path_gets_the_defaults(self) -> None:
        """An entry that only names a path is committed, not pushed, with the folder's name in the message."""
        sync_target = self._parse_one()

        self.assertEqual(sync_target.path, self.repository_path)
        self.assertFalse(sync_target.is_pushed)
        self.assertEqual(sync_target.message, "Auto-sync dotdir")
        self.assertEqual(sync_target.maximum_file_bytes, _DEFAULT_MAXIMUM_FILE_BYTES)

    def test_push_is_on_only_when_true(self) -> None:
        """Only the JSON value true switches pushing on."""
        self.assertTrue(self._parse_one(push=True).is_pushed)
        for push_value in (False, "true", 1, None):
            with self.subTest(push_value=push_value):
                self.assertFalse(self._parse_one(push=push_value).is_pushed)

    def test_message_out_of_range_falls_back_to_the_default(self) -> None:
        """An empty, blank, too long, or non-text message is replaced by the default."""
        for message in ("", "   ", "m" * 201, 5, None):
            with self.subTest(message=message):
                self.assertEqual(self._parse_one(message=message).message, "Auto-sync dotdir")

    def test_usable_message_is_kept_on_one_line(self) -> None:
        """A usable message is kept, with its runs of white space made single spaces."""
        self.assertEqual(self._parse_one(message="Save  the\n settings").message, "Save the settings")
        self.assertEqual(self._parse_one(message="m" * 200).message, "m" * 200)

    def test_file_limit_out_of_range_falls_back_to_the_default(self) -> None:
        """A limit below 1, above 95, or not a whole number is replaced by the default."""
        for megabytes in (0, 96, -1, 10.5, "10", True, None):
            with self.subTest(megabytes=megabytes):
                self.assertEqual(
                    self._parse_one(maxFileMegabytes=megabytes).maximum_file_bytes,
                    _DEFAULT_MAXIMUM_FILE_BYTES,
                )

    def test_file_limit_in_range_is_kept_in_bytes(self) -> None:
        """A limit from 1 to 95 megabytes is kept, converted to bytes."""
        for megabytes in (1, 20, 95):
            with self.subTest(megabytes=megabytes):
                self.assertEqual(
                    self._parse_one(maxFileMegabytes=megabytes).maximum_file_bytes,
                    megabytes * BYTES_PER_MEGABYTE,
                )

    def test_home_directory_is_expanded(self) -> None:
        """A path that starts with the home directory's sign is made absolute below the home directory."""
        targets = self._parse_entries({"path": "~/dotdir"})

        self.assertEqual([target.path for target in targets], [Path(self.home_directory) / "dotdir"])


class ConfiguredTargetsTests(IsolatedTestCase):
    """Where the settings are read from."""

    def test_settings_are_read_from_the_user_data_area(self) -> None:
        """The settings file below the user data area names the targets."""
        repository_path = self.scratch_directory / "dotdir"
        self.write_settings([{"path": str(repository_path), "push": True}])

        targets = sync_settings.configured_targets()

        self.assertEqual([(target.path, target.is_pushed) for target in targets], [(repository_path, True)])

    def test_missing_settings_name_nothing(self) -> None:
        """A user data area without the settings file names no target."""
        self.assertEqual(sync_settings.configured_targets(), [])


if __name__ == "__main__":
    unittest.main()
