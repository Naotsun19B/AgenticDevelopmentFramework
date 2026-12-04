"""Record the state of a work tree before and after a request, and summarize what the peer changed.

A snapshot is the commit HEAD points at and, for every path git reports as
changed or untracked, its status and the hash of its content. Comparing two
snapshots gives every path whose status or content moved between them, which
is what the peer changed: paths that were already changed before the request
are reported apart, and so are paths the peer brought back to their committed
state. When HEAD moved (a peer must not commit, but may), the paths the new
commits changed are listed as well, since a commit leaves no trace in the status.
Paths git ignores are never part of a snapshot.

A work request uses the summary to report what the peer changed. A read
request uses the same summary to notice a work tree that changed although the
peer was asked only to read; since a read request holds no lease, such a change
may also come from other work in the same work tree.

Changes outside the scope of a request are reported, never undone: a change
the peer needed may be one the asking session did not foresee.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Variables that would point git at another repository than the one in the project root.
_GIT_LOCATION_VARIABLES: Final = (
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
)

# Number of paths passed to one git command, well below the length limit of a command line.
_PATHS_PER_COMMAND: Final = 100

# Number of characters of a commit id shown in a summary.
_SHORT_COMMIT_LENGTH: Final = 12

# Kinds of change in a summary.
KIND_MODIFIED: Final = "M"
KIND_ADDED: Final = "A"
KIND_DELETED: Final = "D"
KIND_ALREADY_CHANGED: Final = "~"

# Status git gives an untracked path.
_STATUS_UNTRACKED: Final = "??"

# What a summary says after a moved HEAD unless its caller words it otherwise.
_HEAD_MOVED_NOTE: Final = "the peer must not commit"


class GitError(Exception):
    """A git command failed."""


@dataclass(frozen=True)
class PathState:
    """What git says about one changed path."""

    # Two-letter status of the short format, such as " M", "A " or "??".
    status: str

    # Hash of the file's content, or None when there is no file at the path.
    content_hash: str | None


@dataclass(frozen=True)
class WorkSnapshot:
    """The state of a work tree at one moment."""

    # Commit HEAD points at, or an empty string when there is none.
    head: str

    # Every changed or untracked path, relative to the repository root, with its state.
    paths: Mapping[str, PathState]


@dataclass(frozen=True)
class ChangedPath:
    """One path the peer changed."""

    # Path relative to the repository root, with forward slashes.
    path: str

    # Kind of change: modified, added, deleted, or changed by somebody before the request.
    kind: str

    # Lines added, or None when they were not counted (binary content, or no commit to compare with).
    added_lines: int | None = None

    # Lines deleted, or None when they were not counted.
    deleted_lines: int | None = None

    # Whether git found the content binary.
    is_binary: bool = False

    # Whether the path was changed before the request and is unchanged after it.
    is_back_to_committed: bool = False


@dataclass(frozen=True)
class ChangeSummary:
    """What a work request changed, or why that is not known."""

    # Why the changes are not known. Empty when they are.
    note: str = ""

    # Every path the peer changed.
    changed: tuple[ChangedPath, ...] = ()

    # Changed paths outside the scope of the request, or None when the request named no scope.
    outside_scope: tuple[str, ...] | None = None

    # Commit HEAD pointed at before the request.
    head_before: str = ""

    # Commit HEAD points at after the request.
    head_after: str = ""

    def to_json(self) -> dict[str, object]:
        """Return the summary as a JSON value."""
        if self.note:
            return {"tracked": False, "note": self.note}

        return {
            "tracked": True,
            "changed": [
                {
                    "path": changed_path.path,
                    "kind": changed_path.kind,
                    "addedLines": changed_path.added_lines,
                    "deletedLines": changed_path.deleted_lines,
                    "binary": changed_path.is_binary,
                    "backToCommitted": changed_path.is_back_to_committed,
                }
                for changed_path in self.changed
            ],
            "outsideScope": (list(self.outside_scope) if self.outside_scope is not None else None),
            "headBefore": self.head_before,
            "headAfter": self.head_after,
        }

    def has_changes(self) -> bool:
        """Return whether the summary knows of a change: a changed path or a moved HEAD.

        A summary that does not know the changes (it has a note) has none to tell.
        """
        if self.note:
            return False

        return (bool(self.changed) or self.head_before != self.head_after)

    def render(self, head_moved_note: str = _HEAD_MOVED_NOTE) -> str:
        """Return the summary as the lines the asking session reads.

        The note in parentheses after a moved HEAD is head_moved_note.
        """
        if self.note:
            return self.note

        lines = [f"changed: {len(self.changed)} file(s)"]
        lines.extend(f"  {_render_changed_path(changed_path)}" for changed_path in self.changed)
        if self.outside_scope is not None:
            lines.append(f"outside scope: {len(self.outside_scope)}")
            lines.extend(f"  {path}" for path in self.outside_scope)

        if self.head_before != self.head_after:
            lines.append(
                f"HEAD moved: {_short_commit(self.head_before)} -> {_short_commit(self.head_after)} "
                f"({head_moved_note})"
            )

        return "\n".join(lines)


def untracked_summary(note: str) -> ChangeSummary:
    """Return a summary that only says why the changes are not known."""
    return ChangeSummary(note=note)


def is_git_work_tree(project_root: Path) -> bool:
    """Return whether the project root is inside a git work tree."""
    try:
        output_text = _run_git(project_root, "rev-parse", "--is-inside-work-tree")
    except GitError:
        return False

    return (output_text.strip() == "true")


def repository_root(directory: Path) -> Path | None:
    """Return the root of the git work tree a directory is in, or None when it is in none."""
    try:
        output_text = _run_git(directory, "rev-parse", "--show-toplevel").strip()
    except GitError:
        return None

    return (Path(output_text) if output_text else None)


def take_snapshot(project_root: Path) -> WorkSnapshot:
    """Return the state of the work tree the project root is in."""
    head = _run_git(project_root, "rev-parse", "--verify", "--quiet", "HEAD", allowed_exit_codes=(0, 1)).strip()
    repository_root = Path(_run_git(project_root, "rev-parse", "--show-toplevel").strip())
    status_output = _run_git(project_root, "status", "--porcelain=v1", "-z", "--untracked-files=all")
    statuses = _parse_status(status_output)
    content_hashes = _hash_contents(repository_root, [path for path in statuses if (repository_root / path).is_file()])
    paths = {path: PathState(status=status, content_hash=content_hashes.get(path)) for path, status in statuses.items()}
    return WorkSnapshot(head=head, paths=paths)


def summarize_changes(
    project_root: Path,
    before: WorkSnapshot,
    after: WorkSnapshot,
    scopes: tuple[str, ...] | None,
) -> ChangeSummary:
    """Return what changed between two snapshots, and which changes lie outside the scope of the request."""
    changed_paths: list[ChangedPath] = []
    newly_modified_paths: list[str] = []
    for path in sorted(set(before.paths) | set(after.paths)):
        state_before = before.paths.get(path)
        state_after = after.paths.get(path)
        if state_before == state_after:
            continue

        if state_before is not None:
            changed_paths.append(
                ChangedPath(path=path, kind=KIND_ALREADY_CHANGED, is_back_to_committed=(state_after is None)),
            )
        elif state_after is not None and "D" in state_after.status:
            changed_paths.append(ChangedPath(path=path, kind=KIND_DELETED))
        elif state_after is not None and (state_after.status == _STATUS_UNTRACKED or state_after.status[0] == "A"):
            changed_paths.append(ChangedPath(path=path, kind=KIND_ADDED))
        else:
            newly_modified_paths.append(path)
            changed_paths.append(ChangedPath(path=path, kind=KIND_MODIFIED))

    listed_paths = {changed_path.path for changed_path in changed_paths}
    for path, kind in _committed_changes(project_root, before.head, after.head):
        if path in listed_paths or path in before.paths:
            continue

        if kind == KIND_MODIFIED:
            newly_modified_paths.append(path)

        changed_paths.append(ChangedPath(path=path, kind=kind))

    changed_paths.sort(key=lambda changed_path: changed_path.path)
    line_counts = _count_lines(project_root, before.head, newly_modified_paths)
    counted_paths = tuple(
        (
            ChangedPath(
                path=changed_path.path,
                kind=changed_path.kind,
                added_lines=line_counts[changed_path.path][0],
                deleted_lines=line_counts[changed_path.path][1],
                is_binary=line_counts[changed_path.path][2],
            )
            if changed_path.path in line_counts
            else changed_path
        )
        for changed_path in changed_paths
    )
    outside_scope = None
    if scopes is not None:
        repository_scopes = _repository_scopes(project_root, scopes)
        outside_scope = tuple(
            changed_path.path
            for changed_path in counted_paths
            if not _is_in_scope(changed_path.path, repository_scopes)
        )

    return ChangeSummary(
        changed=counted_paths,
        outside_scope=outside_scope,
        head_before=before.head,
        head_after=after.head,
    )


def _render_changed_path(changed_path: ChangedPath) -> str:
    """Return the line of one changed path."""
    if changed_path.kind == KIND_ALREADY_CHANGED:
        detail = ("; now back to the committed state" if changed_path.is_back_to_committed else "")
        return f"~ {changed_path.path} (already modified before the request{detail})"

    if changed_path.kind != KIND_MODIFIED:
        return f"{changed_path.kind} {changed_path.path}"

    if changed_path.is_binary:
        return f"M {changed_path.path} (binary)"

    if changed_path.added_lines is None or changed_path.deleted_lines is None:
        return f"M {changed_path.path}"

    return f"M {changed_path.path} (+{changed_path.added_lines}/-{changed_path.deleted_lines})"


def _short_commit(commit: str) -> str:
    """Return a commit id short enough to read, or a word for no commit."""
    return (commit[:_SHORT_COMMIT_LENGTH] if commit else "(none)")


def _parse_status(status_output: str) -> dict[str, str]:
    """Return the status of every path of the NUL-separated short format. A rename keeps its new path."""
    statuses: dict[str, str] = {}
    entries = status_output.split("\0")
    entry_index = 0
    while entry_index < len(entries):
        entry = entries[entry_index]
        entry_index += 1
        if len(entry) < 4:
            continue

        status = entry[:2]
        statuses[entry[3:]] = status
        if "R" in status or "C" in status:
            # A rename or copy is followed by its source path, which is not a path of the work tree any more.
            entry_index += 1

    return statuses


def _hash_contents(repository_root: Path, paths: list[str]) -> dict[str, str]:
    """Return the hash of the content of every given file, leaving out files git could not read."""
    content_hashes: dict[str, str] = {}
    for chunk_start in range(0, len(paths), _PATHS_PER_COMMAND):
        chunk_paths = paths[chunk_start:chunk_start + _PATHS_PER_COMMAND]
        try:
            output_text = _run_git(repository_root, "hash-object", "--no-filters", "--", *chunk_paths)
        except GitError:
            for path in chunk_paths:
                try:
                    content_hashes[path] = _run_git(repository_root, "hash-object", "--no-filters", "--", path).strip()
                except GitError:
                    continue

            continue

        for path, content_hash in zip(chunk_paths, output_text.split(), strict=False):
            content_hashes[path] = content_hash

    return content_hashes


def _committed_changes(project_root: Path, head_before: str, head_after: str) -> list[tuple[str, str]]:
    """Return the paths, with their kind of change, that commits made between two heads changed.

    A peer that commits leaves a clean work tree behind, so its changes would
    not show in the status at all. Without both heads there is nothing to compare.
    """
    if not head_before or not head_after or head_before == head_after:
        return []

    repository_root_path = Path(_run_git(project_root, "rev-parse", "--show-toplevel").strip())
    try:
        output_text = _run_git(
            repository_root_path,
            "diff",
            "--name-status",
            "-z",
            "--no-renames",
            head_before,
            head_after,
        )
    except GitError:
        return []

    fields = [field for field in output_text.split("\0") if field]
    committed_changes: list[tuple[str, str]] = []
    for field_index in range(0, len(fields) - 1, 2):
        status_letter = fields[field_index][:1]
        if status_letter == "A":
            kind = KIND_ADDED
        elif status_letter == "D":
            kind = KIND_DELETED
        else:
            kind = KIND_MODIFIED

        committed_changes.append((fields[field_index + 1], kind))

    return committed_changes


def _count_lines(
    project_root: Path,
    base_commit: str,
    paths: list[str],
) -> dict[str, tuple[int | None, int | None, bool]]:
    """Return lines added and deleted since the base commit for every given path, and whether it is binary."""
    line_counts: dict[str, tuple[int | None, int | None, bool]] = {}
    if not base_commit or not paths:
        return line_counts

    repository_root = Path(_run_git(project_root, "rev-parse", "--show-toplevel").strip())
    for chunk_start in range(0, len(paths), _PATHS_PER_COMMAND):
        chunk_paths = paths[chunk_start:chunk_start + _PATHS_PER_COMMAND]
        try:
            output_text = _run_git(
                repository_root,
                "diff",
                "--numstat",
                "-z",
                "--no-renames",
                base_commit,
                "--",
                *chunk_paths,
            )
        except GitError:
            continue

        for record in output_text.split("\0"):
            fields = record.split("\t", 2)
            if len(fields) != 3:
                continue

            is_binary = (fields[0] == "-" or fields[1] == "-")
            added_lines = (None if is_binary else int(fields[0]))
            deleted_lines = (None if is_binary else int(fields[1]))
            line_counts[fields[2]] = (added_lines, deleted_lines, is_binary)

    return line_counts


def _repository_scopes(project_root: Path, scopes: tuple[str, ...]) -> tuple[str, ...]:
    """Return the scopes, given relative to the project root, as paths relative to the repository root."""
    prefix = _run_git(project_root, "rev-parse", "--show-prefix").strip()
    repository_scopes: list[str] = []
    for scope in scopes:
        scope_path = Path(scope)
        if scope_path.is_absolute():
            try:
                relative_scope = scope_path.resolve().relative_to(project_root.resolve()).as_posix()
            except ValueError:
                continue
        else:
            relative_scope = scope.replace("\\", "/")

        relative_scope = relative_scope.strip("/")
        while relative_scope.startswith("./"):
            relative_scope = relative_scope[2:]

        if relative_scope in ("", "."):
            relative_scope = ""

        repository_scopes.append((prefix + relative_scope).rstrip("/"))

    return tuple(repository_scopes)


def _is_in_scope(path: str, repository_scopes: tuple[str, ...]) -> bool:
    """Return whether a path is one of the scopes or lies below one of them."""
    return any(
        scope == "" or path == scope or path.startswith(scope + "/")
        for scope in repository_scopes
    )


def _run_git(directory: Path, *git_arguments: str, allowed_exit_codes: tuple[int, ...] = (0,)) -> str:
    """Run git in a directory and return what it printed, or raise GitError when it fails."""
    environment = {name: value for name, value in os.environ.items() if name not in _GIT_LOCATION_VARIABLES}
    try:
        completed_process = subprocess.run(
            ["git", *git_arguments],
            cwd=directory,
            capture_output=True,
            check=False,
            env=environment,
        )
    except OSError as error:
        raise GitError(f"git cannot be started: {error}") from error

    if completed_process.returncode not in allowed_exit_codes:
        error_text = completed_process.stderr.decode("utf-8", "replace").strip()
        raise GitError(f"git {git_arguments[0]} failed ({completed_process.returncode}): {error_text}")

    return completed_process.stdout.decode("utf-8", "replace")
