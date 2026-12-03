"""Name the session after the work item a workflow command starts on.

A session started with `/workflow:decide <D number>` or `/workflow:implement
<root> <feature>` is about that one backlog item or decision, but its default
name is the head of the first message, which reads alike for every session.
This UserPromptSubmit hook takes the B-### or D-### from the command arguments
(feature names carry their B number as a prefix) and sets it as the session
title. Several items handled together (`B-078 / B-082`) keep all their numbers.
A feature without such a number is named after its feature directory, and only
when that directory exists, so free-text requirements never become a title.

The title goes to Claude Code through `sessionTitle`, an output only this
harness has, which is why the hook lives in the harness layer. When the session
runs in Paseo, the Paseo agent is renamed too, because Paseo keeps its own agent
name. The rename runs detached so that the prompt is not held up by the Paseo CLI.

Any problem leaves the session name as it is: this is a convenience, not a gate.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Final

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

# A workflow slash command and everything typed after it.
COMMAND_PATTERN: Final = re.compile(
    r"^\s*/workflow:(?P<skill>[a-z-]+)(?:\s+(?P<arguments>.*))?$",
    re.DOTALL,
)

# B-### or D-### standing alone or at the head of a feature name (B-015-Name).
ITEM_ID_PATTERN: Final = re.compile(r"(?<![A-Za-z0-9])(?P<item_id>[BD]-\d+)(?![0-9])")

# A further item right after the previous one, separated by a slash, comma, ampersand,
# plus sign or only whitespace (`B-078 / B-082`, `B-078, B-082`, `B-078 B-082`).
NEXT_ITEM_ID_PATTERN: Final = re.compile(r"\s*[/,、&+]?\s*(?P<item_id>[BD]-\d+)(?![0-9A-Za-z])")

# Text placed between item numbers in a title.
ITEM_ID_SEPARATOR: Final = " / "

# A feature directory written as a path anywhere in the arguments.
FEATURE_PATH_PATTERN: Final = re.compile(r"\.ai-work[\\/]+Features[\\/]+(?P<feature_name>[^\\/\s\"']+)")

# Characters allowed in a feature name used as a title. The Paseo CLI is a .cmd
# script, so nothing that cmd.exe would interpret may reach its command line.
SAFE_NAME_PATTERN: Final = re.compile(r"^[A-Za-z0-9._-]{1,80}$")

# A whole title: safe names joined by the item separator, at most 80 characters.
SAFE_TITLE_PATTERN: Final = re.compile(r"^(?=.{1,80}$)[A-Za-z0-9._-]+(?: / [A-Za-z0-9._-]+)*$")

# Location of the feature directories relative to a project root.
FEATURES_DIRECTORY: Final = Path(".ai-work") / "Features"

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

    item_ids = [first_match.group("item_id")]
    position = first_match.end()
    while next_match := NEXT_ITEM_ID_PATTERN.match(arguments, position):
        if next_match.group("item_id") not in item_ids:
            item_ids.append(next_match.group("item_id"))

        position = next_match.end()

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

        if any((project_root / FEATURES_DIRECTORY / candidate_name).is_dir() for project_root in project_roots):
            return candidate_name

    return None


def build_title(prompt: str, session_directory: Path | None) -> str | None:
    """Return the session title for this prompt, or None to keep the current one."""
    command_match = COMMAND_PATTERN.match(prompt)
    if not command_match or command_match.group("skill") not in TITLED_SKILLS:
        return None

    arguments = command_match.group("arguments") or ""
    title = find_item_ids(arguments) or find_feature_name(arguments, session_directory)
    return (title if title and SAFE_TITLE_PATTERN.match(title) else None)


def rename_paseo_agent(title: str) -> None:
    """Rename the Paseo agent that runs this session, without waiting for it."""
    paseo_cli = os.environ.get("PASEO_CLI")
    agent_id = os.environ.get("PASEO_AGENT_ID")
    if not paseo_cli or not agent_id:
        return

    is_windows = (sys.platform == "win32")
    creation_flags = (
        subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP | subprocess.CREATE_NO_WINDOW
        if is_windows
        else 0
    )
    try:
        subprocess.Popen(
            [paseo_cli, "agent", "update", agent_id, "--name", title],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creation_flags,
            start_new_session=(not is_windows),
        )
    except OSError:
        # The Paseo name stays as it was; the Claude Code title is still set.
        pass


def main() -> int:
    """Read the hook input and set the session title when the prompt names an item."""
    try:
        hook_input = json.loads(sys.stdin.buffer.read())
    except ValueError:
        return 0

    if not isinstance(hook_input, dict):
        return 0

    prompt = hook_input.get("prompt")
    cwd = hook_input.get("cwd")
    if not isinstance(prompt, str):
        return 0

    session_directory = (Path(cwd) if isinstance(cwd, str) and cwd else None)
    title = build_title(prompt, session_directory)
    if title is None:
        return 0

    rename_paseo_agent(title)
    print(json.dumps({"hookSpecificOutput": {"hookEventName": "UserPromptSubmit", "sessionTitle": title}}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
