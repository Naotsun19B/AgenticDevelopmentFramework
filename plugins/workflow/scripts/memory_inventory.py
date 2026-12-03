"""List what the agents of the installed harnesses remember, so that it can be moved to a lasting place.

An agent keeps notes across sessions in directories of its own harness. Such a
note is read by that agent on that machine only. This script shows where the
notes are, so that a skill can sort them and move the ones the user approves
into documents every agent reads.

Usage:

    memory_inventory.py
        List the memory directories with the number of Markdown files in
        each. Nothing inside a file is read: a directory may belong to a
        project whose notes the user does not want looked at.

    memory_inventory.py --directory <directory> [--directory <directory> ...]
        List the notes of the named directories: the file, the name, the
        description and the kind from its front matter, the size, the day it
        was last changed, and the other files of the directory that mention
        it. Only directories of the first listing are accepted.

The output is one JSON object in UTF-8. Besides the directories it names the
places of the user's own knowledge in the user data area, which are the same
for every harness.

Where the harnesses keep their notes is not known to this script. It reaches
it through the environment variable the launcher sets. Without that variable
the script says so and exits with 1 instead of guessing.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Final

# Variable in which the launcher lists the memory directories of the installed harnesses, separated
# like the entries of the executable search path.
MEMORY_DIRECTORIES_VARIABLE: Final = "ADF_MEMORY_DIRECTORIES"

# Path part of a listed directory that stands for every directory at that place.
_WILDCARD: Final = "*"

# Environment variable that moves the user data area.
_USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
_USER_DATA_DIRECTORY: Final = ".adf"

# The user's own knowledge, relative to the user data area. The deploy tool hands the rules and the
# index of the lessons to every harness.
_KNOWLEDGE_DIRECTORY: Final = "knowledge"

# Rules that always apply, relative to the knowledge directory.
_RULES_FILE: Final = "rules.md"

# Lessons that are read when one is needed, relative to the knowledge directory.
_LESSONS_DIRECTORY: Final = "lessons"

# Index of the lessons, relative to the lessons directory.
_LESSON_INDEX_FILE: Final = "index.md"

# Suffix of the files a memory directory is searched for.
_NOTE_SUFFIX: Final = ".md"

# Line that opens and closes the front matter of a note.
_FRONT_MATTER_FENCE: Final = "---"

# Front matter key under which a note may nest its kind.
_METADATA_KEY: Final = "metadata"

# Values of a front matter key that announce a text on the following, indented lines.
_BLOCK_INDICATORS: Final = ("|", ">", "|-", ">-", "|+", ">+")

# Exit code when the memory directories are not known.
EXIT_UNKNOWN: Final = 1

# Exit code for a command line this script cannot act on.
EXIT_USAGE: Final = 2


@dataclass(frozen=True)
class MemoryDirectory:
    """One directory in which an agent keeps notes."""

    # The directory.
    path: Path

    # The path parts that stood for a wildcard, joined with slashes. Empty when the harness keeps
    # one directory for everything. Where a harness keeps a directory per project, this names it.
    label: str


def listed_patterns(environment: dict[str, str]) -> list[str] | None:
    """Return the directory patterns the launcher handed over, or None when it handed over nothing."""
    listed_text = environment.get(MEMORY_DIRECTORIES_VARIABLE)
    if listed_text is None:
        return None

    return [pattern for pattern in listed_text.split(os.pathsep) if pattern]


def expand_pattern(pattern: str) -> list[MemoryDirectory]:
    """Return the existing directories a pattern stands for, in the order of their names.

    A pattern that is not an absolute path stands for nothing: where it would
    start is not this script's to guess.
    """
    pattern_path = Path(pattern)
    if not pattern_path.is_absolute():
        return []

    candidates: list[tuple[Path, tuple[str, ...]]] = [(Path(pattern_path.anchor), ())]
    for path_part in pattern_path.parts[1:]:
        next_candidates: list[tuple[Path, tuple[str, ...]]] = []
        for directory, matched_parts in candidates:
            if path_part != _WILDCARD:
                next_candidates.append((directory / path_part, matched_parts))
                continue

            try:
                child_directories = sorted(child for child in directory.iterdir() if child.is_dir())
            except OSError:
                continue

            next_candidates.extend((child, (*matched_parts, child.name)) for child in child_directories)

        candidates = next_candidates

    return [
        MemoryDirectory(path=directory, label="/".join(matched_parts))
        for directory, matched_parts in candidates
        if directory.is_dir()
    ]


def memory_directories(patterns: list[str]) -> list[MemoryDirectory]:
    """Return every existing memory directory, each one once."""
    found_directories: dict[str, MemoryDirectory] = {}
    for pattern in patterns:
        for memory_directory in expand_pattern(pattern):
            found_directories.setdefault(_identity(memory_directory.path), memory_directory)

    return list(found_directories.values())


def note_files(directory: Path) -> list[Path]:
    """Return the Markdown files of a memory directory, at any depth, in the order of their paths."""
    try:
        return sorted(
            file_path
            for file_path in directory.rglob("*")
            if file_path.is_file() and file_path.suffix.lower() == _NOTE_SUFFIX
        )
    except OSError:
        return []


def front_matter_of(text: str) -> dict[str, str] | None:
    """Return the name, the description and the kind a note states about itself, or None without front matter.

    Only what a listing needs is read: plain values, a text on indented
    lines, and the kind where it is nested one level deep. A key that is
    missing is left out.
    """
    text_lines = text.splitlines()
    if not text_lines or text_lines[0].strip() != _FRONT_MATTER_FENCE:
        return None

    try:
        closing_index = next(
            line_index
            for line_index, text_line in enumerate(text_lines[1:], start=1)
            if text_line.strip() == _FRONT_MATTER_FENCE
        )
    except StopIteration:
        return None

    stated_values: dict[str, str] = {}
    parent_key = ""
    block_key = ""
    for text_line in text_lines[1:closing_index]:
        is_nested = text_line[:1] in (" ", "\t")
        if is_nested and block_key:
            stated_values[block_key] = (stated_values[block_key] + " " + text_line.strip()).strip()
            continue

        key, separator, value = text_line.strip().partition(":")
        if not separator or not key:
            continue

        value = value.strip()
        block_key = ""
        if not is_nested:
            parent_key = (key if value == "" else "")

        full_key = (f"{parent_key}.{key}" if is_nested and parent_key else key)
        if value in _BLOCK_INDICATORS:
            block_key = full_key
            stated_values[full_key] = ""
        elif value:
            stated_values[full_key] = _unquoted(value)

    listed_values = {
        "name": stated_values.get("name", ""),
        "description": stated_values.get("description", ""),
        "type": stated_values.get(f"{_METADATA_KEY}.type", stated_values.get("type", "")),
    }
    return {key: value for key, value in listed_values.items() if value}


def describe_directory(memory_directory: MemoryDirectory, is_detailed: bool) -> dict[str, Any]:
    """Return what is listed about one memory directory.

    Without detail this is the number of files, for which no file is opened.
    """
    file_paths = note_files(memory_directory.path)
    description: dict[str, Any] = {
        "directory": memory_directory.path.as_posix(),
        "label": memory_directory.label,
        "fileCount": len(file_paths),
    }
    if not is_detailed:
        return description

    file_texts = {file_path: _read_text(file_path) for file_path in file_paths}
    front_matters = {file_path: front_matter_of(file_text) for file_path, file_text in file_texts.items()}
    other_paths = [file_path for file_path in file_paths if front_matters[file_path] is None]
    notes: list[dict[str, Any]] = []
    for file_path in file_paths:
        front_matter = front_matters[file_path]
        if front_matter is None:
            continue

        file_status = file_path.stat()
        notes.append(
            {
                "file": file_path.relative_to(memory_directory.path).as_posix(),
                **front_matter,
                "bytes": file_status.st_size,
                "modified": date.fromtimestamp(file_status.st_mtime).isoformat(),
                "referencedBy": [
                    other_path.relative_to(memory_directory.path).as_posix()
                    for other_path in other_paths
                    if file_path.name in file_texts[other_path]
                ],
            }
        )

    description["notes"] = notes
    description["otherFiles"] = [
        other_path.relative_to(memory_directory.path).as_posix() for other_path in other_paths
    ]
    return description


def knowledge_places(environment: dict[str, str], user_home: Path) -> dict[str, str]:
    """Return where the user's own knowledge is kept, which is the same for every harness."""
    configured_root = environment.get(_USER_DATA_VARIABLE, "")
    user_data_root = (Path(configured_root) if configured_root else user_home / _USER_DATA_DIRECTORY)
    knowledge_directory = user_data_root / _KNOWLEDGE_DIRECTORY
    lessons_directory = knowledge_directory / _LESSONS_DIRECTORY
    return {
        "directory": knowledge_directory.as_posix(),
        "rulesFile": (knowledge_directory / _RULES_FILE).as_posix(),
        "lessonsDirectory": lessons_directory.as_posix(),
        "lessonIndexFile": (lessons_directory / _LESSON_INDEX_FILE).as_posix(),
    }


