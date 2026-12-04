"""Keep the state of an authoring work, and check its files before each stage of the work.

A work is a folder `.agents/authoring/works/<work-id>/` under the project root,
which is always the current directory. The skills and roles of the pack write
the Markdown files of the work; this script reads them, checks them against the
format of the pack, and is the only writer of `work.json` (the records of the
review, the approval, the grant of an external review and the export) and of
`lease.json` (the session that works on the work). Outside the work folder it
writes only the destination of an export and the temporary folder of a staged
external review.

Usage:

    authoring.py new <work-id> [--title <text>] [--from <draft path>]
    authoring.py list
    authoring.py status <work-id> [--json]
    authoring.py check <work-id> [--stage outline|draft|review|approve]
    authoring.py record-review <work-id>
    authoring.py approve <work-id> --statement <the author's answer>
    authoring.py export <work-id> --to <path> [--overwrite] [--allow-outside]
    authoring.py claim <work-id> [--holder <token>] [--take-over]
    authoring.py release <work-id> --holder <token>
    authoring.py profile-paths
    authoring.py external grant <work-id> --peer <name> --artifacts <draft,intent,...> --statement <text>
    authoring.py external revoke <work-id>
    authoring.py external stage <work-id>
    authoring.py external clean <directory>

The output is plain English text meant for an agent. Exit codes: 0 success,
1 a check failed or the request was refused (each reason on a line that starts
with "refused: "), 2 a usage error.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
import tempfile
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Final

from authoring_files import (
    BRIEF_FILE,
    DRAFT_FILE,
    INTENT_FILE,
    NOTES_FILE,
    OUTLINE_FILE,
    REVIEW_FILE,
    SEVERITY_ERROR,
    SEVERITY_WARNING,
    SOURCES_FILE,
    STAGE_APPROVE,
    STAGE_REVIEW,
    STAGES,
    Finding,
    WorkFiles,
    active_intents,
    chapter_count,
    check_stage,
    check_structure,
    content_hash,
    draft_body,
    draft_character_count,
    draft_leaks,
    load_work_files,
    missing_brief_keys,
    review_evaluation,
    review_head_problems,
    review_severity_counts,
    unconfirmed_intent_count,
    unresolved_findings,
)

# Folder of the pack inside the project root.
AUTHORING_RELATIVE_PATH: Final = Path(".agents") / "authoring"

# Folder of the works inside the project root.
WORKS_RELATIVE_PATH: Final = AUTHORING_RELATIVE_PATH / "works"

# Folder of every pack's project files, where nothing is exported.
AGENTS_RELATIVE_PATH: Final = Path(".agents")

# Shape of a work ID: lowercase letters, digits and hyphens, starting with a letter or a digit, 64 characters at most.
WORK_ID_PATTERN: Final = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")

# Shape of a lease holder token.
HOLDER_PATTERN: Final = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

# Templates that new copies into a work, beside this script so the launcher's copy of the scripts carries them.
TEMPLATES_DIRECTORY: Final = Path(__file__).resolve().parent / "templates"

# Files new copies from the templates, in the order of the work.
TEMPLATE_FILES: Final = (BRIEF_FILE, SOURCES_FILE, INTENT_FILE, OUTLINE_FILE, DRAFT_FILE, NOTES_FILE, REVIEW_FILE)

# State of the work, written by this script only.
WORK_STATE_FILE: Final = "work.json"

# Lease of the session that works on the work, written by this script only.
LEASE_FILE: Final = "lease.json"

# Version of the shape of work.json.
WORK_STATE_VERSION: Final = 1

# Minutes a lease lasts after a claim.
LEASE_MINUTES: Final = 120

# Number of hexadecimal characters of a holder token that claim makes.
HOLDER_TOKEN_LENGTH: Final = 12

# Files whose content the review and the approval are recorded against.
REVIEWED_FILES: Final = (BRIEF_FILE, SOURCES_FILE, INTENT_FILE, DRAFT_FILE, REVIEW_FILE)

# Files that say what may be published, recorded with the grant of an external review.
GRANT_FILES: Final = (BRIEF_FILE, SOURCES_FILE, INTENT_FILE)

# Kinds of files an external review may be given, each the name of a file of the work without ".md".
ARTIFACT_NAMES: Final = ("brief", "sources", "intent", "outline", "draft", "notes", "review")

# Prefix of the temporary folder of a staged external review.
STAGE_PREFIX: Final = "adf-authoring-"

# File that marks a temporary folder as a staged external review, so clean removes nothing else.
STAGE_MARKER_FILE: Final = ".adf-authoring-stage"

# Environment variable that moves the user data area away from its default place.
USER_DATA_VARIABLE: Final = "ADF_HOME"

# Folder of the user data area below the home folder, when the variable is not set.
USER_DATA_DIRECTORY: Final = ".adf"

# Profile of the author, relative to the user data area and to the pack's folder in the project.
PROFILE_RELATIVE_PATH: Final = Path("authoring") / "profile.md"

# State of a record that was never made.
RECORD_NONE: Final = "none"

# State of a record whose files have not changed since.
RECORD_CURRENT: Final = "current"

# State of a record whose files have changed since.
RECORD_STALE: Final = "stale"

# Next step: talk with the author to fill the brief, the sources and the intent.
NEXT_INTERVIEW: Final = "interview"

# Next step: build the outline.
NEXT_OUTLINE: Final = "outline"

# Next step: write the draft.
NEXT_DRAFT: Final = "draft"

# Next step: review the draft and record the review.
NEXT_REVIEW: Final = "review"

# Next step: revise the draft or settle the findings of the current review.
NEXT_REVISE: Final = "revise"

# Next step: ask the author for the approval.
NEXT_APPROVE: Final = "approve"

# Next step: export the approved draft.
NEXT_EXPORT: Final = "export"

# Nothing left to do.
NEXT_DONE: Final = "done"

# Exit code of a request that was refused or a check that failed.
EXIT_REFUSED: Final = 1

# Exit code of a usage error.
EXIT_USAGE: Final = 2


class UsageError(Exception):
    """An argument that the command cannot take. Exit code 2."""


class Refusal(Exception):
    """A request the state of the work does not allow. Exit code 1."""

    def __init__(self, *reasons: str) -> None:
        """Keep the reasons, one per line of the output."""
        super().__init__("; ".join(reasons))

        # Why the request was refused, each printed on its own line.
        self.reasons = reasons


@dataclass
class Work:
    """One work: its ID, its folder and its state."""

    # ID of the work, also the name of its folder.
    work_id: str

    # Folder of the work.
    folder: Path

    # Content of work.json.
    state: dict[str, Any]


def main(arguments: list[str]) -> int:
    """Run one command and return the exit code."""
    parsed_arguments = _build_parser().parse_args(arguments)
    project_root = Path.cwd().resolve()
    try:
        return parsed_arguments.handler(parsed_arguments, project_root)
    except UsageError as usage_error:
        print(f"usage error: {usage_error}", file=sys.stderr)
        return EXIT_USAGE
    except Refusal as refusal:
        for reason in refusal.reasons:
            print(f"refused: {reason}")
        return EXIT_REFUSED


def _build_parser() -> argparse.ArgumentParser:
    """Build the parser of the command line."""
    parser = argparse.ArgumentParser(prog="authoring", description="Keep and check the state of an authoring work.")
    commands = parser.add_subparsers(dest="command", required=True)

    new_parser = commands.add_parser("new", help="create a work from the templates")
    new_parser.add_argument("work_id")
    new_parser.add_argument("--title", default="")
    new_parser.add_argument("--from", dest="origin", default=None, help="an existing draft to copy into draft.md")
    new_parser.set_defaults(handler=_command_new)

    list_parser = commands.add_parser("list", help="list the works and their next step")
    list_parser.set_defaults(handler=_command_list)

    status_parser = commands.add_parser("status", help="show the state of a work and its next step")
    status_parser.add_argument("work_id")
    status_parser.add_argument("--json", dest="is_json", action="store_true")
    status_parser.set_defaults(handler=_command_status)

    check_parser = commands.add_parser("check", help="check the files of a work, and the conditions of a stage")
    check_parser.add_argument("work_id")
    check_parser.add_argument("--stage", choices=STAGES, default=None)
    check_parser.set_defaults(handler=_command_check)

    record_parser = commands.add_parser("record-review", help="record the current review against the current files")
    record_parser.add_argument("work_id")
    record_parser.set_defaults(handler=_command_record_review)

    approve_parser = commands.add_parser("approve", help="record the author's approval")
    approve_parser.add_argument("work_id")
    approve_parser.add_argument("--statement", required=True)
    approve_parser.set_defaults(handler=_command_approve)

    export_parser = commands.add_parser("export", help="write draft.md to its destination")
    export_parser.add_argument("work_id")
    export_parser.add_argument("--to", dest="destination", required=True)
    export_parser.add_argument("--overwrite", dest="should_overwrite", action="store_true")
    export_parser.add_argument("--allow-outside", dest="can_go_outside", action="store_true")
    export_parser.set_defaults(handler=_command_export)

    claim_parser = commands.add_parser("claim", help="take or extend the lease of a work")
    claim_parser.add_argument("work_id")
    claim_parser.add_argument("--holder", default=None)
    claim_parser.add_argument("--take-over", dest="should_take_over", action="store_true")
    claim_parser.set_defaults(handler=_command_claim)

    release_parser = commands.add_parser("release", help="give the lease of a work back")
    release_parser.add_argument("work_id")
    release_parser.add_argument("--holder", required=True)
    release_parser.set_defaults(handler=_command_release)

    profile_parser = commands.add_parser("profile-paths", help="show where the author profiles are")
    profile_parser.set_defaults(handler=_command_profile_paths)

    external_parser = commands.add_parser("external", help="manage the grant of an external review")
    external_commands = external_parser.add_subparsers(dest="external_command", required=True)

    grant_parser = external_commands.add_parser("grant", help="record the author's grant of an external review")
    grant_parser.add_argument("work_id")
    grant_parser.add_argument("--peer", required=True)
    grant_parser.add_argument("--artifacts", required=True)
    grant_parser.add_argument("--statement", required=True)
    grant_parser.set_defaults(handler=_command_external_grant)

    revoke_parser = external_commands.add_parser("revoke", help="remove the grant of an external review")
    revoke_parser.add_argument("work_id")
    revoke_parser.set_defaults(handler=_command_external_revoke)

    stage_parser = external_commands.add_parser("stage", help="copy the granted files into a temporary folder")
    stage_parser.add_argument("work_id")
    stage_parser.set_defaults(handler=_command_external_stage)

    clean_parser = external_commands.add_parser("clean", help="remove a temporary folder made by stage")
    clean_parser.add_argument("directory")
    clean_parser.set_defaults(handler=_command_external_clean)
    return parser


# --------------------------------------------------------------------------
# Commands
# --------------------------------------------------------------------------


def _command_new(arguments: argparse.Namespace, project_root: Path) -> int:
    """Create a work from the templates, optionally from an existing draft that is copied, never moved."""
    work_id = _checked_work_id(arguments.work_id)
    work_folder = project_root / WORKS_RELATIVE_PATH / work_id
    if work_folder.exists():
        raise Refusal(f"work '{work_id}' already exists at {_display_path(work_folder, project_root)}")

    missing_templates = [name for name in TEMPLATE_FILES if not (TEMPLATES_DIRECTORY / name).is_file()]
    if missing_templates:
        raise Refusal(f"the templates of the pack are missing: {', '.join(missing_templates)}")

    origin_path: Path | None = None
    if arguments.origin is not None:
        origin_path = _argument_path(arguments.origin, project_root)
        if not origin_path.is_file():
            raise Refusal(f"the draft to start from does not exist: {arguments.origin}")

        if _is_within(origin_path, project_root / AUTHORING_RELATIVE_PATH):
            pack_folder = AUTHORING_RELATIVE_PATH.as_posix()
            raise Refusal(f"the draft to start from is inside {pack_folder}/: {arguments.origin}")

    work_folder.mkdir(parents=True)
    for template_name in TEMPLATE_FILES:
        (work_folder / template_name).write_bytes((TEMPLATES_DIRECTORY / template_name).read_bytes())

    state: dict[str, Any] = {
        "version": WORK_STATE_VERSION,
        "id": work_id,
        "title": arguments.title.strip(),
        "createdAt": _format_time(_now()),
    }
    if origin_path is not None:
        origin_display = _display_path(origin_path, project_root)
        (work_folder / DRAFT_FILE).write_bytes(origin_path.read_bytes())
        _append_origin_source(work_folder / SOURCES_FILE, origin_display)
        state["origin"] = {"path": origin_display, "sha256": content_hash(origin_path)}

    _write_state(Work(work_id, work_folder, state))
    print(f"created: {_display_path(work_folder, project_root)}")
    if origin_path is not None:
        print(f"origin: {state['origin']['path']} (copied to {DRAFT_FILE}; the original is left as it is)")
    print(f"next: {_next_step(_load_work(project_root, work_id), load_work_files(work_folder))}")
    return 0


def _command_list(_arguments: argparse.Namespace, project_root: Path) -> int:
    """List the works with their next step."""
    works_directory = project_root / WORKS_RELATIVE_PATH
    work_folders = (
        sorted(entry for entry in works_directory.iterdir() if entry.is_dir())
        if works_directory.is_dir()
        else []
    )
    if not work_folders:
        print(f"no works in {WORKS_RELATIVE_PATH.as_posix()}")
        return 0

    for work_folder in work_folders:
        try:
            work = _load_work(project_root, work_folder.name)
        except (Refusal, UsageError) as load_error:
            print(f"{work_folder.name}  (unreadable: {load_error})")
            continue

        next_step = _next_step(work, load_work_files(work.folder))
        print(f"{work.work_id}  next: {next_step}  title: {work.state.get('title') or '(none)'}")
    return 0


def _command_status(arguments: argparse.Namespace, project_root: Path) -> int:
    """Show the state of a work and its next step, as text or as JSON."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    status_report = _status_report(work, project_root)
    if arguments.is_json:
        print(json.dumps(status_report, ensure_ascii=False, indent=2))
    else:
        print(_format_status(status_report))
    return 0


