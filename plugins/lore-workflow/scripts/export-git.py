#!/usr/bin/env python3
"""Replay the history of a Lore working copy into a Git repository.

Each Lore revision of the current branch's lineage becomes one Git commit with
the same author name, date and message, plus trailers that make re-runs
incremental:

    Lore-Revision: <number> <signature>
    Lore-Repository: <repository id>

The Lore working copy is only read: the tree of each revision comes from
`lore repository dump` and file contents from `lore file write`, never from
syncing the working copy. Files whose working-tree copy still equals the
current revision are copied from disk instead, which keeps the first export of
a large project fast.

Nothing is pushed. Run it through export-git.sh, which resolves lore and the paths.

Output (stdout, key: value):
  dest / repository_id / revisions_total / revisions_pending
  mode: create | resume | up-to-date | dry-run
  commits_written / last_revision
  excluded_path: <path>       (tracked in Lore, left out of Git; at most 30 lines)
  large_file: <MB> <path>     (> 50 MB in the final tree)
Exit codes: 0 = success, 1 = error
"""
from __future__ import annotations

import argparse
import concurrent.futures
import email.utils
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

_LOGGER: Final = logging.getLogger(__name__)

# Paths left out of the export by default: tooling that should never have been
# shared through Lore (the same list lore-workflow:init adds to .loreignore).
DEFAULT_EXCLUDES: Final = (
    ".git",
    ".agents",
    ".claude",
    ".codex",
    ".ai-work",
    ".mcp.json",
    "AGENTS.md",
    "CLAUDE.md",
    "**/__pycache__",
    "**/*.pyc",
    "**/node_modules",
)

# Message prefix the UEFN editor gives the revisions it commits on its own.
AUTO_BACKUP_PREFIX: Final = "[Automatic Backup]"

# Patterns stored with Git LFS when --lfs is given.
LFS_PATTERNS: Final = ("*.uasset", "*.umap")

# A file line of `lore repository dump`; directory lines carry `child` instead of `addr`.
DUMP_FILE_PATTERN: Final = re.compile(
    r"^(?P<path>.*) id \d+ parent \d+ sibling \d+ mode \S+ size (?P<size>\d+) flags \d+ addr (?P<address>\S+)$"
)

# Files above this size are reported (GitHub rejects files over 100 MB without LFS).
LARGE_FILE_BYTES: Final = 50 * 1024 * 1024

# How many excluded paths are listed before the rest is only counted.
MAX_LISTED_EXCLUDED_PATHS: Final = 30


class ExportError(Exception):
    """A condition that stops the export; the message is shown to the user."""


@dataclass(frozen=True)
class TreeEntry:
    """One file of a Lore revision tree."""

    # Content address of the blob (stable across revisions for identical content).
    address: str

    # File size in bytes.
    size: int


@dataclass
class LoreRevision:
    """One revision as printed by `lore history`."""

    # Revision number on its branch lineage.
    number: str

    # Full signature (hash) of the revision.
    signature: str = ""

    # Date line as Lore prints it (RFC 2822).
    date: str = ""

    # Name of the user who created the revision.
    creator: str = ""

    # Commit message, one entry per line.
    message_lines: list[str] = field(default_factory=list)

    @property
    def is_auto_backup(self) -> bool:
        """Whether the editor committed this revision on its own."""
        return "\n".join(self.message_lines).startswith(AUTO_BACKUP_PREFIX)


