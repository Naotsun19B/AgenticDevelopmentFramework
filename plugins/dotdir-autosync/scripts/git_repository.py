"""Run git against one repository, and read what is staged in it.

Everything the sync does to a repository goes through here, so that two things
hold everywhere: a git that fails is noticed by its exit code (no decision ever
depends on what it printed), and a rehearsal can point every command at a copy
of the index instead of the real one.

Paths come back as git prints them with ``-z``: bytes decoded as UTF-8, with
bytes that are not UTF-8 kept as surrogates, so that the same path can be handed
back to git unchanged.
"""

from __future__ import annotations

import os
import subprocess
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Seconds one git command may take. The sync runs inside a hook, and a hook has a time limit.
GIT_TIMEOUT_SECONDS: Final = 60

# Mode of an index entry that names a commit of another repository (a submodule, or a repository
# nested in the tree). It has no content of its own to read.
GITLINK_MODE: Final = "160000"

# Most bytes of blob content asked of git in one call.
_CONTENT_BATCH_BYTES: Final = 32 * 1024 * 1024

# Environment variable that points git at another index file.
_INDEX_FILE_VARIABLE: Final = "GIT_INDEX_FILE"

# Environment variable that keeps git from asking for credentials on a terminal nobody watches.
_TERMINAL_PROMPT_VARIABLE: Final = "GIT_TERMINAL_PROMPT"

# Environment variable that sets the language git prints in, and the value for its untranslated
# messages. The one thing read from them, the names of files git could not stage, is found by its wording.
_MESSAGE_LOCALE_VARIABLE: Final = "LC_ALL"
_MESSAGE_LOCALE: Final = "C"

# How paths are written when they are handed to git on standard input.
_PATH_ENCODING: Final = "utf-8"

# How bytes that are not UTF-8 are kept in a path.
_PATH_ERRORS: Final = "surrogateescape"


class GitCommandError(Exception):
    """A git command ended with a failing exit code, could not be started, or ran out of time."""

    def __init__(self, git_arguments: tuple[str, ...], exit_code: int | None) -> None:
        """Remember which command failed and how. What git printed is left out: it may hold a remote's address."""
        super().__init__(f"git {git_arguments[0]} failed ({exit_code})")
        self.git_arguments = git_arguments
        self.exit_code = exit_code


@dataclass(frozen=True)
class StagedEntry:
    """One path of the index that differs from the last commit."""

    # Mode the path has in the index.
    mode: str

    # Identifier of the content the path has in the index.
    blob_id: str

    # The path, relative to the top of the repository, with forward slashes.
    path: str


def content_batches(sizes: dict[str, int], batch_bytes: int) -> list[list[str]]:
    """Group blobs, in the order given, so that no group but a one-blob group holds more than the bound.

    A blob larger than the bound is a group of its own: its content is still read, whole, in one
    call of git, and the memory a batch needs is then that blob's size.
    """
    batches: list[list[str]] = []
    current_batch: list[str] = []
    current_bytes = 0
    for blob_id, blob_size in sizes.items():
        if current_batch and current_bytes + blob_size > batch_bytes:
            batches.append(current_batch)
            current_batch = []
            current_bytes = 0

        current_batch.append(blob_id)
        current_bytes += blob_size

    if current_batch:
        batches.append(current_batch)

    return batches


