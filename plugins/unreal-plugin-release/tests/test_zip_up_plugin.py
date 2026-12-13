"""Unit tests for the .uplugin merge in zip_up_plugin.

Run with: python -m unittest discover -s tests (from the pack directory)
"""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts")))

import zip_up_plugin  # noqa: E402


def _source_descriptor() -> dict:
    """Return a source descriptor shaped like a plugin that references optional plugins."""
    return {
        "FileVersion": 3,
        "VersionName": "1.0.0",
        "IsBetaVersion": False,
        "Installed": False,
        "Modules": [
            {"Name": "CoreModule", "Type": "Runtime", "LoadingPhase": "Default", "PlatformAllowList": ["Win64"]},
        ],
        "Plugins": [
            {"Name": "PythonScriptPlugin", "Enabled": True, "Optional": True},
            {"Name": "EditorScriptingUtilities", "Enabled": True},
        ],
    }


def _built_descriptor() -> dict:
    """Return the descriptor UAT writes for the source above: Optional and IsBetaVersion dropped."""
    return {
        "FileVersion": 3,
        "VersionName": "1.0.0",
        "EngineVersion": "5.9.0",
        "Installed": True,
        "Modules": [
            {"Name": "CoreModule", "Type": "Runtime", "LoadingPhase": "Default"},
        ],
        "Plugins": [
            {"Name": "PythonScriptPlugin", "Enabled": True},
            {"Name": "EditorScriptingUtilities", "Enabled": True},
        ],
    }


class MergeUpluginDescriptorsTests(unittest.TestCase):
    """Merging the source descriptor into the UAT-built one."""

    def test_restores_fields_dropped_inside_named_entries(self) -> None:
        """Fields UAT drops inside Plugins and Modules entries come back."""

        built = _built_descriptor()
        restored_count = zip_up_plugin.merge_uplugin_descriptors(_source_descriptor(), built)

        plugins_by_name = {entry["Name"]: entry for entry in built["Plugins"]}
        self.assertTrue(plugins_by_name["PythonScriptPlugin"]["Optional"])
        self.assertNotIn("Optional", plugins_by_name["EditorScriptingUtilities"])
        self.assertEqual(built["Modules"][0]["PlatformAllowList"], ["Win64"])
        self.assertFalse(built["IsBetaVersion"])
        # IsBetaVersion, Optional and PlatformAllowList.
        self.assertEqual(restored_count, 3)

    def test_keeps_values_written_by_uat(self) -> None:
        """Values UAT wrote are not overwritten by the source."""

        built = _built_descriptor()
        zip_up_plugin.merge_uplugin_descriptors(_source_descriptor(), built)

        self.assertTrue(built["Installed"])
        self.assertEqual(built["EngineVersion"], "5.9.0")

    def test_ignores_entries_missing_from_the_built_descriptor(self) -> None:
        """Source entries absent from the built file are not added."""

        source = _source_descriptor()
        source["Plugins"].append({"Name": "RemovedByUat", "Enabled": True, "Optional": True})
        built = _built_descriptor()
        zip_up_plugin.merge_uplugin_descriptors(source, built)

        self.assertEqual([entry["Name"] for entry in built["Plugins"]], ["PythonScriptPlugin", "EditorScriptingUtilities"])


class CopyUpluginPropertiesTests(unittest.TestCase):
    """Reading, merging and writing the descriptor files on disk."""

    def test_reads_a_source_descriptor_saved_with_a_bom(self) -> None:
        """A source file starting with a UTF-8 BOM is merged and written back without one."""

        with tempfile.TemporaryDirectory() as temporary_directory:
            source_directory = os.path.join(temporary_directory, "Source")
            built_directory = os.path.join(temporary_directory, "Built")
            os.makedirs(source_directory)
            os.makedirs(built_directory)
            source_path = os.path.join(source_directory, "Sample.uplugin")
            built_path = os.path.join(built_directory, "Sample.uplugin")
            with open(source_path, "w", encoding="utf-8-sig") as file:
                json.dump(_source_descriptor(), file)
            with open(built_path, "w", encoding="utf-8-sig") as file:
                json.dump(_built_descriptor(), file)

            is_merged = zip_up_plugin.copy_uplugin_properties(source_path, built_directory)

            self.assertTrue(is_merged)
            with open(built_path, encoding="utf-8") as file:
                merged_text = file.read()
            self.assertFalse(merged_text.startswith("﻿"))
            merged = json.loads(merged_text)
            self.assertTrue(merged["Plugins"][0]["Optional"])

    def test_returns_false_for_a_broken_source_descriptor(self) -> None:
        """An unreadable source descriptor reports failure instead of merging nothing."""

        with tempfile.TemporaryDirectory() as temporary_directory:
            source_directory = os.path.join(temporary_directory, "Source")
            built_directory = os.path.join(temporary_directory, "Built")
            os.makedirs(source_directory)
            os.makedirs(built_directory)
            source_path = os.path.join(source_directory, "Sample.uplugin")
            with open(source_path, "w", encoding="utf-8") as file:
                file.write("{ not json")
            with open(os.path.join(built_directory, "Sample.uplugin"), "w", encoding="utf-8") as file:
                json.dump(_built_descriptor(), file)

            self.assertFalse(zip_up_plugin.copy_uplugin_properties(source_path, built_directory))


if __name__ == "__main__":
    unittest.main()
