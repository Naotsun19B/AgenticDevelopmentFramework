"""Commit what changed in one repository, and push it, without anybody watching.

The order of the steps is the point:

1. Nothing changed: stop. This is the usual case, and it costs one git command.
2. Take the lease on the index when sessions are coordinated; stand down when
   another session holds it, and when the coordinator is installed but cannot
   be asked.
3. Stage everything. A file git cannot read (a socket, a file another process
   holds) is left out, and the rest goes on: one such file must not stop every
   sync from then on.
4. Take credential material out of the index again, and with it every file over
   the size limit, whose content is not read. When the index cannot be
   inspected, or something flagged cannot be taken out, commit nothing and
   empty the index, so that a commit made by hand afterwards does not pick up
   what was never inspected: the next sync tries again. A leaked secret cannot
   be taken back.
5. Take runtime output that is new out of the index. When this inspection
   fails, go on: a stray log can be untracked later.
6. Commit what is left, and push it when the repository is set to be pushed.
7. Give the lease back, on every way out.

The rehearsal runs steps 3 to 5 against a copy of the index and reports what a
sync would commit and hold back. It commits nothing and leaves the real index
as it is.
"""

from __future__ import annotations

import re
import shutil
import tempfile
from dataclasses import dataclass, field, replace
from datetime import datetime
from pathlib import Path
from typing import Final

import index_lease
import index_lock
import noise_guard
import secret_guard
import sync_log
from git_repository import GitCommandError, GitRepository
from sync_settings import SyncTarget

# The path is not the top of a git working tree.
OUTCOME_NOT_A_REPOSITORY: Final = "not-a-repository"

# Nothing changed since the last commit.
OUTCOME_CLEAN: Final = "clean"

# Another session holds the lease on the index.
OUTCOME_BUSY: Final = "busy"

# The session coordinator is installed and could not be asked for the lease, so nothing was done.
OUTCOME_LEASE_FAILED: Final = "lease-failed"

# A lock a git process may still hold is on the index.
OUTCOME_INDEX_LOCKED: Final = "index-locked"

# The state of the working tree could not be read.
OUTCOME_STATUS_FAILED: Final = "status-failed"

# Staging failed.
OUTCOME_ADD_FAILED: Final = "add-failed"

# The staged content could not be cleared of credential material, so nothing was committed.
OUTCOME_GUARD_FAILED: Final = "guard-failed"

# Everything that changed was held back.
OUTCOME_NOTHING_STAGED: Final = "nothing-staged"

# Committing failed.
OUTCOME_COMMIT_FAILED: Final = "commit-failed"

# A commit was made and the repository is not set to be pushed.
OUTCOME_COMMITTED: Final = "committed"

# A commit was made and pushed.
OUTCOME_PUSHED: Final = "pushed"

# A commit was made and pushing it failed. It stays in the repository and goes out with a later push.
OUTCOME_PUSH_FAILED: Final = "push-failed"

# The rehearsal ran to its end.
OUTCOME_REHEARSED: Final = "rehearsed"

# Event of the log for credential material that was held back.
_EVENT_HELD_BACK_SECRETS: Final = "held-back-secret"

# Event of the log for runtime output that was held back.
_EVENT_HELD_BACK_RUNTIME_OUTPUT: Final = "held-back-runtime-output"

# Event of the log for files over the size limit that were held back.
_EVENT_HELD_BACK_OVERSIZED: Final = "held-back-oversized"

# Event of the log for an inspection of runtime output that failed and was skipped.
_EVENT_NOISE_GUARD_FAILED: Final = "noise-guard-failed"

# Event of the log for files git could not read while staging, which were left out.
_EVENT_ADD_INCOMPLETE: Final = "add-incomplete"

# How git names a file it could not read while staging. The paths are taken from what git printed
# to be shown and logged, and for nothing else: what the sync does next depends on exit codes.
_UNREADABLE_FILE_PATTERN: Final = re.compile(rb"unable to index file '(.*)'")

# Event of the log for a lock that was removed from the index.
_EVENT_LOCK_REMOVED: Final = "index-lock-removed"

# Outcomes that are not worth a line in the log: they are what most syncs end with.
_UNLOGGED_OUTCOMES: Final = frozenset((OUTCOME_CLEAN, OUTCOME_BUSY, OUTCOME_REHEARSED))

# Outcomes in which a commit was made. Each is an occurrence, and gets a line of its own.
_COMMIT_OUTCOMES: Final = frozenset((OUTCOME_COMMITTED, OUTCOME_PUSHED, OUTCOME_PUSH_FAILED))

# Bytes in a megabyte.
_BYTES_PER_MEGABYTE: Final = 1024 * 1024


