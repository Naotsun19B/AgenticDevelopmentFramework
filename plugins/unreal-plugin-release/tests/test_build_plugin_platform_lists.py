"""Unit tests for build_plugin's pre-build platform list check.

Run with: python -m unittest discover -s tests (from the pack directory)

Fab rejects a plugin whose modules do not each carry PlatformAllowList or PlatformDenyList. Each
case that must pass sits next to the smallest change that must fail, so the check is shown to
fire and not merely to stay quiet.
"""

import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(os.path.join(HERE, "..", "scripts"))
sys.path.insert(0, SCRIPTS)

import build_plugin as B  # noqa: E402


def module(name, **extra):
    entry = {"Name": name, "Type": "Runtime", "LoadingPhase": "Default"}
    entry.update(extra)
    return entry


class PlatformListTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)

    def write_uplugin(self, modules, trailing_comma=False):
        path = os.path.join(self.directory.name, "Test.uplugin")
        text = json.dumps({"FileVersion": 3, "Modules": modules}, indent="\t")
        if trailing_comma:
            # The engine accepts trailing commas; the check must too.
            text = text.replace('"Default"\n', '"Default",\n', 1)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        return path

    def run_check(self, path):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as errors:
            code = B.check_platform_lists(path)
        return code, errors.getvalue()

    def test_every_module_with_an_allow_list_passes(self):
        path = self.write_uplugin([module("A", PlatformAllowList=["Win64"]), module("B", PlatformAllowList=["Win64"])])
        self.assertEqual(B.find_modules_without_platform_list(path), [])
        self.assertEqual(self.run_check(path)[0], 0)

    def test_a_module_without_a_list_is_named_and_stops_the_build(self):
        path = self.write_uplugin([module("A", PlatformAllowList=["Win64"]), module("B")])
        self.assertEqual(B.find_modules_without_platform_list(path), ["B"])
        code, errors = self.run_check(path)
        self.assertEqual(code, B.EXIT_PLATFORM_LIST_MISSING)
        self.assertIn("- B", errors)
        self.assertNotIn("- A", errors)

    def test_a_deny_list_counts_as_a_platform_list(self):
        path = self.write_uplugin([module("A", PlatformDenyList=["Android"])])
        self.assertEqual(self.run_check(path)[0], 0)

    def test_an_empty_allow_list_still_counts_as_present(self):
        # Presence is what Fab checks; an empty list is the author's explicit choice.
        path = self.write_uplugin([module("A", PlatformAllowList=[])])
        self.assertEqual(B.find_modules_without_platform_list(path), [])

    def test_trailing_commas_are_accepted(self):
        path = self.write_uplugin([module("A")], trailing_comma=True)
        self.assertEqual(B.find_modules_without_platform_list(path), ["A"])

    def test_an_unreadable_descriptor_is_exit_2_not_a_pass(self):
        path = os.path.join(self.directory.name, "Broken.uplugin")
        with open(path, "w", encoding="utf-8") as handle:
            handle.write("{ not json")
        self.assertEqual(self.run_check(path)[0], 2)

    def test_the_exit_code_is_outside_automation_tools_and_the_import_checks(self):
        self.assertNotIn(B.EXIT_PLATFORM_LIST_MISSING, (0, 2, B.EXIT_IMPORT_VIOLATIONS, B.EXIT_IMPORT_UNDETERMINABLE))
        self.assertFalse(0 <= B.EXIT_PLATFORM_LIST_MISSING <= 57)


if __name__ == "__main__":
    unittest.main()
