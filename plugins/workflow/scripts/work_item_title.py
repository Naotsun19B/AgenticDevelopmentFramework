"""Decide the title of a session from the arguments of a workflow skill.

A session started with the `decide` skill on a D number, or the `implement`
skill on a feature, is about that one backlog item or decision, but the name a
harness or a development environment gives it by default is the head of the
first message, which reads alike for every session. This script takes the
B-### or D-### from the skill arguments (feature names carry their B number as
a prefix) and answers it as the title. Several items handled together
(`B-078 / B-082`) keep all their numbers. A feature without such a number is
named after its feature directory, and only when that directory exists, so
free-text requirements never become a title.

The caller recognises the skill invocation, whose notation differs between
harnesses, and passes only the skill name and the text after it. Showing the
title (a session title, an agent name) is the caller's job too.

Usage:

    python work_item_title.py --skill=<skill name> [--cwd=<session directory>] [--arguments=<text>]

It prints one JSON object, `{"title": "<title>"}`, or `{"title": null}` when the
arguments name no item, and exits with 0.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path
from typing import Final

from workflow_paths import BACKLOG_PREFIX, backlog_identifiers, workflow_path

# Skills whose arguments name one work item or one feature. Skills that take free
# text (plan-work-order) or no item at all (init, status) are left out.
TITLED_SKILLS: Final = frozenset({
    "decide",
    "discuss-draft",
    "draft-spec",
    "finalize-draft",
    "implement",
    "make-report",
    "plan-checks",
    "plan-tasks",
    "quick-fix",
    "sync-understanding",
    "test",
})

# B-### or D-### standing alone or at the head of a feature name (B-015-Name).
ITEM_ID_PATTERN: Final = re.compile(r"(?<![A-Za-z0-9])(?P<item_id>[BDbd]-\d+)(?![0-9])")

# A further item right after the previous one, separated by a slash, comma, ampersand,
# plus sign or only whitespace (`B-078 / B-082`, `B-078, B-082`, `B-078 B-082`).
NEXT_ITEM_ID_PATTERN: Final = re.compile(r"\s*[/,、&+]?\s*(?P<item_id>[BDbd]-\d+)(?![0-9A-Za-z])")

# Text placed between item numbers in a title.
ITEM_ID_SEPARATOR: Final = " / "

# A feature directory written as a path anywhere in the arguments.
FEATURE_PATH_PATTERN: Final = re.compile(r"(?:\.ai-work|\.agents[\\/]+workflow)[\\/]+[Ff]eatures[\\/]+(?P<feature_name>[^\\/\s\"']+)")

# Characters allowed in a feature name used as a title. A title is passed on to
# command lines and shown in narrow places, so it stays short and plain.
SAFE_NAME_PATTERN: Final = re.compile(r"^[A-Za-z0-9._-]{1,80}$")

# A whole title: safe names joined by the item separator, at most 80 characters.
SAFE_TITLE_PATTERN: Final = re.compile(r"^(?=.{1,80}$)[A-Za-z0-9._-]+(?: / [A-Za-z0-9._-]+)*$")

# Quotes a user may put around a path argument.
QUOTE_CHARACTERS: Final = "\"'"


def find_item_ids(arguments: str) -> str | None:
    """Return the first B-### or D-### in the arguments, with any that directly follow it.

    Only numbers in an unbroken run are taken, so a number mentioned later in a
    free-text requirement does not join the title.
    """
    first_match = ITEM_ID_PATTERN.search(arguments)
    if not first_match:
        return None

    backlog_match = BACKLOG_PREFIX.match(arguments, first_match.start())
    if backlog_match:
        item_ids = backlog_identifiers(backlog_match.group())
        position = backlog_match.end()
    else:
        item_ids = [first_match.group("item_id").upper()]
        position = first_match.end()

    while next_match := NEXT_ITEM_ID_PATTERN.match(arguments, position):
        if next_match.group("item_id").upper() not in item_ids:
            item_ids.append(next_match.group("item_id").upper())

        position = next_match.end()

    if all(identifier.startswith("B-") for identifier in item_ids):
        item_ids = sorted(dict.fromkeys(item_ids), key=lambda identifier: int(identifier[2:]))

    return ITEM_ID_SEPARATOR.join(item_ids)


def split_leading_root(arguments: str) -> tuple[Path | None, str]:
    """Split a leading project root off the arguments.

    The root may be quoted, or may contain spaces without quotes (F:\\Epic Games\\X),
    so the longest run of leading words that names an existing directory wins.
    """
    stripped_arguments = arguments.strip()
    if stripped_arguments[:1] in QUOTE_CHARACTERS and stripped_arguments:
        closing_index = stripped_arguments.find(stripped_arguments[0], 1)
        if closing_index > 0:
            quoted_root = Path(stripped_arguments[1:closing_index])
            if quoted_root.is_absolute() and quoted_root.is_dir():
                return quoted_root, stripped_arguments[closing_index + 1:]

    words = stripped_arguments.split()
    for word_count in range(len(words), 0, -1):
        root_candidate = Path(" ".join(words[:word_count]))
        if root_candidate.is_absolute() and root_candidate.is_dir():
            return root_candidate, " ".join(words[word_count:])

    return None, stripped_arguments


def find_feature_name(arguments: str, session_directory: Path | None) -> str | None:
    """Return the name of an existing feature directory named in the arguments."""
    feature_path_match = FEATURE_PATH_PATTERN.search(arguments)
    if feature_path_match:
        return feature_path_match.group("feature_name")

    argument_root, remaining_arguments = split_leading_root(arguments)
    project_roots = tuple(root for root in (argument_root, session_directory) if root is not None)
    for word in remaining_arguments.split():
        candidate_name = word.strip(QUOTE_CHARACTERS).rstrip("\\/")
        if not SAFE_NAME_PATTERN.match(candidate_name):
            continue

        if any((workflow_path(project_root, "Features") / candidate_name).is_dir() for project_root in project_roots):
            return candidate_name

    return None


def build_title(skill: str, arguments: str, session_directory: Path | None) -> str | None:
    """Return the title for a skill invoked with these arguments, or None to keep the current one.

    `skill` is the bare skill name (`decide`), without the pack name or any
    notation of the harness that invoked it.
    """
    if skill not in TITLED_SKILLS:
        return None

    title = find_item_ids(arguments) or find_feature_name(arguments, session_directory)
    return (title if title and SAFE_TITLE_PATTERN.match(title) else None)


def parse_arguments(argument_list: list[str]) -> argparse.Namespace:
    """Read the command line."""
    parser = argparse.ArgumentParser(description="Print the title the arguments of a workflow skill give a session.")
    parser.add_argument("--skill", required=True, help="the bare skill name, such as decide")
    parser.add_argument("--cwd", default="", help="the directory the session works in, for feature names")
    parser.add_argument("--arguments", default="", help="the text typed after the skill name")
    return parser.parse_args(argument_list)


def main(argument_list: list[str]) -> int:
    """Print the title as JSON."""
    command_line = parse_arguments(argument_list)
    session_directory = (Path(command_line.cwd) if command_line.cwd else None)
    title = build_title(command_line.skill, command_line.arguments, session_directory)
    print(json.dumps({"title": title}))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