@dataclass(frozen=True)
class SyncReport:
    """What a sync, or a rehearsal of one, did to a repository."""

    # How it ended: one of the outcomes above.
    outcome: str

    # More about the outcome: an exit code, or what could not be done.
    detail: str = ""

    # Paths that went into the commit, or would go into it.
    committed_paths: list[str] = field(default_factory=list)

    # Paths held back as credential material.
    secret_paths: list[str] = field(default_factory=list)

    # Paths held back as runtime output.
    runtime_output_paths: list[str] = field(default_factory=list)

    # Paths held back for their size.
    oversized_paths: list[str] = field(default_factory=list)

    # Paths git could not read, which were left out.
    unreadable_paths: list[str] = field(default_factory=list)


@dataclass(frozen=True)
class StagingResult:
    """How staging everything ended."""

    # Exit code of git. It is not 0 when a file was left out, and when nothing could be staged at all.
    exit_code: int

    # Paths git said it could not read.
    unreadable_paths: list[str]


def commit_message(target: SyncTarget, moment: datetime) -> str:
    """Return the message of a sync's commit: the target's text and the local time with its offset."""
    offset_text = moment.strftime("%z")
    return f"{target.message} ({moment.strftime('%Y-%m-%d %H:%M:%S')} {offset_text[:3]}:{offset_text[3:]})"


def _detail_of_failure(error: GitCommandError) -> str:
    """Return a failed git command as a detail: its name and exit code, and nothing it printed."""
    return f"git {error.git_arguments[0]} exit {error.exit_code}"


def unreadable_paths_of(error_output: bytes) -> list[str]:
    """Return the paths git named as unreadable in what it printed while staging."""
    return sorted(
        match.group(1).decode("utf-8", "backslashreplace")
        for match in _UNREADABLE_FILE_PATTERN.finditer(error_output)
    )


def _stage_everything(repository: GitRepository) -> StagingResult:
    """Stage every change git can read. Raises GitCommandError when git cannot be run."""
    completed_process = repository.run("add", "-A", "--ignore-errors")
    return StagingResult(
        exit_code=completed_process.returncode,
        unreadable_paths=unreadable_paths_of(completed_process.stderr),
    )


def _hold_back(repository: GitRepository, target: SyncTarget, is_logged: bool) -> SyncReport:
    """Take out of the index what must not or should not be committed, and report what is left in it.

    Raises GitCommandError when the index cannot be cleared of credential material.
    """
    repository_name = target.path.name
    secret_findings = secret_guard.secret_findings(repository, target.maximum_file_bytes)
    secret_paths = secret_findings.sensitive_paths
    if secret_paths or secret_findings.oversized_paths:
        repository.unstage(secret_paths + secret_findings.oversized_paths)
        if is_logged and secret_paths:
            sync_log.append_condition(repository_name, _EVENT_HELD_BACK_SECRETS, sync_log.detail_of_paths(secret_paths))

        # Taking a path out can fail without git saying so in a way worth trusting. Look again; the
        # content already found clean is not read a second time.
        second_findings = secret_guard.secret_findings(
            repository,
            target.maximum_file_bytes,
            secret_findings.clean_blob_ids,
        )
        if second_findings.sensitive_paths or second_findings.oversized_paths:
            raise GitCommandError(("restore", "--staged"), None)

    runtime_output_paths: list[str] = []
    oversized_paths = secret_findings.oversized_paths
    try:
        findings = noise_guard.noise_findings(repository, target.maximum_file_bytes)
        repository.unstage(findings.runtime_output_paths + findings.oversized_paths)
        runtime_output_paths = findings.runtime_output_paths
        oversized_paths = sorted(oversized_paths + findings.oversized_paths)
    except GitCommandError as error:
        if is_logged:
            sync_log.append_condition(repository_name, _EVENT_NOISE_GUARD_FAILED, _detail_of_failure(error))

    if is_logged and runtime_output_paths:
        detail = sync_log.detail_of_paths(runtime_output_paths)
        sync_log.append_condition(repository_name, _EVENT_HELD_BACK_RUNTIME_OUTPUT, detail)

    if is_logged and oversized_paths:
        megabytes = target.maximum_file_bytes // _BYTES_PER_MEGABYTE
        detail = f"over {megabytes} MB, {sync_log.detail_of_paths(oversized_paths)}"
        sync_log.append_condition(repository_name, _EVENT_HELD_BACK_OVERSIZED, detail)

    return SyncReport(
        outcome=OUTCOME_NOTHING_STAGED,
        committed_paths=sorted(entry.path for entry in repository.staged_entries("ACDMRT")),
        secret_paths=secret_paths,
        runtime_output_paths=runtime_output_paths,
        oversized_paths=oversized_paths,
    )