def _command_check(arguments: argparse.Namespace, project_root: Path) -> int:
    """Check the files of a work, and the conditions of a stage when one is given."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    work_files = load_work_files(work.folder)
    findings = check_structure(work_files)
    if arguments.stage is not None:
        findings.extend(check_stage(work_files, arguments.stage))

    if arguments.stage == STAGE_APPROVE:
        findings.extend(_review_record_findings(work))

    errors = [finding for finding in findings if finding.severity == SEVERITY_ERROR]
    warnings = [finding for finding in findings if finding.severity == SEVERITY_WARNING]
    print(f"work: {work.work_id}")
    print(f"stage: {arguments.stage or '(files only)'}")
    for finding in errors:
        print(f"error: {finding.describe()}")
    for finding in warnings:
        print(f"warning: {finding.describe()}")

    verdict = ("failed" if errors else "passed")
    print(f"result: {verdict} ({len(errors)} errors, {len(warnings)} warnings)")
    return (EXIT_REFUSED if errors else 0)


def _command_record_review(arguments: argparse.Namespace, project_root: Path) -> int:
    """Record the review against the current content of the files, when the review is complete."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    work_files = load_work_files(work.folder)
    problems = review_head_problems(work_files)
    problems.extend(
        finding.describe()
        for finding in check_structure(work_files)
        if finding.severity == SEVERITY_ERROR and finding.file_name == REVIEW_FILE
    )
    problems.extend(finding.describe() for finding in check_stage(work_files, STAGE_REVIEW))
    if problems:
        raise Refusal(*problems)

    blocker_count, major_count = unresolved_findings(work_files)
    severity_counts = review_severity_counts(work_files)
    evaluation = review_evaluation(work_files)
    work.state["review"] = {
        "recordedAt": _format_time(_now()),
        "hashes": _current_hashes(work.folder, REVIEWED_FILES),
        "kind": work_files.review.head_values.get("種類", ""),
        "evaluation": evaluation,
        "findings": {
            "total": sum(severity_counts.values()),
            "bySeverity": severity_counts,
            "unresolvedBlocker": blocker_count,
            "unresolvedMajor": major_count,
        },
    }
    _write_state(work)
    print(f"recorded review: {work.work_id}")
    print(f"findings: {sum(severity_counts.values())} (unresolved BLOCKER {blocker_count}, MAJOR {major_count})")
    for evaluation_key, value in evaluation.items():
        print(f"evaluation: {evaluation_key}: {value}")
    return 0


