"""Sync the person's repositories by hand, or rehearse a sync.

Usage:
    autosync.py                     sync every repository named in the settings
    autosync.py --dry-run           report what a sync would commit and hold back
    autosync.py --repo PATH ...     work on the given repositories instead

A repository given with --repo is handled as its entry in the settings says, or,
when the settings do not name it, committed and not pushed.

The rehearsal commits nothing and leaves the index as it is. It prints the paths
a sync would commit and the paths it would hold back, never their content.

Exit codes:
    0 = every repository was synced or rehearsed, or had nothing to sync
    1 = at least one repository could not be handled, or no repository was named
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Final

import sync_procedure
from sync_settings import SyncTarget, configured_targets, default_target

# Exit code when every repository was handled.
EXIT_SUCCESS: Final = 0

# Exit code when a repository could not be handled, or none was named.
EXIT_FAILURE: Final = 1

# Outcomes that count as a repository that could not be handled.
_FAILED_OUTCOMES: Final = frozenset(
    (
        sync_procedure.OUTCOME_NOT_A_REPOSITORY,
        sync_procedure.OUTCOME_STATUS_FAILED,
        sync_procedure.OUTCOME_LEASE_FAILED,
        sync_procedure.OUTCOME_INDEX_LOCKED,
        sync_procedure.OUTCOME_ADD_FAILED,
        sync_procedure.OUTCOME_GUARD_FAILED,
        sync_procedure.OUTCOME_COMMIT_FAILED,
        sync_procedure.OUTCOME_PUSH_FAILED,
    )
)

# Most paths of one kind that are printed for a repository.
_SHOWN_PATH_LIMIT: Final = 200


def _is_same_path(first_path: Path, second_path: Path) -> bool:
    """Return whether two paths name the same folder."""
    try:
        return os.path.samefile(first_path, second_path)
    except OSError:
        return os.path.normcase(os.path.abspath(first_path)) == os.path.normcase(os.path.abspath(second_path))


def selected_targets(repository_arguments: list[str], configured: list[SyncTarget]) -> list[SyncTarget]:
    """Return the repositories to work on: the configured ones, or the given ones with their configured handling."""
    if not repository_arguments:
        return configured

    targets: list[SyncTarget] = []
    for repository_argument in repository_arguments:
        repository_path = Path(repository_argument).expanduser().absolute()
        configured_target = next(
            (target for target in configured if _is_same_path(target.path, repository_path)),
            None,
        )
        targets.append(configured_target or default_target(repository_path))

    return targets


def _print_paths(title: str, paths: list[str]) -> None:
    """Print one kind of paths of a repository, with their number."""
    if not paths:
        return

    print(f"  {title}: {len(paths)}")
    for path in paths[:_SHOWN_PATH_LIMIT]:
        print(f"    {path.encode('utf-8', 'backslashreplace').decode('utf-8')}")

    if len(paths) > _SHOWN_PATH_LIMIT:
        print(f"    ... and {len(paths) - _SHOWN_PATH_LIMIT} more")


def print_report(target: SyncTarget, report: sync_procedure.SyncReport, is_rehearsal: bool) -> None:
    """Print what was done, or would be done, to a repository."""
    detail_text = (f" ({report.detail})" if report.detail else "")
    push_text = ("pushed" if target.is_pushed else "not pushed")
    print(f"{target.path}: {report.outcome}{detail_text} [{push_text}]")
    _print_paths(("would commit" if is_rehearsal else "committed"), report.committed_paths)
    _print_paths("held back as credential material", report.secret_paths)
    _print_paths("held back as runtime output", report.runtime_output_paths)
    _print_paths("held back for their size", report.oversized_paths)
    _print_paths("left out because git cannot read them", report.unreadable_paths)


def main() -> int:
    """Sync or rehearse the selected repositories, and print what happened to each."""
    parser = argparse.ArgumentParser(description="Commit and push the repositories the person keeps.")
    parser.add_argument("--repo", action="append", default=[], help="Repository to work on. Repeatable.")
    parser.add_argument("--dry-run", action="store_true", help="Report what a sync would do, and change nothing.")
    arguments = parser.parse_args()

    # A path may hold characters the console's encoding lacks. Printing it must not end the run.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")

    targets = selected_targets(arguments.repo, configured_targets())
    if not targets:
        print("No repository is named: the settings name none, and --repo was not given.", file=sys.stderr)
        return EXIT_FAILURE

    has_failure = False
    for target in targets:
        report = (
            sync_procedure.rehearse_repository(target) if arguments.dry_run else
            sync_procedure.sync_repository(target)
        )
        print_report(target, report, arguments.dry_run)
        has_failure = has_failure or report.outcome in _FAILED_OUTCOMES

    return (EXIT_FAILURE if has_failure else EXIT_SUCCESS)


if __name__ == "__main__":
    sys.exit(main())