def _stage_commit_push(repository: GitRepository, target: SyncTarget) -> SyncReport:
    """Run the steps from staging to pushing. The caller holds the lease, or goes without one."""
    lock_state = index_lock.clear_stale_lock(repository)
    if lock_state == index_lock.LOCK_PRESENT:
        return SyncReport(outcome=OUTCOME_INDEX_LOCKED)

    if lock_state == index_lock.LOCK_REMOVED:
        sync_log.append_line(target.path.name, _EVENT_LOCK_REMOVED)

    try:
        staging = _stage_everything(repository)
    except GitCommandError as error:
        return SyncReport(outcome=OUTCOME_ADD_FAILED, detail=_detail_of_failure(error))

    if staging.exit_code != 0:
        detail = f"exit {staging.exit_code}, {sync_log.detail_of_paths(staging.unreadable_paths)}"
        sync_log.append_condition(target.path.name, _EVENT_ADD_INCOMPLETE, detail)

    try:
        held_back = replace(
            _hold_back(repository, target, is_logged=True),
            unreadable_paths=staging.unreadable_paths,
        )
        if not repository.has_staged_changes():
            return (
                replace(held_back, outcome=OUTCOME_ADD_FAILED, detail=f"git add exit {staging.exit_code}")
                if staging.exit_code != 0 else
                held_back
            )
    except GitCommandError as error:
        repository.unstage_everything()
        return SyncReport(outcome=OUTCOME_GUARD_FAILED, detail=_detail_of_failure(error))

    try:
        repository.output("commit", "--quiet", "--message", commit_message(target, datetime.now().astimezone()))
    except GitCommandError as error:
        return replace(held_back, outcome=OUTCOME_COMMIT_FAILED, detail=_detail_of_failure(error))

    if not target.is_pushed:
        return replace(held_back, outcome=OUTCOME_COMMITTED)

    try:
        repository.output("push", "--quiet")
    except GitCommandError as error:
        return replace(held_back, outcome=OUTCOME_PUSH_FAILED, detail=_detail_of_failure(error))

    return replace(held_back, outcome=OUTCOME_PUSHED)


def _log_report(target: SyncTarget, report: SyncReport) -> None:
    """Add the line for how a sync ended."""
    if report.outcome in _UNLOGGED_OUTCOMES:
        return

    if report.outcome in _COMMIT_OUTCOMES:
        detail = " ".join(part for part in (f"{len(report.committed_paths)} paths", report.detail) if part)
        sync_log.append_line(target.path.name, report.outcome, detail)
        return

    sync_log.append_condition(target.path.name, report.outcome, report.detail)


def sync_repository(target: SyncTarget) -> SyncReport:
    """Commit what changed in the target's repository and push it, and return what was done."""
    repository = GitRepository(target.path)
    if not target.path.is_dir() or not repository.is_top_of_work_tree():
        report = SyncReport(outcome=OUTCOME_NOT_A_REPOSITORY)
        _log_report(target, report)
        return report

    try:
        if not repository.has_changes():
            return SyncReport(outcome=OUTCOME_CLEAN)
    except GitCommandError as error:
        report = SyncReport(outcome=OUTCOME_STATUS_FAILED, detail=_detail_of_failure(error))
        _log_report(target, report)
        return report

    holder = index_lease.lease_holder()
    lease_answer = index_lease.acquire_index(target.path, holder)
    if lease_answer.state == index_lease.LEASE_BUSY:
        return SyncReport(outcome=OUTCOME_BUSY)

    # The changes stay in the working tree, and the next sync tries again. While the coordinator keeps
    # failing the same way, the log gets one line a day.
    if lease_answer.state == index_lease.LEASE_FAILED:
        report = SyncReport(outcome=OUTCOME_LEASE_FAILED, detail=lease_answer.detail)
        _log_report(target, report)
        return report

    try:
        report = _stage_commit_push(repository, target)
    finally:
        if lease_answer.state == index_lease.LEASE_HELD:
            index_lease.release_index(target.path, holder)

    _log_report(target, report)
    return report


def rehearse_repository(target: SyncTarget) -> SyncReport:
    """Report what a sync of the target's repository would commit and hold back, without touching its index.

    The files are staged into a copy of the index. Their content is written to the repository's object
    store on the way, as loose objects nothing refers to; git removes those on its own in time.
    """
    repository = GitRepository(target.path)
    if not target.path.is_dir() or not repository.is_top_of_work_tree():
        return SyncReport(outcome=OUTCOME_NOT_A_REPOSITORY)

    with tempfile.TemporaryDirectory(prefix="dotdir-autosync-") as scratch_directory:
        try:
            real_index_text = repository.output("rev-parse", "--git-path", "index").decode("utf-8").strip()
            real_index = repository.path / real_index_text
            index_copy = Path(scratch_directory) / "index"
            if real_index.is_file():
                shutil.copyfile(real_index, index_copy)

            rehearsal = GitRepository(target.path, index_file=index_copy)
            staging = _stage_everything(rehearsal)
            held_back = replace(
                _hold_back(rehearsal, target, is_logged=False),
                unreadable_paths=staging.unreadable_paths,
            )
        except (GitCommandError, OSError, UnicodeDecodeError) as error:
            detail = (_detail_of_failure(error) if isinstance(error, GitCommandError) else type(error).__name__)
            return SyncReport(outcome=OUTCOME_GUARD_FAILED, detail=detail)

    return replace(held_back, outcome=OUTCOME_REHEARSED)
