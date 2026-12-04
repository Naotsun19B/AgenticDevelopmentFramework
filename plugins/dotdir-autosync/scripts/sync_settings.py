"""Read which repositories the sync keeps, from the person's settings.

The pack does nothing until the person names a repository: which folders are
kept in git, and whether their commits go to a remote, is a personal choice. The
settings live in the user data area (the directory named by ADF_HOME, by default
.adf below the home directory), in ``config/dotdir-autosync.json``::

    {
      "repositories": [
        {"path": "~/.dotdir", "push": true, "message": "Auto-sync .dotdir"}
      ]
    }

An entry that cannot be used is left out, and a value that cannot be used falls
back to its default; neither stops the other entries.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

# Environment variable that moves the user data area.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Directory of the user data area below the user home, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# The settings file, relative to the user data area.
SETTINGS_FILE: Final = "config/dotdir-autosync.json"

# Largest file the sync commits, in megabytes, when an entry does not say. A larger file is not read
# for credential material, and is held back whether it is new or already tracked.
DEFAULT_MAXIMUM_FILE_MEGABYTES: Final = 50

# Bounds of that value. The upper one is below the size at which common code hosts refuse a file.
_MINIMUM_FILE_MEGABYTES: Final = 1
_MAXIMUM_FILE_MEGABYTES: Final = 95

# Bytes in a megabyte.
_BYTES_PER_MEGABYTE: Final = 1024 * 1024

# Longest commit message an entry may set.
_MAXIMUM_MESSAGE_LENGTH: Final = 200


@dataclass(frozen=True)
class SyncTarget:
    """One repository the sync keeps, and how."""

    # Top of the repository's working tree.
    path: Path

    # Whether commits are pushed to the branch's upstream.
    is_pushed: bool

    # Start of the commit message. The time of the sync is appended.
    message: str

    # Largest file that is committed, and read for credential material, in bytes.
    maximum_file_bytes: int


def user_data_directory() -> Path:
    """Return the user data area."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "")
    return (Path(configured_directory) if configured_directory else Path.home() / USER_DATA_DIRECTORY)


def default_target(repository_path: Path) -> SyncTarget:
    """Return how a repository is kept when its entry says nothing more than its path: committed, not pushed."""
    return SyncTarget(
        path=repository_path,
        is_pushed=False,
        message=f"Auto-sync {repository_path.name}",
        maximum_file_bytes=DEFAULT_MAXIMUM_FILE_MEGABYTES * _BYTES_PER_MEGABYTE,
    )


def _target_of(entry: object) -> SyncTarget | None:
    """Return the target an entry describes, or None when the entry is switched off or names no usable path."""
    if not isinstance(entry, dict) or entry.get("enabled", True) is not True:
        return None

    configured_path = entry.get("path")
    if not isinstance(configured_path, str) or not configured_path.strip():
        return None

    repository_path = Path(configured_path.strip()).expanduser()
    if not repository_path.is_absolute():
        return None

    target = default_target(repository_path)
    message = entry.get("message")
    has_message = (isinstance(message, str) and 0 < len(message.strip()) <= _MAXIMUM_MESSAGE_LENGTH)
    megabytes = entry.get("maxFileMegabytes")
    has_megabytes = (
        isinstance(megabytes, int)
        and not isinstance(megabytes, bool)
        and _MINIMUM_FILE_MEGABYTES <= megabytes <= _MAXIMUM_FILE_MEGABYTES
    )
    return SyncTarget(
        path=repository_path,
        is_pushed=(entry.get("push") is True),
        message=(" ".join(message.split()) if has_message else target.message),
        maximum_file_bytes=(megabytes * _BYTES_PER_MEGABYTE if has_megabytes else target.maximum_file_bytes),
    )


def parse_targets(settings_text: str | None) -> list[SyncTarget]:
    """Return the repositories a settings text names. No text, or one that is not the expected shape, names none."""
    if settings_text is None:
        return []

    try:
        settings: Any = json.loads(settings_text)
    except ValueError:
        return []

    entries = (settings.get("repositories") if isinstance(settings, dict) else None)
    if not isinstance(entries, list):
        return []

    targets = [_target_of(entry) for entry in entries]
    return [target for target in targets if target is not None]


def configured_targets() -> list[SyncTarget]:
    """Return the repositories the person's settings name."""
    try:
        settings_text = (user_data_directory() / SETTINGS_FILE).read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return []

    return parse_targets(settings_text)
