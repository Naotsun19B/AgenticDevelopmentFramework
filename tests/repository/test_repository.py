"""Checks on the repository as a whole. They need no harness and no network.

Two things are checked here that no single unit test covers:

- The real sources pass the deploy tool's own validation, which includes the
  boundary check: the common layers must not name a harness-specific tool,
  variable or path.
- Nothing that is tracked carries data of the person or the machine it was
  written on. The repository is meant to be publishable at any commit.

Run from the repository root:

    python -m unittest discover -s tests/repository
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import unittest
from pathlib import Path
from typing import Final

# Repository root, two levels above this file's directory.
REPOSITORY_ROOT: Final = Path(__file__).resolve().parent.parent.parent

# The deploy modules import each other as top-level modules, as they do when run as a script.
sys.path.insert(0, str(REPOSITORY_ROOT / "deploy"))

from locations import resolve_locations  # noqa: E402
from packs import load_repository  # noqa: E402
from validators import validate_repository  # noqa: E402

# A home directory of a specific user, on Windows, Linux or macOS. The user name is captured.
# A name starts with a letter or a digit, which keeps patterns that describe such paths from matching.
_HOME_PATH: Final = re.compile(r"(?:[A-Za-z]:[\\/]+Users[\\/]+|/home/|/Users/)([A-Za-z0-9][^\\/\s\"'`<>|*?:]*)")

# An e-mail address. The domain is captured. A "git@host:" at the start of a remote URL in
# the SSH notation is not an address: "git" is the fixed user name of the hosting service.
_EMAIL_ADDRESS: Final = re.compile(r"[A-Za-z0-9._%+-]+@((?:[A-Za-z0-9-]+\.)+[A-Za-z]{2,})")

# User names that stand for "any user" in examples and test data.
_PLACEHOLDER_USER_NAMES: Final = frozenset({"someone", "user", "username", "name", "example", "me", "you"})

# Domains reserved for documentation, and no-reply addresses of hosting services.
_PLACEHOLDER_DOMAINS: Final = frozenset({"example.com", "example.org", "example.net", "users.noreply.github.com"})

# Terms that must not appear in this machine's copy of the repository, one per line. The file
# is personal and lives in the user data area: a list of private names cannot itself be published.
_DENYLIST_PATH: Final = "config/publication-denylist.txt"

# This file, relative to the repository root.
_THIS_FILE: Final = Path(__file__).resolve().relative_to(REPOSITORY_ROOT)

# Longest excerpt of an offending line shown in a failure message.
_EXCERPT_LENGTH: Final = 80


def tracked_files() -> list[Path]:
    """Return every file Git tracks or would track, relative to the repository root."""
    completed_process = subprocess.run(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        cwd=REPOSITORY_ROOT,
        capture_output=True,
        check=True,
    )
    relative_paths = completed_process.stdout.decode("utf-8").split("\0")
    return [Path(relative_path) for relative_path in relative_paths if relative_path]


def denied_terms() -> list[str]:
    """Return the personal terms this machine's user does not want published."""
    denylist_path = resolve_locations(os.environ, Path.home()).adf_path(_DENYLIST_PATH)
    if not denylist_path.is_file():
        return []

    lines = denylist_path.read_text(encoding="utf-8").splitlines()
    return [line.strip() for line in lines if line.strip() and not line.startswith("#")]


def denied_term_pattern(term: str) -> re.Pattern[str]:
    """Return a case-insensitive pattern for a denylist term that starts a word.

    A term may run on into a longer name (a project name as the start of a build target), but it must not
    begin inside another word: a short code name would otherwise match ordinary words that contain it.
    """
    return re.compile(r"(?<![A-Za-z0-9])" + re.escape(term), re.IGNORECASE)


def personal_data_in(text: str, terms: list[str]) -> list[str]:
    """Return a description of every piece of personal or machine-specific data in a text."""
    problems: list[str] = []
    for line_number, line in enumerate(text.splitlines(), start=1):
        excerpt = line.strip()[:_EXCERPT_LENGTH]
        for home_match in _HOME_PATH.finditer(line):
            if home_match.group(1).lower() not in _PLACEHOLDER_USER_NAMES:
                problems.append(f"line {line_number}: a user's home directory: {excerpt}")

        for email_match in _EMAIL_ADDRESS.finditer(line):
            is_ssh_remote = email_match.group(0).startswith("git@") and line[email_match.end():].startswith(":")
            if email_match.group(1).lower() not in _PLACEHOLDER_DOMAINS and not is_ssh_remote:
                problems.append(f"line {line_number}: an e-mail address: {excerpt}")

        problems.extend(
            f"line {line_number}: a term from the personal denylist"
            for term in terms
            if denied_term_pattern(term).search(line)
        )

    return problems


class SourceValidationTests(unittest.TestCase):
    """The real sources against the deploy tool's validation."""

    def test_sources_have_no_findings(self) -> None:
        """The repository validates without errors or warnings, boundary check included."""
        findings = validate_repository(load_repository(REPOSITORY_ROOT))
        self.assertEqual([f"{finding.location}: {finding.message}" for finding in findings], [])


class PublicationSafetyTests(unittest.TestCase):
    """Nothing tracked identifies a person or a machine."""

    def test_detector_finds_what_it_should(self) -> None:
        """The detector flags real-looking data and lets placeholders pass."""
        flagged_text = "\n".join(
            (
                "open C:\\Users\\jdoe\\notes.md",
                "cd /home/jdoe/work",
                "mail jdoe@corp.co.jp",
                "by SecretHandle",
                "build SecretHandleEditor",
            )
        )
        self.assertEqual(len(personal_data_in(flagged_text, ["secrethandle"])), 5)

        allowed_text = "\n".join(
            (
                "open C:\\Users\\someone\\notes.md",
                "cd /home/<name>/work",
                "mail dev@example.com",
                'python "$HOME/.adf/bin/adf_launch.py"',
                "name@adf is a plugin selector, not an address",
            )
        )
        self.assertEqual(personal_data_in(allowed_text, []), [])

        # A short term inside an ordinary word is not the name.
        self.assertEqual(personal_data_in('run "tasklist"', ["ask"]), [])

    def test_tracked_files_carry_no_personal_data(self) -> None:
        """Every text file Git tracks, or would track, is free of personal and machine-specific data."""
        terms = denied_terms()
        problems: list[str] = []
        for relative_path in tracked_files():
            if relative_path == _THIS_FILE:
                # This file has to spell out what the detector looks for.
                continue

            try:
                text = (REPOSITORY_ROOT / relative_path).read_text(encoding="utf-8")
            except (UnicodeDecodeError, FileNotFoundError):
                # Binary files are not scanned; a file deleted but not yet staged is gone.
                continue

            problems.extend(
                f"{relative_path.as_posix()}: {problem}"
                for problem in personal_data_in(text, terms)
            )

        self.assertEqual(problems, [])


if __name__ == "__main__":
    unittest.main()
