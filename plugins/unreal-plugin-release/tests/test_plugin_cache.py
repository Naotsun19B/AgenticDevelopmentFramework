"""Unit tests for plugin_cache pure helpers.

Run with: python -m unittest discover -s tests (from the pack directory)
"""

import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "scripts")))

import plugin_cache  # noqa: E402
import zip_up_plugin  # noqa: E402


class ParseNumericVersionTests(unittest.TestCase):
    def test_standard_versions(self):
        self.assertEqual(plugin_cache.parse_numeric_version("5.4"), (5, 4))
        self.assertEqual(plugin_cache.parse_numeric_version("4.27"), (4, 27))
        self.assertEqual(plugin_cache.parse_numeric_version("5.10"), (5, 10))

    def test_non_numeric_returns_none(self):
        self.assertIsNone(plugin_cache.parse_numeric_version("Github"))
        self.assertIsNone(plugin_cache.parse_numeric_version("5"))
        self.assertIsNone(plugin_cache.parse_numeric_version("5.4.1"))
        self.assertIsNone(plugin_cache.parse_numeric_version(""))
        self.assertIsNone(plugin_cache.parse_numeric_version(None))
        self.assertIsNone(plugin_cache.parse_numeric_version("5.x"))


class SortVersionsTests(unittest.TestCase):
    def test_semver_order(self):
        self.assertEqual(
            plugin_cache._sort_versions(["5.10", "5.4", "5.5", "4.27"]),
            ["4.27", "5.4", "5.5", "5.10"],
        )

    def test_dedupes(self):
        self.assertEqual(
            plugin_cache._sort_versions(["5.4", "5.4", "5.5"]),
            ["5.4", "5.5"],
        )

    def test_non_numeric_sorted_last(self):
        self.assertEqual(
            plugin_cache._sort_versions(["Github", "5.4", "5.10"]),
            ["5.4", "5.10", "Github"],
        )


class NormalizeUpluginPathTests(unittest.TestCase):
    def test_relative_under_project_root(self):
        with tempfile.TemporaryDirectory() as project_root:
            plugins_dir = os.path.join(project_root, "Plugins", "Foo")
            os.makedirs(plugins_dir)
            uplugin = os.path.join(plugins_dir, "Foo.uplugin")
            self.assertEqual(
                plugin_cache.normalize_uplugin_path(project_root, uplugin),
                "Plugins/Foo/Foo.uplugin",
            )

    def test_outside_project_root_returns_absolute(self):
        with tempfile.TemporaryDirectory() as project_root, tempfile.TemporaryDirectory() as elsewhere:
            uplugin = os.path.join(elsewhere, "Foo.uplugin")
            result = plugin_cache.normalize_uplugin_path(project_root, uplugin)
            # Either an absolute path or starts with "..".
            self.assertTrue(os.path.isabs(result) or result.startswith(".."))


class InspectUpluginTests(unittest.TestCase):
    def _write_uplugin(self, project_root, data, plugin_name="Foo"):
        plugin_dir = os.path.join(project_root, "Plugins", plugin_name)
        os.makedirs(plugin_dir, exist_ok=True)
        uplugin = os.path.join(plugin_dir, f"{plugin_name}.uplugin")
        with open(uplugin, "w", encoding="utf-8") as f:
            json.dump(data, f)
        return uplugin

    def test_friendly_name_match_flag(self):
        with tempfile.TemporaryDirectory() as project_root:
            uplugin = self._write_uplugin(
                project_root,
                {"FriendlyName": "Foo", "VersionName": "1.0", "Modules": []},
            )
            info = plugin_cache.inspect_uplugin(uplugin)
            self.assertTrue(info["friendly_name_matches_plugin_name"])

    def test_friendly_name_mismatch_flag(self):
        with tempfile.TemporaryDirectory() as project_root:
            uplugin = self._write_uplugin(
                project_root,
                {"FriendlyName": "My Foo Plugin", "VersionName": "1.0", "Modules": []},
            )
            info = plugin_cache.inspect_uplugin(uplugin)
            self.assertFalse(info["friendly_name_matches_plugin_name"])

    def test_editor_module_with_allow_list(self):
        with tempfile.TemporaryDirectory() as project_root:
            uplugin = self._write_uplugin(
                project_root,
                {
                    "Modules": [
                        {"Name": "Foo", "Type": "Editor", "PlatformAllowList": ["Win64", "Linux"]}
                    ]
                },
            )
            info = plugin_cache.inspect_uplugin(uplugin)
            self.assertEqual(info["host_platforms"], ["Linux", "Win64"])
            self.assertEqual(info["target_platforms"], [])
            self.assertFalse(info["any_platform_unrestricted"])
            self.assertTrue(info["has_editor_module"])

    def test_module_without_allow_list_marks_unrestricted(self):
        with tempfile.TemporaryDirectory() as project_root:
            uplugin = self._write_uplugin(
                project_root,
                {"Modules": [{"Name": "Foo", "Type": "Runtime"}]},
            )
            info = plugin_cache.inspect_uplugin(uplugin)
            self.assertTrue(info["any_platform_unrestricted"])


class ZipPathTests(unittest.TestCase):
    def test_default_layout(self):
        zip_path = zip_up_plugin.compute_zip_path(
            packaged_dir="/work/Foo/PackagedPlugins",
            destination_dir_name="Foo",
            plugin_display_name="Foo",
            version_name="1.0",
            engine_version="5.4",
            zip_options={"append_engine_version_to_zip_file_name": True},
        )
        self.assertTrue(zip_path.endswith("/PackagedPlugins/Foo_5.4/Foo1.0-UE5.4.zip"))

    def test_single_folder_changes_filename_separator(self):
        zip_path = zip_up_plugin.compute_zip_path(
            packaged_dir="/work/Foo/PackagedPlugins",
            destination_dir_name="Foo",
            plugin_display_name="My Foo",
            version_name="1.0",
            engine_version="5.4",
            zip_options={
                "output_all_zip_files_to_single_folder": True,
                "append_engine_version_to_zip_file_name": True,
            },
        )
        # In single-folder mode the filename uses destination_dir_name with `_` separator.
        self.assertTrue(zip_path.endswith("/PackagedPlugins/Foo_5.4/Foo_1.0-UE5.4.zip"))

    def test_no_engine_suffix(self):
        zip_path = zip_up_plugin.compute_zip_path(
            packaged_dir="/work/Foo/PackagedPlugins",
            destination_dir_name="Foo",
            plugin_display_name="Foo",
            version_name="1.0",
            engine_version="5.4",
            zip_options={"append_engine_version_to_zip_file_name": False},
        )
        # Folder still has engine version, filename does not.
        self.assertTrue(zip_path.endswith("/PackagedPlugins/Foo_5.4/Foo1.0.zip"))


if __name__ == "__main__":
    unittest.main()