def _command_approve(arguments: argparse.Namespace, project_root: Path) -> int:
    """Record the author's approval, when every condition of the approval holds."""
    statement = arguments.statement.strip()
    if not statement:
        raise UsageError("--statement must carry the author's answer")

    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    problems = _approval_problems(work, load_work_files(work.folder))
    if problems:
        raise Refusal(*problems)

    approved_at = _format_time(_now())
    work.state["approval"] = {
        "approvedAt": approved_at,
        "hashes": _current_hashes(work.folder, REVIEWED_FILES),
        "statement": statement,
    }
    _write_state(work)
    print(f"approved: {work.work_id} at {approved_at}")
    return 0


def _command_export(arguments: argparse.Namespace, project_root: Path) -> int:
    """Write draft.md to its destination, and say whether the exported content is the approved one."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    work_files = load_work_files(work.folder)
    destination_path = _argument_path(arguments.destination, project_root)
    reasons: list[str] = []
    if _is_within(destination_path, project_root / AGENTS_RELATIVE_PATH):
        reasons.append(f"the destination is inside {AGENTS_RELATIVE_PATH.as_posix()}/: {arguments.destination}")
    elif not _is_within(destination_path, project_root) and not arguments.can_go_outside:
        reasons.append(f"the destination is outside the project root (pass --allow-outside): {arguments.destination}")

    if destination_path.is_dir():
        reasons.append(f"the destination is a folder: {arguments.destination}")
    elif destination_path.exists() and not arguments.should_overwrite:
        reasons.append(f"the destination exists (pass --overwrite): {arguments.destination}")

    if not draft_body(work_files):
        reasons.append(f"{DRAFT_FILE} is empty")

    reasons.extend(leak.describe() for leak in draft_leaks(work_files))
    if reasons:
        raise Refusal(*reasons)

    approval_problem = _approval_staleness(work)
    destination_path.parent.mkdir(parents=True, exist_ok=True)
    destination_path.write_bytes((work.folder / DRAFT_FILE).read_bytes())
    destination_display = _display_path(destination_path, project_root)
    work.state["export"] = {
        "path": destination_display,
        "sha256": content_hash(work.folder / DRAFT_FILE),
        "isApproved": approval_problem is None,
        "exportedAt": _format_time(_now()),
    }
    _write_state(work)
    print(f"exported: {destination_display}")
    print(("approved" if approval_problem is None else f"NOT approved: {approval_problem}"))
    return 0


def _command_claim(arguments: argparse.Namespace, project_root: Path) -> int:
    """Take the lease of a work, extend one the holder already has, or take it over from another holder."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    if arguments.holder is not None:
        _check_holder(arguments.holder)

    current_time = _now()
    lease = _read_lease(work.folder)
    holder = arguments.holder or uuid.uuid4().hex[:HOLDER_TOKEN_LENGTH]
    previous_holder = ""
    if lease is not None and _is_lease_alive(lease, current_time) and lease.get("holder") != holder:
        if not arguments.should_take_over:
            raise Refusal(
                f"the work is held by {lease.get('holder')} until {lease.get('expiresAt')} "
                "(pass --take-over to take it)",
            )

        previous_holder = str(lease.get("holder"))

    is_extension = (lease is not None and lease.get("holder") == holder and _is_lease_alive(lease, current_time))
    expires_at = _format_time(current_time + timedelta(minutes=LEASE_MINUTES))
    _write_json_atomically(work.folder / LEASE_FILE, {
        "holder": holder,
        "claimedAt": _format_time(current_time),
        "expiresAt": expires_at,
    })
    print(f"holder: {holder}")
    print(f"expires: {expires_at}")
    if previous_holder:
        print(f"taken over from: {previous_holder}")
    elif is_extension:
        print("extended: the holder already held the lease")
    return 0


