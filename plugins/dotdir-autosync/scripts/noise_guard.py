"""Find newly staged files that nobody meant to track: runtime output, and files too large to push.

The sync stages everything, so any file a tool starts writing in the repository
is tracked from its first sync unless an ignore file already names it. A log
that is appended at every turn then produces one commit per turn, forever. And a
single file a code host refuses for its size leaves a commit that can never be
pushed, with every later sync stuck behind it.

Only paths that are not tracked yet are returned. A file that is already tracked
was committed on purpose, and committing a file by hand is how something that
matches these patterns is tracked intentionally: the guard runs only inside the
sync.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from git_repository import GITLINK_MODE, GitRepository

# Kind of change this guard looks at: paths the last commit does not have.
_ADDED_CHANGE: Final = "A"

# File names that are runtime output by convention. Matched against the final path component,
# lower-cased.
NOISE_NAME_PATTERNS: Final = (
    re.compile(r".*\.(log|jsonl|tmp|bak|old|swp)$"),
    re.compile(r".*cache.*\.json$"),
)

# Directory names whose contents are runtime output. Matched against every directory component of
# the path, lower-cased.
NOISE_DIRECTORY_NAMES: Final = frozenset(("log", "logs", "tmp", "temp", "cache", "caches"))


@dataclass(frozen=True)
class NoiseFindings:
    """The newly staged paths the sync holds back."""

    # Paths that look like runtime output.
    runtime_output_paths: list[str]

    # Paths whose content is larger than the limit.
    oversized_paths: list[str]


def is_runtime_output(path: str) -> bool:
    """Return whether the path's name or one of its directories marks it as runtime output."""
    path_components = path.lower().split("/")
    file_name = path_components[-1]
    if any(pattern.match(file_name) for pattern in NOISE_NAME_PATTERNS):
        return True

    return any(directory_name in NOISE_DIRECTORY_NAMES for directory_name in path_components[:-1])


def noise_findings(repository: GitRepository, maximum_file_bytes: int) -> NoiseFindings:
    """Return the newly staged paths to hold back. Raises GitCommandError when the index cannot be read."""
    added_entries = repository.staged_entries(_ADDED_CHANGE)
    runtime_output_paths = sorted(entry.path for entry in added_entries if is_runtime_output(entry.path))

    # An entry that names a commit of another repository has no content here to measure.
    measured_entries = [
        entry for entry in added_entries if entry.mode != GITLINK_MODE and not is_runtime_output(entry.path)
    ]
    blob_sizes = repository.blob_sizes(sorted({entry.blob_id for entry in measured_entries}))
    oversized_paths = sorted(
        entry.path for entry in measured_entries if blob_sizes[entry.blob_id] > maximum_file_bytes
    )
    return NoiseFindings(runtime_output_paths=runtime_output_paths, oversized_paths=oversized_paths)
