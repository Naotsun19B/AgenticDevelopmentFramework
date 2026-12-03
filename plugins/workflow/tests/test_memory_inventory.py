"""Tests of the memory inventory script. They run without any harness.

Run from the repository root:

    python -m unittest discover -s plugins/workflow/tests
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from typing import Any, Final

# Directory of the pack's scripts, beside this tests directory.
SCRIPTS_DIRECTORY: Final = Path(__file__).resolve().parent.parent / "scripts"

sys.path.insert(0, str(SCRIPTS_DIRECTORY))

import memory_inventory  # noqa: E402

# A note as an agent writes it, with its kind nested one level deep.
_NESTED_NOTE: Final = (
    "---\n"
    "name: build-order\n"
    "description: Build the tools before the game: the order matters\n"
    "metadata:\n"
    "  node_type: memory\n"
    "  type: feedback\n"
    "---\n"
    "\n"
    "Build the tools first.\n"
)

# A note with its kind at the top level and a description on indented lines.
_FLAT_NOTE: Final = (
    "---\n"
    'name: "reply-length"\n'
    "description: |\n"
    "  Keep replies short.\n"
    "  Ask before long ones.\n"
    "type: user\n"
    "---\n"
    "\n"
    "Short replies.\n"
)

# An index that links to one of the notes.
_INDEX_TEXT: Final = "- [Build order](build-order.md) - tools first\n"


class _OutputBytes(io.TextIOWrapper):
    """A stand-in for standard output that keeps the bytes written to it."""

    def __init__(self) -> None:
        """Wrap a buffer the way the interpreter wraps the real standard output."""
        super().__init__(io.BytesIO(), encoding="utf-8")

    def written_text(self) -> str:
        """Return what was written, decoded as UTF-8."""
        self.flush()
        buffer = self.buffer
        assert isinstance(buffer, io.BytesIO)
        return buffer.getvalue().decode("utf-8")


class MemoryInventoryTestCase(unittest.TestCase):
    """Base class that provides memory directories of two harnesses below a temporary home."""

    def setUp(self) -> None:
        """Create a harness with a directory per project and a harness with one directory."""
        temporary_directory = tempfile.TemporaryDirectory()
        self.addCleanup(temporary_directory.cleanup)

        # Directory that stands in for the user home.
        self.home = Path(temporary_directory.name).resolve()

        # Memory directory of the first project of the first harness.
        self.first_directory = self.home / "first/projects/alpha/memory"

        # Memory directory of the second project of the first harness.
        self.second_directory = self.home / "first/projects/beta/memory"

        # The one memory directory of the second harness, which is empty.
        self.shared_directory = self.home / "second/memories"

        for directory in (self.first_directory, self.second_directory, self.shared_directory):
            directory.mkdir(parents=True)

        # A project of the first harness that keeps no notes.
        (self.home / "first/projects/gamma").mkdir()

        (self.first_directory / "build-order.md").write_text(_NESTED_NOTE, encoding="utf-8", newline="\n")
        (self.first_directory / "reply-length.md").write_text(_FLAT_NOTE, encoding="utf-8", newline="\n")
        (self.first_directory / "MEMORY.md").write_text(_INDEX_TEXT, encoding="utf-8", newline="\n")
        (self.second_directory / "secret.md").write_text(_NESTED_NOTE, encoding="utf-8", newline="\n")

        # What the launcher hands to the script.
        self.environment = {
            memory_inventory.MEMORY_DIRECTORIES_VARIABLE: os.pathsep.join(
                (
                    (self.home / "first/projects").as_posix() + "/*/memory",
                    self.shared_directory.as_posix(),
                    (self.home / "absent").as_posix(),
                )
            ),
        }

    def run_script(self, *arguments: str) -> tuple[int, Any, str]:
        """Run the script and return its exit code, its parsed output and what it wrote as an error."""
        output = _OutputBytes()
        error_output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(error_output):
            exit_code = memory_inventory.main(list(arguments), self.environment, self.home)

        output_text = output.written_text()
        return (exit_code, (json.loads(output_text) if output_text else None), error_output.getvalue())


class CountTests(MemoryInventoryTestCase):
    """The listing that opens no file."""

    def test_every_existing_directory_is_counted(self) -> None:
        """A directory per project is named by its project, and a missing directory is left out."""
        exit_code, listing, _error_text = self.run_script()
        self.assertEqual(exit_code, 0)
        self.assertEqual(
            listing["directories"],
            [
                {"directory": self.first_directory.as_posix(), "label": "alpha", "fileCount": 3},
                {"directory": self.second_directory.as_posix(), "label": "beta", "fileCount": 1},
                {"directory": self.shared_directory.as_posix(), "label": "", "fileCount": 0},
            ],
        )

    def test_counting_reads_nothing(self) -> None:
        """A file that cannot be read as text is counted like any other."""
        (self.second_directory / "broken.md").write_bytes(b"\xff\xfe\x00")
        _exit_code, listing, _error_text = self.run_script()
        self.assertEqual(listing["directories"][1]["fileCount"], 2)

    def test_knowledge_places_follow_the_user_data_area(self) -> None:
        """The places of the user's knowledge lie below the home, or where the variable points."""
        _exit_code, listing, _error_text = self.run_script()
        self.assertEqual(
            listing["knowledge"],
            {
                "directory": (self.home / ".adf/knowledge").as_posix(),
                "rulesFile": (self.home / ".adf/knowledge/rules.md").as_posix(),
                "lessonsDirectory": (self.home / ".adf/knowledge/lessons").as_posix(),
                "lessonIndexFile": (self.home / ".adf/knowledge/lessons/index.md").as_posix(),
            },
        )
        self.environment["ADF_HOME"] = str(self.home / "moved")
        _exit_code, listing, _error_text = self.run_script()
        self.assertEqual(listing["knowledge"]["rulesFile"], (self.home / "moved/knowledge/rules.md").as_posix())

    def test_unknown_places_are_not_guessed(self) -> None:
        """Without the variable of the launcher the script says so and lists nothing."""
        self.environment = {}
        exit_code, listing, error_text = self.run_script()
        self.assertEqual((exit_code, listing), (memory_inventory.EXIT_UNKNOWN, None))
        self.assertIn("is not set", error_text)

    def test_harnesses_without_memory_give_an_empty_listing(self) -> None:
        """A variable that is set but empty is an answer: there is nothing to list."""
        self.environment = {memory_inventory.MEMORY_DIRECTORIES_VARIABLE: ""}
        exit_code, listing, _error_text = self.run_script()
        self.assertEqual((exit_code, listing["directories"]), (0, []))

    def test_pattern_that_is_not_absolute_stands_for_nothing(self) -> None:
        """Where a relative pattern would start is not guessed."""
        self.assertEqual(memory_inventory.expand_pattern("first/projects/*/memory"), [])