@dataclass(frozen=True)
class GitRepository:
    """A repository, and the index the commands are pointed at."""

    # Top of the working tree.
    path: Path

    # Index file to use in place of the repository's own, or None for the real one.
    index_file: Path | None = None

    def run(self, *git_arguments: str, input_bytes: bytes | None = None) -> subprocess.CompletedProcess[bytes]:
        """Run a git command and return how it ended. A command that cannot run counts as a failure."""
        environment = dict(os.environ)
        environment[_TERMINAL_PROMPT_VARIABLE] = "0"
        environment[_MESSAGE_LOCALE_VARIABLE] = _MESSAGE_LOCALE
        if self.index_file is not None:
            environment[_INDEX_FILE_VARIABLE] = str(self.index_file)

        try:
            return subprocess.run(
                ["git", "-C", str(self.path), *git_arguments],
                input=input_bytes,
                capture_output=True,
                check=False,
                timeout=GIT_TIMEOUT_SECONDS,
                env=environment,
            )
        except (OSError, subprocess.SubprocessError) as error:
            raise GitCommandError(git_arguments, None) from error

    def output(self, *git_arguments: str, input_bytes: bytes | None = None) -> bytes:
        """Run a git command that must succeed, and return what it printed."""
        completed_process = self.run(*git_arguments, input_bytes=input_bytes)
        if completed_process.returncode != 0:
            raise GitCommandError(git_arguments, completed_process.returncode)

        return completed_process.stdout

    def is_top_of_work_tree(self) -> bool:
        """Return whether the path is the top of a working tree, and not a folder inside one."""
        try:
            top_level = self.output("rev-parse", "--show-toplevel").decode(_PATH_ENCODING, _PATH_ERRORS).strip()
        except GitCommandError:
            return False

        try:
            return os.path.samefile(top_level, self.path)
        except OSError:
            return False

    def has_changes(self) -> bool:
        """Return whether the working tree or the index differs from the last commit."""
        return bool(self.output("status", "--porcelain").strip())

    def staged_entries(self, diff_filter: str) -> list[StagedEntry]:
        """Return the staged paths whose kind of change is in the filter (letters of ``--diff-filter``)."""
        raw_output = self.output(
            "diff",
            "--cached",
            "--no-renames",
            "--no-abbrev",
            f"--diff-filter={diff_filter}",
            "--raw",
            "-z",
        )
        fields = raw_output.split(b"\0")
        entries: list[StagedEntry] = []

        # --raw -z alternates ":<old mode> <new mode> <old id> <new id> <status>" and "<path>".
        for header, raw_path in zip(fields[0::2], fields[1::2]):
            header_parts = header.decode("ascii").split()
            entries.append(
                StagedEntry(
                    mode=header_parts[1],
                    blob_id=header_parts[3],
                    path=raw_path.decode(_PATH_ENCODING, _PATH_ERRORS),
                )
            )

        return entries

    def has_staged_changes(self) -> bool:
        """Return whether the index differs from the last commit."""
        completed_process = self.run("diff", "--cached", "--quiet")
        if completed_process.returncode not in (0, 1):
            raise GitCommandError(("diff", "--cached", "--quiet"), completed_process.returncode)

        return completed_process.returncode == 1

    def blob_sizes(self, blob_ids: list[str]) -> dict[str, int]:
        """Return the size in bytes of each blob. A blob git does not have is an error."""
        if not blob_ids:
            return {}

        request = "".join(f"{blob_id}\n" for blob_id in blob_ids).encode("ascii")
        answer_lines = self.output("cat-file", "--batch-check", input_bytes=request).decode("ascii").splitlines()
        sizes: dict[str, int] = {}
        for blob_id, answer_line in zip(blob_ids, answer_lines, strict=True):
            answer_parts = answer_line.split()
            if len(answer_parts) != 3:
                raise GitCommandError(("cat-file", "--batch-check"), None)

            sizes[blob_id] = int(answer_parts[2])

        return sizes

    def matching_blob_ids(self, sizes: dict[str, int], is_match: Callable[[memoryview], bool]) -> set[str]:
        """Return the blobs whose content the test accepts, of those whose size is given.

        Git is asked for a bounded amount of content at a time (see ``content_batches``), and the
        content of one call is let go before the next call is made: the memory held at once is that
        of one batch, never that of every blob.
        """
        matching_ids: set[str] = set()
        for batch_ids in content_batches(sizes, _CONTENT_BATCH_BYTES):
            matching_ids.update(self._matching_in_batch(batch_ids, is_match))

        return matching_ids

    def _matching_in_batch(self, blob_ids: list[str], is_match: Callable[[memoryview], bool]) -> set[str]:
        """Return the given blobs whose content the test accepts, reading them in one call of git.

        Each content is handed to the test as a view of git's answer, not as a copy of it, and the
        answer is released when this returns.
        """
        request = "".join(f"{blob_id}\n" for blob_id in blob_ids).encode("ascii")
        raw_answer = self.output("cat-file", "--batch", input_bytes=request)
        answer_view = memoryview(raw_answer)
        matching_ids: set[str] = set()
        position = 0

        # The answer repeats "<id> <type> <size>\n", then that many bytes, then "\n".
        for blob_id in blob_ids:
            header_end = raw_answer.find(b"\n", position)
            header_parts = (raw_answer[position:header_end].decode("ascii").split() if header_end >= 0 else [])
            if len(header_parts) != 3:
                raise GitCommandError(("cat-file", "--batch"), None)

            content_start = header_end + 1
            content_end = content_start + int(header_parts[2])
            if content_end > len(raw_answer):
                raise GitCommandError(("cat-file", "--batch"), None)

            if is_match(answer_view[content_start:content_end]):
                matching_ids.add(blob_id)

            position = content_end + 1

        return matching_ids

    def unstage(self, paths: list[str]) -> None:
        """Take the given paths out of the index, leaving the files as they are.

        The paths travel on standard input and are taken literally, so no name can be read as a pattern
        or be too long for a command line.

        A repository without a commit has nothing to restore the index from. Everything staged in it
        is new, so there the paths are removed from the index instead.
        """
        if not paths:
            return

        has_commit = (self.run("rev-parse", "--verify", "--quiet", "HEAD").returncode == 0)
        unstaging_arguments = (("restore", "--staged") if has_commit else ("rm", "--cached", "--quiet"))
        request = b"\0".join(path.encode(_PATH_ENCODING, _PATH_ERRORS) for path in paths)
        completed_process = self.run(
            "--literal-pathspecs",
            *unstaging_arguments,
            "--pathspec-from-file=-",
            "--pathspec-file-nul",
            input_bytes=request,
        )
        if completed_process.returncode != 0:
            raise GitCommandError(unstaging_arguments, completed_process.returncode)

    def unstage_everything(self) -> bool:
        """Empty the index of every staged change, leaving the files as they are. Returns whether git did it."""
        try:
            return self.run("reset", "--quiet").returncode == 0
        except GitCommandError:
            return False
