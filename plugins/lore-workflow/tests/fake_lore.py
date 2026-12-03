#!/usr/bin/env python
"""Test double for lore.exe: answers the subcommands lore-workflow uses from files in a state directory.

The state directory comes from FAKE_LORE_STATE:
  status.txt            printed by `status`; `--revision-only` prints the lines before the first change section
  history.txt           printed by `history` (full format); `--oneline` prints "<number> <first message line>"
  dump-<signature>.txt  printed by `repository dump --revision <signature>`
  blobs/<address>       content written by `file write --address <address> --output <path>`
  commit-fail           when present, `commit` fails
  calls.log             every call is appended here, one line per call
`commit` rewrites status.txt (staged section removed, revision number increased) and records the
message in commits.log; `stage` moves the named unstaged entries into the staged section.
"""
from __future__ import annotations

import os
import re
import shutil
import sys
from pathlib import Path
from typing import Final

# Options the real lore accepts anywhere and the double ignores.
_IGNORED_OPTIONS: Final = ("-P", "--no-pager", "--local", "--cache", "--offline")


def _state() -> Path:
    """Directory holding the canned answers."""
    return Path(os.environ["FAKE_LORE_STATE"])


def _status_sections(text: str) -> tuple[list[str], list[str], list[str]]:
    """Split status.txt into header lines, staged entries and unstaged entries."""
    header: list[str] = []
    staged: list[str] = []
    unstaged: list[str] = []
    section = "header"
    for line in text.splitlines():
        if line.startswith("Changes staged for commit:"):
            section = "staged"
        elif line.startswith("Changes not staged for commit:"):
            section = "unstaged"
        elif section == "header":
            header.append(line)
        elif section == "staged" and line:
            staged.append(line)
        elif section == "unstaged" and line:
            unstaged.append(line)
    return header, staged, unstaged


def _write_status(header: list[str], staged: list[str], unstaged: list[str]) -> None:
    """Write status.txt back in lore's layout."""
    lines = list(header)
    if staged:
        lines += ["Changes staged for commit:", *staged]
    if unstaged:
        lines += ["Changes not staged for commit:", *unstaged]
    (_state() / "status.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    """Dispatch one fake lore call."""
    arguments = [argument for argument in sys.argv[1:] if argument not in _IGNORED_OPTIONS]
    with (_state() / "calls.log").open("a", encoding="utf-8") as calls:
        calls.write(" ".join(arguments) + "\n")

    if arguments[:1] == ["--version"]:
        print("lore 0.0.0-fake")
        return 0

    command = (arguments[0] if arguments else "")
    status_text = (_state() / "status.txt").read_text(encoding="utf-8")

    if command == "status":
        if "--revision-only" in arguments:
            header, _staged, _unstaged = _status_sections(status_text)
            print("\n".join(header))
        else:
            print(status_text, end="")
        return 0

    if command == "history":
        history_text = (_state() / "history.txt").read_text(encoding="utf-8")
        if "--oneline" in arguments:
            for block in re.findall(r"^Revision *: (\S+).*?\n    (.*?)\n", history_text, re.S | re.M):
                print(f"{block[0]} {block[1]}")
        else:
            print(history_text, end="")
        return 0

    if command == "commit":
        if (_state() / "commit-fail").exists():
            print("[Error] commit rejected", file=sys.stderr)
            return 1
        with (_state() / "commits.log").open("a", encoding="utf-8") as commits:
            commits.write(arguments[1] + "\n---\n")
        header, _staged, unstaged = _status_sections(status_text)
        bumped = [
            (
                re.sub(r"revision (\d+) ->", lambda found: f"revision {int(found.group(1)) + 1} ->", line)
                if line.startswith("On branch")
                else line
            )
            for line in header
        ]
        _write_status(bumped, [], unstaged)
        print("Committed")
        return 0

    if command == "stage":
        header, staged, unstaged = _status_sections(status_text)
        targets = set(arguments[1:])
        remaining = []
        for entry in unstaged:
            if entry[2:] in targets:
                staged.append(f"{entry} (M)")
            else:
                remaining.append(entry)
        _write_status(header, staged, remaining)
        print("Staged")
        return 0

    if command == "repository" and arguments[1:2] == ["dump"]:
        # Without --revision lore dumps the current revision; the double reads dump-current.txt.
        revision = (arguments[arguments.index("--revision") + 1] if "--revision" in arguments else "current")
        print((_state() / f"dump-{revision}.txt").read_text(encoding="utf-8"), end="")
        return 0

    if command == "file" and arguments[1:2] == ["write"]:
        address = arguments[arguments.index("--address") + 1]
        output_path = Path(arguments[arguments.index("--output") + 1])
        shutil.copyfile(_state() / "blobs" / address, output_path)
        print(f"File written {output_path}")
        return 0

    if command == "diff":
        for path in arguments[1:]:
            print(f"--- {path}\n+++ {path}\n@@ fake @@")
        return 0

    if command in ("sync", "push"):
        mode_suffix = (" (dry-run)" if "--dry-run" in arguments else "")
        print(f"fake {command}{mode_suffix}")
        return 0

    print(f"[Error] fake lore does not know: {' '.join(arguments)}", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