class LoreClient:
    """Runs read-only lore commands against one working copy."""

    def __init__(self, executable: str, root: Path) -> None:
        # Path of lore.exe (the Fortnite-bundled build when available).
        self._executable = executable

        # Root of the Lore working copy; every command runs there.
        self._root = root

    def run(self, *arguments: str, should_check: bool = True) -> subprocess.CompletedProcess:
        """Run lore without a pager and return the completed process."""
        # A .py stand-in (the test double) cannot be executed directly on Windows.
        launcher = ([sys.executable] if self._executable.endswith(".py") else [])
        completed = subprocess.run(
            [*launcher, self._executable, "-P", *arguments],
            cwd=self._root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        if should_check and completed.returncode != 0:
            raise ExportError(f"lore {' '.join(arguments)} failed:\n{completed.stdout}{completed.stderr}")
        return completed

    def status(self, is_revision_only: bool = False) -> str:
        """Return `lore status` output with carriage returns removed."""
        arguments = (("status", "--revision-only") if is_revision_only else ("status",))
        return self.run(*arguments).stdout.replace("\r", "")

    def history(self) -> list[LoreRevision]:
        """Return every revision of the current lineage, oldest first."""
        output = self.run("history", "1000000").stdout.replace("\r", "")
        revisions: list[LoreRevision] = []
        current: LoreRevision | None = None
        for line in output.split("\n"):
            field_match = re.match(r"^(\w+) *: ?(.*)$", line)
            if field_match and field_match.group(1) == "Revision":
                current = LoreRevision(number=field_match.group(2).strip())
                revisions.append(current)
                continue

            if current is None:
                continue

            if field_match and field_match.group(1) == "Signature":
                current.signature = field_match.group(2).strip()
            elif field_match and field_match.group(1) == "Date":
                current.date = field_match.group(2).strip()
            elif field_match and field_match.group(1) == "Creator":
                current.creator = field_match.group(2).strip()
            elif line.startswith("    "):
                current.message_lines.append(line[4:])

        revisions.reverse()
        for revision in revisions:
            if not revision.signature:
                raise ExportError(f"could not read the signature of revision {revision.number}")
        return revisions

    def tree(self, revision: str) -> dict[str, TreeEntry]:
        """Return the files of a revision, keyed by path relative to the root."""
        output = self.run("repository", "dump", "--revision", revision).stdout.replace("\r", "")
        files: dict[str, TreeEntry] = {}
        for line in output.split("\n"):
            file_match = DUMP_FILE_PATTERN.match(line)
            if file_match:
                files[file_match.group("path")] = TreeEntry(
                    address=file_match.group("address"),
                    size=int(file_match.group("size")),
                )
        return files

    def write_blob(self, address: str, output_path: Path) -> None:
        """Write one blob to output_path, from the local store first, then the remote."""
        last_output = ""
        # --cache keeps blobs fetched from the remote, so later revisions reuse them.
        for store_option in ("--local", "--cache"):
            completed = self.run(
                store_option,
                "file",
                "write",
                "--address",
                address,
                "--output",
                str(output_path),
                should_check=False,
            )
            if completed.returncode == 0 and output_path.exists():
                return
            last_output = completed.stdout + completed.stderr
        raise ExportError(f"lore could not write blob {address} to {output_path}:\n{last_output}")


def is_excluded(path: str, patterns: list[str]) -> bool:
    """Match path the way the patterns are written: name, **/name or **/*.ext."""
    for pattern in patterns:
        if pattern.startswith("**/*."):
            if path.endswith(pattern[4:]):
                return True
        elif pattern.startswith("**/"):
            if f"/{pattern[3:]}/" in f"/{path}/":
                return True
        elif path == pattern or path.startswith(pattern + "/"):
            return True
    return False


def run_git(
    repository: Path,
    *arguments: str,
    environment: dict[str, str] | None = None,
    should_check: bool = True,
) -> subprocess.CompletedProcess:
    """Run git inside repository and return the completed process."""
    completed = subprocess.run(
        ["git", "-C", str(repository), *arguments],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        env=environment,
    )
    if should_check and completed.returncode != 0:
        raise ExportError(f"git {' '.join(arguments)} failed:\n{completed.stdout}{completed.stderr}")
    return completed


def to_git_date(lore_date: str) -> str:
    """Convert Lore's RFC 2822 date to ISO 8601 for GIT_AUTHOR_DATE."""
    try:
        return email.utils.parsedate_to_datetime(lore_date).isoformat()
    except (TypeError, ValueError) as error:
        raise ExportError(f"unreadable revision date: {lore_date!r}") from error


def parse_identity(identity: str) -> tuple[str, str]:
    """Split "Name <email>" into its parts."""
    identity_match = re.match(r"^\s*(.+?)\s*<([^>]+)>\s*$", identity)
    if not identity_match:
        raise ExportError(f'--author must look like "Name <email>": {identity}')
    return identity_match.group(1), identity_match.group(2)


def is_inside(child: Path, parent: Path) -> bool:
    """Whether child is parent or lies below it."""
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def plan_commits(
    revisions: list[LoreRevision],
    should_squash_auto: bool,
) -> list[tuple[LoreRevision, list[LoreRevision]]]:
    """Pair each revision to commit with the revisions folded into it.

    With should_squash_auto, a run of automatic backups collapses into its last
    revision; the tree of that revision already holds every change of the run.
    """
    plan: list[tuple[LoreRevision, list[LoreRevision]]] = []
    folded: list[LoreRevision] = []
    for position, revision in enumerate(revisions):
        next_revision = (revisions[position + 1] if position + 1 < len(revisions) else None)
        if (
            should_squash_auto and
            revision.is_auto_backup and
            next_revision is not None and
            next_revision.is_auto_backup
        ):
            folded.append(revision)
            continue

        plan.append((revision, folded + [revision]))
        folded = []
    return plan


def build_commit_message(revision: LoreRevision, folded: list[LoreRevision], repository_id: str) -> str:
    """Lore message (or a squash summary) followed by the export trailers."""
    if len(folded) > 1:
        body = f"{AUTO_BACKUP_PREFIX} r{folded[0].number}-r{folded[-1].number} ({len(folded)} revisions)"
    else:
        lines = list(revision.message_lines)
        # Git treats the first paragraph as the subject; keep a Lore subject line on its own.
        if len(lines) > 1 and lines[1].strip():
            lines.insert(1, "")
        body = "\n".join(lines).strip() or f"Lore revision {revision.number}"
    return f"{body}\n\nLore-Revision: {revision.number} {revision.signature}\nLore-Repository: {repository_id}\n"


def read_resume_signature(destination: Path, repository_id: str) -> str:
    """Signature of the last exported revision, or "" for a repository without commits."""
    head = run_git(destination, "rev-parse", "-q", "--verify", "HEAD", should_check=False)
    if head.returncode != 0:
        return ""

    last_message = run_git(destination, "log", "-1", "--format=%B").stdout
    revision_match = re.search(r"^Lore-Revision: \S+ (\S+)\s*$", last_message, re.M)
    repository_match = re.search(r"^Lore-Repository: (\S+)\s*$", last_message, re.M)
    if not revision_match or not repository_match:
        raise ExportError(f"{destination} has commits not made by this export (no Lore-Revision trailer on HEAD)")
    if repository_match.group(1) != repository_id:
        raise ExportError(f"{destination} was exported from Lore repository {repository_match.group(1)}")
    return revision_match.group(1)


def read_dirty_paths(lore: LoreClient) -> set[str]:
    """Paths Lore reports as staged or modified; their files on disk differ from the revision."""
    dirty_paths: set[str] = set()
    for line in lore.status().split("\n"):
        entry_match = re.match(r"^[A-Z?!] (.*?)(?: \([A-Z?!]\))?$", line)
        if entry_match:
            dirty_paths.add(entry_match.group(1))
    return dirty_paths


def prepare_lfs(destination: Path) -> None:
    """Write .gitattributes for the LFS patterns; refuses when Git LFS is not usable."""
    if subprocess.run(["git", "lfs", "version"], capture_output=True).returncode != 0:
        raise ExportError("--lfs needs Git LFS (https://git-lfs.com) and `git lfs install`")
    if not run_git(destination, "config", "--get", "filter.lfs.clean", should_check=False).stdout.strip():
        raise ExportError("--lfs: the LFS filter is not configured; run `git lfs install` first")

    attributes = "".join(f"{pattern} filter=lfs diff=lfs merge=lfs -text\n" for pattern in LFS_PATTERNS)
    (destination / ".gitattributes").write_text(attributes, encoding="utf-8")
    run_git(destination, "lfs", "update", should_check=False)


def remove_with_empty_parents(file_path: Path, stop_at: Path) -> None:
    """Delete a file and every directory above it that becomes empty, up to stop_at."""
    if file_path.exists():
        file_path.unlink()
    directory = file_path.parent
    while directory != stop_at and directory.exists() and not any(directory.iterdir()):
        directory.rmdir()
        directory = directory.parent


def parse_arguments() -> argparse.Namespace:
    """Command-line options; export-git.sh documents them."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--repo", required=True)
    parser.add_argument("--dest", required=True)
    parser.add_argument("--lore", default=os.environ.get("LORE_EXE", "lore"))
    parser.add_argument("--author")
    parser.add_argument("--email", action="append", default=[])
    parser.add_argument("--exclude", action="append", default=[])
    parser.add_argument("--no-default-excludes", action="store_true")
    parser.add_argument("--squash-auto", action="store_true")
    parser.add_argument("--lfs", action="store_true")
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--dry-run", action="store_true")
    return parser.parse_args()


def main() -> int:
    """Run the export and print the key: value summary."""
    logging.basicConfig(level=logging.INFO, format="%(message)s", stream=sys.stderr)
    options = parse_arguments()

    root = Path(options.repo).resolve()
    destination = Path(options.dest).resolve()
    if not (root / ".lore").is_dir():
        raise ExportError(f"not a Lore working copy root: {root}")
    if is_inside(destination, root) or is_inside(root, destination):
        raise ExportError("--dest must be outside the Lore working copy (and not contain it)")

    patterns = ([] if options.no_default_excludes else list(DEFAULT_EXCLUDES)) + options.exclude
    author_override = (parse_identity(options.author) if options.author else None)
    emails_by_name: dict[str, str] = {}
    for email_spec in options.email:
        if "=" not in email_spec:
            raise ExportError(f"--email must be NAME=EMAIL: {email_spec}")
        name, address = email_spec.split("=", 1)
        emails_by_name[name.strip()] = address.strip()

    lore = LoreClient(options.lore, root)
    revision_status = lore.status(is_revision_only=True)
    repository_match = re.search(r"^Repository (\S+)", revision_status, re.M)
    if not repository_match:
        raise ExportError("could not read the repository id")
    repository_id = repository_match.group(1)
    current_match = re.search(r"^On branch .* revision \d+ -> ([0-9a-f]+)", revision_status, re.M)
    current_signature = (current_match.group(1) if current_match else "")

    revisions = lore.history()

    # --- where does the Git side stand? ---
    has_git = (destination / ".git").exists()
    resume_signature = ""
    if has_git:
        resume_signature = read_resume_signature(destination, repository_id)
        if run_git(destination, "status", "--porcelain").stdout.strip():
            raise ExportError(f"{destination} has uncommitted changes; commit or clean them first")
    elif destination.exists() and any(destination.iterdir()):
        raise ExportError(f"{destination} exists, is not empty and is not a Git repository")

    if resume_signature:
        resume_position = next(
            (position for position, revision in enumerate(revisions) if revision.signature == resume_signature),
            None,
        )
        if resume_position is None:
            raise ExportError(f"last exported revision {resume_signature} is not in this branch's history")
        pending = revisions[resume_position + 1:]
    else:
        pending = revisions

    plan = plan_commits(pending, options.squash_auto)
    if options.limit > 0:
        plan = plan[:options.limit]

    print(f"dest: {destination}")
    print(f"repository_id: {repository_id}")
    print(f"revisions_total: {len(revisions)}")
    print(f"revisions_pending: {len(pending)}")

    if options.dry_run:
        print("mode: dry-run")
        print(f"commits_planned: {len(plan)}")
        for revision, folded in plan[:20]:
            first_line = build_commit_message(revision, folded, repository_id).split("\n", 1)[0]
            print(f"plan: r{revision.number} {first_line}")
        if len(plan) > 20:
            print(f"plan_more: {len(plan) - 20}")
        return 0

    if not plan:
        print("mode: up-to-date")
        print("commits_written: 0")
        return 0

    # --- prepare the Git repository ---
    if not has_git:
        destination.mkdir(parents=True, exist_ok=True)
        run_git(destination, "init", "-q", "-b", "main")
    # Blobs are written byte for byte; Git must not rewrite line endings.
    run_git(destination, "config", "core.autocrlf", "false")
    run_git(destination, "config", "core.longpaths", "true")
    if options.lfs and not resume_signature:
        prepare_lfs(destination)
    print(("mode: resume" if resume_signature else "mode: create"))

    # Files whose working-tree copy equals the current revision can be copied from disk.
    current_tree = (lore.tree(current_signature) if current_signature else {})
    dirty_paths = read_dirty_paths(lore)

    previous_tree: dict[str, TreeEntry] = {}
    if resume_signature:
        previous_tree = {
            path: entry for path, entry in lore.tree(resume_signature).items() if not is_excluded(path, patterns)
        }

    excluded_paths: set[str] = set()
    commits_written = 0
    last_revision: LoreRevision | None = None
    message_descriptor, message_name = tempfile.mkstemp(prefix="lore-export-", suffix=".txt")
    # Windows cannot delete a file that is still open, so only the name is kept.
    os.close(message_descriptor)
    message_file = Path(message_name)

    def materialize(path: str, entry: TreeEntry) -> None:
        """Put the content of one tree entry at its place in the Git working tree."""
        output_path = destination / path
        output_path.parent.mkdir(parents=True, exist_ok=True)
        source_path = root / path
        current_entry = current_tree.get(path)
        if (
            current_entry is not None and
            current_entry.address == entry.address and
            path not in dirty_paths and
            source_path.is_file()
        ):
            shutil.copyfile(source_path, output_path)
            return

        if output_path.exists():
            output_path.unlink()
        lore.write_blob(entry.address, output_path)

    try:
        for commit_index, (revision, folded) in enumerate(plan, 1):
            tree: dict[str, TreeEntry] = {}
            for path, entry in lore.tree(revision.signature).items():
                if is_excluded(path, patterns):
                    excluded_paths.add(path)
                else:
                    tree[path] = entry

            changed = [
                (path, entry)
                for path, entry in tree.items()
                if path not in previous_tree or previous_tree[path].address != entry.address
            ]
            removed = [path for path in previous_tree if path not in tree]
            _LOGGER.info(
                "[%d/%d] r%s: %d written, %d removed",
                commit_index,
                len(plan),
                revision.number,
                len(changed),
                len(removed),
            )

            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, options.jobs)) as pool:
                futures = [pool.submit(materialize, path, entry) for path, entry in changed]
                for future in futures:
                    future.result()

            for path in removed:
                remove_with_empty_parents(destination / path, destination)

            if author_override:
                author_name, author_email = author_override
            else:
                author_name = revision.creator or "Unknown"
                safe_name = re.sub(r"[^A-Za-z0-9._-]", "-", author_name)
                author_email = emails_by_name.get(author_name, f"{safe_name}@users.noreply.lore.invalid")
            commit_date = to_git_date(revision.date)
            commit_environment = dict(
                os.environ,
                GIT_AUTHOR_NAME=author_name,
                GIT_AUTHOR_EMAIL=author_email,
                GIT_AUTHOR_DATE=commit_date,
                GIT_COMMITTER_NAME=author_name,
                GIT_COMMITTER_EMAIL=author_email,
                GIT_COMMITTER_DATE=commit_date,
            )

            message_file.write_text(build_commit_message(revision, folded, repository_id), encoding="utf-8")
            run_git(destination, "add", "-A")
            # --allow-empty keeps one commit per planned revision, so a re-run can resume from HEAD's trailer.
            run_git(
                destination,
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--no-verify",
                "--allow-empty",
                "-F",
                str(message_file),
                environment=commit_environment,
            )
            commits_written += 1
            last_revision = revision
            previous_tree = tree
    finally:
        message_file.unlink(missing_ok=True)

    print(f"commits_written: {commits_written}")
    if last_revision:
        print(f"last_revision: r{last_revision.number} {last_revision.signature}")
    for path in sorted(excluded_paths)[:MAX_LISTED_EXCLUDED_PATHS]:
        print(f"excluded_path: {path}")
    if len(excluded_paths) > MAX_LISTED_EXCLUDED_PATHS:
        print(f"excluded_path_more: {len(excluded_paths) - MAX_LISTED_EXCLUDED_PATHS}")
    for path, entry in sorted(previous_tree.items()):
        if entry.size > LARGE_FILE_BYTES:
            print(f"large_file: {entry.size / 1024 / 1024:.1f} {path}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except ExportError as export_error:
        print(f"ERROR: {export_error}", file=sys.stderr)
        sys.exit(1)