def _command_release(arguments: argparse.Namespace, project_root: Path) -> int:
    """Give the lease back, only when the given holder holds it."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    _check_holder(arguments.holder)
    lease = _read_lease(work.folder)
    if lease is None:
        print("released: there was no lease")
        return 0

    if lease.get("holder") != arguments.holder:
        raise Refusal(f"the lease is held by {lease.get('holder')}, not by {arguments.holder}")

    (work.folder / LEASE_FILE).unlink()
    print(f"released: {arguments.holder}")
    return 0


def _command_profile_paths(_arguments: argparse.Namespace, project_root: Path) -> int:
    """Show where the global and the project profile of the author are, and whether they exist."""
    global_path = _user_data_directory() / PROFILE_RELATIVE_PATH
    project_path = project_root / AGENTS_RELATIVE_PATH / PROFILE_RELATIVE_PATH
    for label, profile_path in (("global", global_path), ("project", project_path)):
        print(f"{label}: {profile_path} ({('exists' if profile_path.is_file() else 'missing')})")
    return 0


def _command_external_grant(arguments: argparse.Namespace, project_root: Path) -> int:
    """Record the author's grant to show some files of the work to an external reviewer."""
    peer_name = arguments.peer.strip()
    if not peer_name:
        raise UsageError("--peer must name the external reviewer")

    statement = arguments.statement.strip()
    if not statement:
        raise UsageError("--statement must carry the author's answer")

    artifacts = _parse_artifacts(arguments.artifacts)
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    work.state["external"] = {
        "peer": peer_name,
        "artifacts": artifacts,
        "statement": statement,
        "grantedAt": _format_time(_now()),
        "hashes": _current_hashes(work.folder, GRANT_FILES),
    }
    _write_state(work)
    print(f"granted: {peer_name} may read {', '.join(artifacts)}")
    return 0


