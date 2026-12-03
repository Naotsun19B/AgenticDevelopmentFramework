"""Unit tests for the Fab-requirement checks around packaging: the copyright notice check in
build_plugin and the Python cache removal in zip_up_plugin.

Run with: python -m unittest discover -s tests (from the pack directory)

Each passing case sits next to the smallest change that must fail, so the check is shown to fire.
"""

import io
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPTS = os.path.abspath(os.path.join(HERE, "..", "scripts"))
sys.path.insert(0, SCRIPTS)

import build_plugin as B  # noqa: E402
import zip_up_plugin as Z  # noqa: E402


def write(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


class CopyrightTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.plugin = self.directory.name
        self.uplugin = os.path.join(self.plugin, "Test.uplugin")
        write(self.uplugin, "{}")
        self.source = os.path.join(self.plugin, "Source")

    def run_check(self, holder=None):
        with redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()) as errors:
            code = B.check_copyright_notices(self.uplugin, holder)
        return code, errors.getvalue()

    def test_every_file_with_a_notice_passes(self):
        write(os.path.join(self.source, "M", "A.h"), "// Copyright 2026 Someone. All Rights Reserved.\n#pragma once\n")
        write(os.path.join(self.source, "M", "A.cpp"), "\n// Copyright 2026 Someone. All Rights Reserved.\n")
        write(os.path.join(self.source, "M", "M.Build.cs"), "// Copyright 2026 Someone. All Rights Reserved.\n")
        self.assertEqual(self.run_check()[0], 0)

    def test_a_file_without_a_notice_is_named(self):
        write(os.path.join(self.source, "M", "A.h"), "// Copyright 2026 Someone. All Rights Reserved.\n")
        write(os.path.join(self.source, "M", "B.cpp"), "#include \"B.h\"\n")
        code, errors = self.run_check()
        self.assertEqual(code, B.EXIT_COPYRIGHT_MISSING)
        self.assertIn("M/B.cpp", errors)
        self.assertNotIn("M/A.h", errors)

    def test_epics_generated_notice_does_not_count(self):
        write(os.path.join(self.source, "M", "A.h"), "// Copyright Epic Games, Inc. All Rights Reserved.\n")
        self.assertEqual(self.run_check()[0], B.EXIT_COPYRIGHT_MISSING)

    def test_the_holder_must_be_named_when_set(self):
        # The case that reached a submission: a notice with a year but the wrong name.
        write(os.path.join(self.source, "M", "A.cpp"), "// Copyright 2026 Unreal Projects. All Rights Reserved.\n")
        self.assertEqual(self.run_check()[0], 0)
        self.assertEqual(self.run_check(holder="Naotsun")[0], B.EXIT_COPYRIGHT_MISSING)
        write(os.path.join(self.source, "M", "A.cpp"), "// Copyright 2026 Naotsun. All Rights Reserved.\n")
        self.assertEqual(self.run_check(holder="Naotsun")[0], 0)

    def test_non_source_files_and_intermediate_are_ignored(self):
        write(os.path.join(self.source, "M", "A.h"), "// Copyright 2026 Someone.\n")
        write(os.path.join(self.source, "M", "notes.py"), "print('no notice')\n")
        write(os.path.join(self.source, "M", "Intermediate", "Gen.cpp"), "// generated\n")
        self.assertEqual(self.run_check()[0], 0)

    def test_an_empty_source_tree_is_not_a_pass(self):
        os.makedirs(self.source)
        self.assertEqual(self.run_check()[0], 2)


class PythonCacheTests(unittest.TestCase):
    def test_caches_are_removed_and_counted_and_scripts_kept(self):
        with tempfile.TemporaryDirectory() as stage:
            write(os.path.join(stage, "Source", "M", "Content", "Python", "ext.py"), "x = 1\n")
            write(os.path.join(stage, "Source", "M", "Content", "Python", "__pycache__", "ext.cpython-311.pyc"), "")
            write(os.path.join(stage, "Source", "M", "loose.pyc"), "")
            removed = Z.remove_python_caches(stage)
            self.assertEqual(removed, 2)
            self.assertTrue(os.path.exists(os.path.join(stage, "Source", "M", "Content", "Python", "ext.py")))
            self.assertFalse(os.path.exists(os.path.join(stage, "Source", "M", "Content", "Python", "__pycache__")))
            self.assertFalse(os.path.exists(os.path.join(stage, "Source", "M", "loose.pyc")))
            self.assertEqual(Z.remove_python_caches(stage), 0)


if __name__ == "__main__":
    unittest.main()
