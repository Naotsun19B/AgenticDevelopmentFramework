"""Find what is staged and must never reach a remote: credential material.

The sync stages everything and pushes. An ignore file keeps new secret files
out, but it has no effect on a file that is already tracked, and a pattern can
only exclude names somebody thought of in advance. This guard looks at what is
actually staged, by name and by content, and returns every path that must not be
committed, so that the caller can take it out of the index.

Only paths are ever returned. A matched value is never echoed, hashed or
truncated into the result: the result ends up in a log.

A guard that cannot inspect the index raises, and the caller then commits
nothing: a leaked secret cannot be taken back. For the same reason a staged
file larger than the size limit, whose content the guard does not read, is
returned to be taken out as well.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from git_repository import GITLINK_MODE, GitRepository

# Kinds of change whose staged content would be pushed: added, copied, modified, type changed.
_INSPECTED_CHANGES: Final = "ACMT"

# File names that hold credentials no matter what they contain. Matched against the final path
# component, lower-cased.
SENSITIVE_NAME_PATTERNS: Final = (
    # Sign-in files of agents, and the files beside them while a token is rotated.
    re.compile(r"^\.credentials\.json(\..*)?$"),
    re.compile(r"^auth\.json$"),
    # Environment files.
    re.compile(r"^\.env(\..*)?$"),
    # Keys and key stores.
    re.compile(r"^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$"),
    re.compile(r".*\.(pem|p12|pfx|keystore|jks)$"),
    # Token cache of an earlier version of the unreal-plugin-release pack, kept in an agent's home.
    re.compile(r"^ue-plugin-release-global\.json$"),
)

# Content that is a credential wherever it appears. Kept narrow on purpose: the guard runs
# unattended, and a false positive silently holds a file back from the sync.
SENSITIVE_CONTENT_PATTERNS: Final = (
    # Keys of model providers.
    re.compile(rb"sk-ant-[A-Za-z0-9_-]{20,}"),
    re.compile(rb"sk-proj-[A-Za-z0-9_-]{20,}"),
    # Tokens of a code host.
    re.compile(rb"gh[pousr]_[A-Za-z0-9]{30,}"),
    re.compile(rb"github_pat_[A-Za-z0-9_]{40,}"),
    # Access key of a cloud provider.
    re.compile(rb"AKIA[0-9A-Z]{16}"),
    # Private key in its text form.
    re.compile(rb"-----BEGIN [A-Z ]*PRIVATE KEY-----"),
    # A token stored under its usual key in a JSON file.
    re.compile(
        rb'"(accessToken|refreshToken|access_token|refresh_token|id_token|client_secret)"\s*:\s*"[^"]{16,}"'
    ),
)


@dataclass(frozen=True)
class SecretFindings:
    """The staged paths the sync must not commit, and what a second look need not read again."""

    # Paths whose name or content marks them as credential material.
    sensitive_paths: list[str]

    # Paths whose content is larger than the target's size limit. Their content is not read, and what
    # was not inspected is not committed.
    oversized_paths: list[str]

    # Blobs whose content was read and holds nothing shaped like a credential.
    clean_blob_ids: frozenset[str]


def is_sensitive_name(path: str) -> bool:
    """Return whether the file name alone marks the path as credential storage."""
    file_name = path.rsplit("/", 1)[-1].lower()
    return any(pattern.match(file_name) for pattern in SENSITIVE_NAME_PATTERNS)


def has_sensitive_content(blob_content: bytes | memoryview) -> bool:
    """Return whether the content holds something shaped like a credential."""
    return any(pattern.search(blob_content) for pattern in SENSITIVE_CONTENT_PATTERNS)


def secret_findings(
    repository: GitRepository,
    maximum_file_bytes: int,
    clean_blob_ids: frozenset[str] = frozenset(),
) -> SecretFindings:
    """Return the staged paths that must not be committed. Raises GitCommandError when the index cannot be read.

    Content is read from the staged blob, not from the working tree, because the blob is what would
    be pushed. Every blob up to the size limit is read whole. A blob over the limit is not read: it
    is returned among the oversized paths instead, so that it is held back uninspected rather than
    committed uninspected. The limit is the target's size limit, set below the size at which common
    code hosts refuse a file.

    Blobs named in ``clean_blob_ids`` were read by an earlier look at the same index and are not
    read again.
    """
    entries = repository.staged_entries(_INSPECTED_CHANGES)
    flagged_paths = [entry.path for entry in entries if is_sensitive_name(entry.path)]

    # An entry that names a commit of another repository has no content here to read.
    unflagged_entries = [
        entry for entry in entries if entry.mode != GITLINK_MODE and not is_sensitive_name(entry.path)
    ]
    blob_sizes = repository.blob_sizes(sorted({entry.blob_id for entry in unflagged_entries}))
    oversized_paths = sorted(
        entry.path for entry in unflagged_entries if blob_sizes[entry.blob_id] > maximum_file_bytes
    )
    scanned_sizes = {
        blob_id: blob_size
        for blob_id, blob_size in blob_sizes.items()
        if blob_size <= maximum_file_bytes and blob_id not in clean_blob_ids
    }
    sensitive_blob_ids = repository.matching_blob_ids(scanned_sizes, has_sensitive_content)
    flagged_paths.extend(entry.path for entry in unflagged_entries if entry.blob_id in sensitive_blob_ids)
    return SecretFindings(
        sensitive_paths=sorted(flagged_paths),
        oversized_paths=oversized_paths,
        clean_blob_ids=clean_blob_ids | (scanned_sizes.keys() - sensitive_blob_ids),
    )