def _command_external_revoke(arguments: argparse.Namespace, project_root: Path) -> int:
    """Remove the grant of an external review."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    if work.state.pop("external", None) is None:
        print("revoked: there was no grant")
        return 0

    _write_state(work)
    print(f"revoked: {work.work_id}")
    return 0


def _command_external_stage(arguments: argparse.Namespace, project_root: Path) -> int:
    """Copy the granted files of a work into a new temporary folder for the external reviewer."""
    work = _load_work(project_root, _checked_work_id(arguments.work_id))
    grant = work.state.get("external")
    if not grant:
        raise Refusal("no external review is granted for this work (ask the author, then run external grant)")

    grant_state, changed_files = _record_state(grant, work.folder)
    if grant_state != RECORD_CURRENT:
        raise Refusal(
            f"the grant is stale (changed: {', '.join(changed_files)}); ask the author again, then run external grant",
        )

    stage_directory = Path(tempfile.mkdtemp(prefix=STAGE_PREFIX))
    (stage_directory / STAGE_MARKER_FILE).write_text(f"work: {work.work_id}\n", encoding="utf-8")
    print(f"stage: {stage_directory}")
    print(f"peer: {grant.get('peer')}")
    for artifact_name in grant.get("artifacts", []):
        source_path = work.folder / f"{artifact_name}.md"
        if source_path.is_file():
            shutil.copyfile(source_path, stage_directory / source_path.name)
            print(f"file: {source_path.name}")
    return 0


def _command_external_clean(arguments: argparse.Namespace, _project_root: Path) -> int:
    """Remove a temporary folder made by external stage, and nothing else."""
    stage_directory = Path(arguments.directory).resolve()
    temporary_root = Path(tempfile.gettempdir()).resolve()
    reasons: list[str] = []
    if not stage_directory.is_dir():
        reasons.append(f"not a folder: {arguments.directory}")
    elif not (stage_directory / STAGE_MARKER_FILE).is_file():
        reasons.append(
            f"the folder has no {STAGE_MARKER_FILE}, so external stage did not make it: {arguments.directory}",
        )

    is_inside_temporary_root = (
        _is_within(stage_directory, temporary_root) and
        _normalized(stage_directory) != _normalized(temporary_root)
    )
    if not is_inside_temporary_root:
        reasons.append(f"the folder is not inside the temporary folder {temporary_root}: {arguments.directory}")

    if not stage_directory.name.startswith(STAGE_PREFIX):
        reasons.append(f"the folder's name does not start with {STAGE_PREFIX}: {arguments.directory}")

    if reasons:
        raise Refusal(*reasons)

    shutil.rmtree(stage_directory)
    print(f"removed: {stage_directory}")
    return 0


# --------------------------------------------------------------------------
# Status and the next step
# --------------------------------------------------------------------------


def _status_report(work: Work, project_root: Path) -> dict[str, Any]:
    """Collect the state of a work into one report, shared by the text and the JSON output."""
    work_files = load_work_files(work.folder)
    findings = check_structure(work_files)
    blocker_count, major_count = unresolved_findings(work_files)
    intent_ids = work_files.intent.well_formed_ids()
    active_intent_count = len(active_intents(work_files))
    review_state, review_changes = _record_state(work.state.get("review"), work.folder)
    approval_state, approval_changes = _record_state(work.state.get("approval"), work.folder)
    external_state, external_changes = _record_state(work.state.get("external"), work.folder)
    grant = work.state.get("external") or {}
    export_record = work.state.get("export")
    return {
        "work": work.work_id,
        "title": work.state.get("title", ""),
        "folder": _display_path(work.folder, project_root),
        "origin": work.state.get("origin"),
        "files": {
            "brief": {"exists": work_files.brief.exists, "missingKeys": missing_brief_keys(work_files)},
            "sources": {"count": len(work_files.sources.well_formed_ids())},
            "intent": {
                "count": len(intent_ids),
                "unconfirmed": unconfirmed_intent_count(work_files),
                "rejected": len(intent_ids) - active_intent_count,
            },
            "outline": {"chapters": chapter_count(work_files)},
            "draft": {"exists": work_files.draft_text is not None, "characters": draft_character_count(work_files)},
            "review": {
                "findings": len(work_files.review.well_formed_ids()),
                "unresolvedBlocker": blocker_count,
                "unresolvedMajor": major_count,
            },
        },
        "check": {
            "errors": sum(1 for finding in findings if finding.severity == SEVERITY_ERROR),
            "warnings": sum(1 for finding in findings if finding.severity == SEVERITY_WARNING),
        },
        "review": {"state": review_state, "changed": review_changes},
        "approval": {"state": approval_state, "changed": approval_changes},
        "external": {
            "state": external_state,
            "changed": external_changes,
            "peer": grant.get("peer"),
            "artifacts": grant.get("artifacts", []),
        },
        "export": export_record,
        "lease": _lease_report(work.folder),
        "next": _next_step(work, work_files),
    }


def _format_status(status_report: dict[str, Any]) -> str:
    """Write a status report as aligned plain text lines."""
    files = status_report["files"]
    brief = files["brief"]
    if not brief["exists"]:
        brief_text = f"{BRIEF_FILE} is missing"
    elif brief["missingKeys"]:
        brief_text = f"empty: {', '.join(brief['missingKeys'])}"
    else:
        brief_text = "required keys filled"

    intent = files["intent"]
    review = files["review"]
    unresolved_text = f"BLOCKER {review['unresolvedBlocker']}, MAJOR {review['unresolvedMajor']}"
    origin = status_report["origin"]
    export_record = status_report["export"]
    export_text = RECORD_NONE
    if export_record:
        approval_text = ("approved" if export_record.get("isApproved") else "NOT approved")
        export_text = f"{export_record['path']} ({approval_text})"
    lines = (
        ("work", status_report["work"]),
        ("title", status_report["title"] or "(none)"),
        ("folder", status_report["folder"]),
        ("origin", (origin["path"] if origin else RECORD_NONE)),
        ("brief", brief_text),
        ("sources", str(files["sources"]["count"])),
        ("intents", f"{intent['count']} (unconfirmed {intent['unconfirmed']}, rejected {intent['rejected']})"),
        ("outline", f"{files['outline']['chapters']} chapters"),
        ("draft", f"{files['draft']['characters']} characters"),
        ("findings", f"{review['findings']} (unresolved {unresolved_text})"),
        ("check", f"{status_report['check']['errors']} errors, {status_report['check']['warnings']} warnings"),
        ("review", _describe_record(status_report["review"])),
        ("approval", _describe_record(status_report["approval"])),
        ("external", _describe_external(status_report["external"])),
        ("export", export_text),
        ("lease", _describe_lease(status_report["lease"])),
        ("next", status_report["next"]),
    )
    return "\n".join(f"{label:<9}: {value}" for label, value in lines)


def _describe_record(record_report: dict[str, Any]) -> str:
    """Write the state of a record: none, current, or stale with the files that changed."""
    if record_report["state"] == RECORD_STALE:
        return f"{RECORD_STALE} (changed: {', '.join(record_report['changed'])})"

    return record_report["state"]


def _describe_external(external_report: dict[str, Any]) -> str:
    """Write the state of the grant of an external review, with its peer and files when there is one."""
    if external_report["state"] == RECORD_NONE:
        return RECORD_NONE

    return f"{_describe_record(external_report)} ({external_report['peer']}: {', '.join(external_report['artifacts'])})"


def _describe_lease(lease_report: dict[str, Any]) -> str:
    """Write the state of the lease."""
    if lease_report["state"] == "held":
        return f"held by {lease_report['holder']} until {lease_report['expiresAt']}"

    if lease_report["state"] == "expired":
        return f"free (the lease of {lease_report['holder']} expired at {lease_report['expiresAt']})"

    return "free"


def _next_step(work: Work, work_files: WorkFiles) -> str:
    """Decide the next step of a work from its files and its records.

    A work made from an existing draft that has no intent yet goes straight to
    the review: the draft alone can be reviewed.
    """
    has_draft = bool(draft_body(work_files))
    is_draft_only_work = (work.state.get("origin") is not None and has_draft and not active_intents(work_files))
    if not is_draft_only_work:
        if missing_brief_keys(work_files) or not active_intents(work_files):
            return NEXT_INTERVIEW

        if chapter_count(work_files) == 0:
            return NEXT_OUTLINE

        if not has_draft:
            return NEXT_DRAFT

    review_state, _review_changes = _record_state(work.state.get("review"), work.folder)
    if review_state != RECORD_CURRENT:
        return NEXT_REVIEW

    if _approval_problems(work, work_files):
        return NEXT_REVISE

    if _approval_staleness(work) is not None:
        return NEXT_APPROVE

    export_record = work.state.get("export")
    if not export_record or export_record.get("sha256") != content_hash(work.folder / DRAFT_FILE):
        return NEXT_EXPORT

    return NEXT_DONE


# --------------------------------------------------------------------------
# Records: the review, the approval, the grant
# --------------------------------------------------------------------------


def _current_hashes(work_folder: Path, file_names: tuple[str, ...]) -> dict[str, str | None]:
    """Return the hash of each named file of a work, None for a file that does not exist."""
    return {file_name: content_hash(work_folder / file_name) for file_name in file_names}


def _record_state(record: dict[str, Any] | None, work_folder: Path) -> tuple[str, list[str]]:
    """Compare the hashes of a record with the files now, and return its state and the files that changed."""
    if not record:
        return (RECORD_NONE, [])

    recorded_hashes: dict[str, str | None] = record.get("hashes", {})
    changed_files = [
        file_name
        for file_name, recorded_hash in recorded_hashes.items()
        if content_hash(work_folder / file_name) != recorded_hash
    ]
    return ((RECORD_STALE if changed_files else RECORD_CURRENT), changed_files)


def _review_record_findings(work: Work) -> list[Finding]:
    """Return an error when no review is recorded, or when the recorded one no longer matches the files."""
    review_state, changed_files = _record_state(work.state.get("review"), work.folder)
    if review_state == RECORD_NONE:
        return [Finding(SEVERITY_ERROR, WORK_STATE_FILE, "review", "no review is recorded (run record-review)")]

    if review_state == RECORD_STALE:
        message = f"the recorded review is stale (changed: {', '.join(changed_files)})"
        return [Finding(SEVERITY_ERROR, WORK_STATE_FILE, "review", message)]

    return []


def _approval_problems(work: Work, work_files: WorkFiles) -> list[str]:
    """Return every reason the author cannot approve the work now; an empty list when the approval can be recorded."""
    findings = [finding for finding in check_structure(work_files) if finding.severity == SEVERITY_ERROR]
    findings.extend(check_stage(work_files, STAGE_APPROVE))
    findings.extend(_review_record_findings(work))
    return [finding.describe() for finding in findings]


def _approval_staleness(work: Work) -> str | None:
    """Return why the recorded approval does not cover the files now, or None when it does."""
    approval_state, changed_files = _record_state(work.state.get("approval"), work.folder)
    if approval_state == RECORD_NONE:
        return "no approval is recorded"

    if approval_state == RECORD_STALE:
        return f"the approval is stale (changed: {', '.join(changed_files)})"

    return None


# --------------------------------------------------------------------------
# Lease
# --------------------------------------------------------------------------


def _read_lease(work_folder: Path) -> dict[str, Any] | None:
    """Return the lease of a work, or None when there is none or it cannot be read."""
    lease_path = work_folder / LEASE_FILE
    if not lease_path.is_file():
        return None

    try:
        lease = json.loads(lease_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None

    return (lease if isinstance(lease, dict) else None)


def _is_lease_alive(lease: dict[str, Any], current_time: datetime) -> bool:
    """Return whether a lease has not expired. A lease without a readable expiry is treated as expired."""
    expires_at = _parse_time(str(lease.get("expiresAt", "")))
    return (expires_at is not None and expires_at > current_time)


def _lease_report(work_folder: Path) -> dict[str, Any]:
    """Return the state of the lease of a work: free, held or expired, with its holder and expiry."""
    lease = _read_lease(work_folder)
    if lease is None:
        return {"state": "free", "holder": None, "expiresAt": None}

    lease_state = ("held" if _is_lease_alive(lease, _now()) else "expired")
    return {"state": lease_state, "holder": lease.get("holder"), "expiresAt": lease.get("expiresAt")}


def _check_holder(holder: str) -> None:
    """Refuse a holder token that is not letters, digits, dots, underscores and hyphens."""
    if not HOLDER_PATTERN.match(holder):
        raise UsageError(f"--holder must be 1 to 64 letters, digits, '.', '_' or '-': {holder!r}")


# --------------------------------------------------------------------------
# Work folders and state
# --------------------------------------------------------------------------


def _checked_work_id(work_id: str) -> str:
    """Return a work ID, or raise a usage error when it does not have the shape of one."""
    if not WORK_ID_PATTERN.match(work_id):
        raise UsageError(
            f"invalid work ID {work_id!r}: use lowercase letters, digits and hyphens, starting with a letter or a "
            "digit, 64 characters at most",
        )

    return work_id


def _load_work(project_root: Path, work_id: str) -> Work:
    """Read the state of a work, or refuse when the work does not exist or its state cannot be read."""
    work_folder = project_root / WORKS_RELATIVE_PATH / _checked_work_id(work_id)
    state_path = work_folder / WORK_STATE_FILE
    if not state_path.is_file():
        raise Refusal(f"no work '{work_id}' in {WORKS_RELATIVE_PATH.as_posix()} (run new to create it)")

    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as read_error:
        raise Refusal(f"{_display_path(state_path, project_root)} cannot be read: {read_error}") from read_error

    if not isinstance(state, dict):
        raise Refusal(f"{_display_path(state_path, project_root)} is not a JSON object")

    return Work(work_id, work_folder, state)


def _write_state(work: Work) -> None:
    """Write work.json of a work."""
    _write_json_atomically(work.folder / WORK_STATE_FILE, work.state)


def _write_json_atomically(target_path: Path, content: dict[str, Any]) -> None:
    """Write JSON to a temporary file beside the target, then put it in place, so a reader never sees half a file."""
    file_descriptor, temporary_name = tempfile.mkstemp(
        prefix=f".{target_path.stem}-",
        suffix=".tmp",
        dir=target_path.parent,
    )
    try:
        with os.fdopen(file_descriptor, "w", encoding="utf-8", newline="\n") as temporary_file:
            temporary_file.write(json.dumps(content, ensure_ascii=False, indent=2) + "\n")
        os.replace(temporary_name, target_path)
    except BaseException:
        # Whatever stopped the write, the temporary file must not stay behind in the work folder.
        Path(temporary_name).unlink(missing_ok=True)
        raise


def _append_origin_source(sources_path: Path, origin_display: str) -> None:
    """Add the existing draft a work was made from to its sources, as S-01."""
    sources_text = sources_path.read_text(encoding="utf-8")
    separator = ("" if sources_text.endswith("\n") else "\n")
    origin_source = (
        "\n## S-01 既存の原稿\n"
        "- 種類: 既存原稿\n"
        f"- 参照先: {origin_display}\n"
        "- 裏付けるもの: 既存の原稿\n"
        "- 由来: 未確認\n"
        "- 公開: 未確認\n"
        "- 確認: 未確認\n"
    )
    with sources_path.open("w", encoding="utf-8", newline="\n") as sources_file:
        sources_file.write(sources_text + separator + origin_source)


def _parse_artifacts(artifacts_text: str) -> list[str]:
    """Split the kinds of files of a grant, and refuse an empty list or a kind that is not a file of a work."""
    artifacts: list[str] = []
    for element in artifacts_text.split(","):
        artifact_name = element.strip()
        if not artifact_name or artifact_name in artifacts:
            continue

        if artifact_name not in ARTIFACT_NAMES:
            raise UsageError(f"unknown artifact {artifact_name!r}: choose from {', '.join(ARTIFACT_NAMES)}")

        artifacts.append(artifact_name)

    if not artifacts:
        raise UsageError(f"--artifacts must name at least one of {', '.join(ARTIFACT_NAMES)}")

    return artifacts


# --------------------------------------------------------------------------
# Paths and time
# --------------------------------------------------------------------------


def _user_data_directory() -> Path:
    """Return the user data area: ADF_HOME when it is set, otherwise .adf in the home folder."""
    configured_directory = os.environ.get(USER_DATA_VARIABLE, "").strip()
    if configured_directory:
        return Path(configured_directory).expanduser()

    return Path.home() / USER_DATA_DIRECTORY


def _argument_path(path_text: str, project_root: Path) -> Path:
    """Return the absolute form of a path given on the command line, relative paths taken from the project root."""
    given_path = Path(path_text).expanduser()
    absolute_path = (given_path if given_path.is_absolute() else project_root / given_path)
    return absolute_path.resolve()


def _normalized(path: Path) -> str:
    """Return a path as a text that compares equal for the same place, whatever the case on Windows."""
    return os.path.normcase(os.path.abspath(path))


def _is_within(path: Path, directory: Path) -> bool:
    """Return whether a path is the directory itself or below it."""
    normalized_path = _normalized(path.resolve())
    normalized_directory = _normalized(directory.resolve())
    try:
        return os.path.commonpath((normalized_path, normalized_directory)) == normalized_directory
    except ValueError:
        # Paths on different drives have no common path.
        return False


def _display_path(path: Path, project_root: Path) -> str:
    """Return a path relative to the project root with forward slashes when it is inside, otherwise absolute."""
    if _is_within(path, project_root):
        return Path(os.path.relpath(path.resolve(), project_root)).as_posix()

    return str(path)


def _now() -> datetime:
    """Return the current time in UTC, to the second."""
    return datetime.now(timezone.utc).replace(microsecond=0)


def _format_time(moment: datetime) -> str:
    """Write a time in UTC as ISO 8601 with a Z."""
    return moment.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _parse_time(time_text: str) -> datetime | None:
    """Read a time written by _format_time, or return None when the text is not one."""
    try:
        return datetime.strptime(time_text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


if __name__ == "__main__":
    for standard_stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(standard_stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")

    sys.exit(main(sys.argv[1:]))