class DetailTests(MemoryInventoryTestCase):
    """The listing of the notes of the directories the user named."""

    def test_notes_are_listed_with_what_they_state_about_themselves(self) -> None:
        """The front matter is read in both shapes, and the index is told apart from the notes."""
        exit_code, listing, _error_text = self.run_script("--directory", str(self.first_directory))
        self.assertEqual(exit_code, 0)
        self.assertEqual(len(listing["directories"]), 1)
        described_directory = listing["directories"][0]
        self.assertEqual(described_directory["otherFiles"], ["MEMORY.md"])
        notes = {note["file"]: note for note in described_directory["notes"]}
        self.assertEqual(sorted(notes), ["build-order.md", "reply-length.md"])
        self.assertEqual(notes["build-order.md"]["name"], "build-order")
        self.assertEqual(
            notes["build-order.md"]["description"],
            "Build the tools before the game: the order matters",
        )
        self.assertEqual(notes["build-order.md"]["type"], "feedback")
        self.assertEqual(notes["build-order.md"]["referencedBy"], ["MEMORY.md"])
        self.assertEqual(notes["build-order.md"]["bytes"], len(_NESTED_NOTE.encode("utf-8")))
        self.assertRegex(notes["build-order.md"]["modified"], r"^\d{4}-\d{2}-\d{2}$")
        self.assertEqual(notes["reply-length.md"]["name"], "reply-length")
        self.assertEqual(notes["reply-length.md"]["description"], "Keep replies short. Ask before long ones.")
        self.assertEqual(notes["reply-length.md"]["type"], "user")
        self.assertEqual(notes["reply-length.md"]["referencedBy"], [])

    def test_only_the_named_directories_are_opened(self) -> None:
        """The notes of a directory that was not named do not appear."""
        _exit_code, listing, _error_text = self.run_script("--directory", str(self.first_directory))
        self.assertNotIn("secret.md", json.dumps(listing))

    def test_directory_outside_the_listing_is_refused(self) -> None:
        """A path that is not a memory directory is never read, whatever it holds."""
        outside_directory = self.home / "elsewhere"
        outside_directory.mkdir()
        (outside_directory / "note.md").write_text(_NESTED_NOTE, encoding="utf-8")
        exit_code, listing, error_text = self.run_script("--directory", str(outside_directory))
        self.assertEqual((exit_code, listing), (memory_inventory.EXIT_USAGE, None))
        self.assertIn("not a memory directory", error_text)

    def test_file_that_is_not_text_is_listed_among_the_other_files(self) -> None:
        """A file whose front matter cannot be read is not taken for a note."""
        (self.first_directory / "broken.md").write_bytes(b"\xff\xfe\x00")
        _exit_code, listing, _error_text = self.run_script("--directory", str(self.first_directory))
        # The order of names that differ in case depends on the platform.
        self.assertCountEqual(listing["directories"][0]["otherFiles"], ["MEMORY.md", "broken.md"])


class FrontMatterTests(unittest.TestCase):
    """What is taken from the head of a note."""

    def test_text_without_front_matter_is_not_a_note(self) -> None:
        """An index, and a head that never closes, state nothing."""
        self.assertIsNone(memory_inventory.front_matter_of(_INDEX_TEXT))
        self.assertIsNone(memory_inventory.front_matter_of("---\nname: open\n"))
        self.assertIsNone(memory_inventory.front_matter_of(""))

    def test_missing_keys_are_left_out(self) -> None:
        """A note that states only its name is listed with its name."""
        self.assertEqual(memory_inventory.front_matter_of("---\nname: only\n---\n"), {"name": "only"})

    def test_nested_kind_wins_over_a_kind_of_another_parent(self) -> None:
        """A key of the same name below another parent is not taken for the kind of the note."""
        note_text = "---\nname: one\nsource:\n  type: chat\nmetadata:\n  type: project\n---\n"
        self.assertEqual(memory_inventory.front_matter_of(note_text), {"name": "one", "type": "project"})


if __name__ == "__main__":
    unittest.main()