def main(arguments: list[str], environment: dict[str, str], user_home: Path) -> int:
    """Print the listing the command line asks for and return the exit code."""
    parser = argparse.ArgumentParser(prog="memory_inventory.py", description="List the notes agents keep.")
    parser.add_argument(
        "--directory",
        action="append",
        default=[],
        help="a memory directory whose notes are listed; may be given more than once",
    )
    parsed_arguments = parser.parse_args(arguments)
    patterns = listed_patterns(environment)
    if patterns is None:
        print(
            f"memory_inventory: {MEMORY_DIRECTORIES_VARIABLE} is not set, so where the agents keep their notes is "
            "not known. Run this script through the launcher of a current deploy.",
            file=sys.stderr,
        )
        return EXIT_UNKNOWN

    known_directories = memory_directories(patterns)
    known_identities = {_identity(memory_directory.path): memory_directory for memory_directory in known_directories}
    unknown_arguments = [
        directory_argument
        for directory_argument in parsed_arguments.directory
        if _identity(Path(directory_argument)) not in known_identities
    ]
    if unknown_arguments:
        print(
            f"memory_inventory: not a memory directory of the first listing: {', '.join(unknown_arguments)}",
            file=sys.stderr,
        )
        return EXIT_USAGE

    if parsed_arguments.directory:
        described_directories = [
            describe_directory(known_identities[_identity(Path(directory_argument))], True)
            for directory_argument in parsed_arguments.directory
        ]
    else:
        described_directories = [
            describe_directory(memory_directory, False) for memory_directory in known_directories
        ]

    listing = {"knowledge": knowledge_places(environment, user_home), "directories": described_directories}
    sys.stdout.buffer.write((json.dumps(listing, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))
    return 0


def _identity(path: Path) -> str:
    """Return a text that is the same for every spelling of one path on this machine."""
    return os.path.normcase(os.path.abspath(path))


def _read_text(file_path: Path) -> str:
    """Return the text of a file, or nothing when it cannot be read as UTF-8."""
    try:
        return file_path.read_bytes().decode("utf-8-sig")
    except (OSError, UnicodeDecodeError):
        return ""


def _unquoted(value: str) -> str:
    """Return a front matter value without the quotes around it."""
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]

    return value


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], dict(os.environ), Path.home()))
