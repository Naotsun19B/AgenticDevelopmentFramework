"""Track Understanding Sync checkpoints in a feature's Understanding.md.

An Understanding Sync is the check after an implementation round and before the
test round. A quiz aligns the human's memory with what was agreed at design time,
and the implementation is compared with that agreement. The agreement is the
reference: an answer that differs from it leads to a review of the past decision,
never to a change of the implementation. This script owns the state of those
checkpoints; choosing, asking and judging the questions stay with the skills.

Implementation rounds do not commit, so a commit range cannot tell one round
from the next, and neither can the plain working tree diff: it still holds the
fixes of the test round before. `begin` therefore records a baseline when a round
starts (the HEAD commit, a hash of every uncommitted file, the finished tasks, the
highest decision number, the Behavior revision rows) and `close` freezes what
changed since then. Other sessions may edit the same repository, so the changed
files are evidence for the reader, not the scope itself: the tasks and decisions
say which of them belong to the round.

A test round fixes what it finds without being an implementation round, so most
of its changes are not worth a question. It gets a checkpoint of its own all the
same, and `close` settles that checkpoint without asking when no entry of the
decision log changed the behavior or asks for a check. The same rule therefore
holds for every skill that closes a checkpoint.

Sending a mismatch back to implementation does not settle it. `begin` only links
the new round to the mismatch; the checkpoint stays needs-resolution until the
fix round has ended and the mismatch was seen to be gone.

Run from the project root, as the registry script is:

  begin FEATURE [--retroactive] [--round implement|test]
                                           open a checkpoint for a round (idempotent)
  close FEATURE                            freeze the oldest open checkpoint, print its scope
  record FEATURE R-### --body-file PATH    append the questions and answers
  set FEATURE R-### STATE [--reason TEXT] [--route implement|decide]
  gate FEATURE                             read-only: exit 0 when the test round may start

Exit codes: 0 success, 1 gate not passed, 2 usage or state error.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Final

from workflow_paths import LEGACY_ROOT, MODERN_ROOT, child, workflow_path

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

DOCUMENT_NAME: Final = "Understanding.md"

# Feature documents the scope of a round is read from.
_TASKS_DOCUMENT_NAME: Final = "Tasks.md"

_DECISIONS_DOCUMENT_NAME: Final = "Decisions.md"

_BEHAVIOR_DOCUMENT_NAME: Final = "Behavior.md"

# The implementation round is open; its scope is not frozen yet.
STATE_RUNNING: Final = "running"

# The round ended and the checkpoint waits to be presented.
STATE_PENDING: Final = "pending"

# Questions were answered and every difference was settled.
STATE_COMPLETED: Final = "completed"

# The human chose to skip. This is not a failure or a refusal of the work.
STATE_SKIPPED: Final = "skipped"

# Nothing in the round was worth a question; the reason is mandatory.
STATE_AUTO_PASSED: Final = "auto-passed"

# A difference is unsettled, and the test round must not start over it.
STATE_NEEDS_RESOLUTION: Final = "needs-resolution"

# The human moved on with a difference unsettled; the completion report must show it.
STATE_DEFERRED: Final = "deferred"

# The kinds of round a checkpoint can belong to.
ORIGIN_IMPLEMENT: Final = "implement"

ORIGIN_TEST: Final = "test"

ROUTE_IMPLEMENT: Final = "implement"

ROUTE_DECIDE: Final = "decide"

# Every state a checkpoint may move to with `set`, by the state it is in.
_ALLOWED_TRANSITIONS: Final = {
    STATE_PENDING: (STATE_COMPLETED, STATE_SKIPPED, STATE_AUTO_PASSED, STATE_NEEDS_RESOLUTION),
    STATE_NEEDS_RESOLUTION: (STATE_COMPLETED, STATE_DEFERRED),
    STATE_DEFERRED: (STATE_COMPLETED,),
}

# States whose checkpoint still has to be presented to the human.
_OPEN_STATES: Final = (STATE_RUNNING, STATE_PENDING)

# States `set` refuses to enter without a reason, because the record would not explain itself.
_REASON_REQUIRED_STATES: Final = (STATE_AUTO_PASSED, STATE_NEEDS_RESOLUTION, STATE_DEFERRED)

_DOCUMENT_HEADER: Final = (
    "# Understanding: {feature}\n"
    "\n"
    "実装の事実・仕様・人間の意図の食い違いをテスト前に見つける認識同期の記録。\n"
    "状態と HTML コメントは `understanding_sync.py` が書き換える。手で編集しない。\n"
)

_CHECKPOINT_PATTERN: Final = re.compile(r"^## (?P<identifier>R-\d{3})[ \t]*$", re.MULTILINE)
_FIELD_PATTERN: Final = re.compile(r"^- (?P<name>状態|由来|理由|解決経路|後続): (?P<value>.*)$", re.MULTILINE)
_BASELINE_PATTERN: Final = re.compile(r"^<!-- sync-baseline: (?P<payload>.*) -->$", re.MULTILINE)
_SCOPE_PATTERN: Final = re.compile(r"^<!-- sync-scope: (?P<payload>.*) -->$", re.MULTILINE)
_FINISHED_TASK_PATTERN: Final = re.compile(r"^\s*- \[[xX]\] (?P<identifier>T-\d+)", re.MULTILINE)
# The log is specified with third level headings, but some logs were written with second level ones. Both are
# counted, because an entry whose heading is not counted is invisible and lets a requested check pass unasked.
_DECISION_PATTERN: Final = re.compile(r"^#{2,3} DEC-(?P<number>\d+):?\s*(?P<title>.*)$", re.MULTILINE)
_REVISION_HEADING_PATTERN: Final = re.compile(r"^## 7\.[^\n]*$", re.MULTILINE)
_NEXT_HEADING_PATTERN: Final = re.compile(r"^## ", re.MULTILINE)

# Fields of a decision log entry that say the entry is worth a question.
_BEHAVIOR_UPDATE_PATTERN: Final = re.compile(r"^- Behavior 更新:[ \t]*(?P<value>.*)$", re.MULTILINE)
_SYNC_REQUEST_PATTERN: Final = re.compile(r"^- 認識同期:[ \t]*要[ \t]*$", re.MULTILINE)

# Values of the Behavior update field that mean nothing changed.
_NO_BEHAVIOR_UPDATE_VALUES: Final = ("", "なし")

_QUIET_TEST_ROUND_REASON: Final = "テスト中の修正に振る舞い・仕様に関わる変更なし"

_SKIPPED_FIX_CHECK_REASON: Final = "修正の確認をスキップ（{identifier}）"

# Hash recorded for a path that does not exist as a file.
_DELETED_MARKER: Final = "deleted"

# Workflow documents are not implementation; they change in every round.
_DOCUMENT_DIRECTORY_NAME: Final = LEGACY_ROOT.name


class SyncError(Exception):
    """A request the current state of the checkpoints cannot honour."""


@dataclass(frozen=True)
class Decision:
    """One entry of the feature's decision log."""

    # The number after DEC-.
    number: int

    # The heading text.
    title: str

    # True when the entry changed the behavior or asks to be checked with the human.
    is_significant: bool


@dataclass
class Checkpoint:
    """One Understanding Sync, bound to one implementation round."""

    # Identifier such as R-001. It is never reused.
    identifier: str

    # One of the STATE_* values.
    state: str

    # Why the checkpoint is in its state, for the states that need explaining.
    reason: str = ""

    # Where a needs-resolution checkpoint was sent: ROUTE_IMPLEMENT or ROUTE_DECIDE.
    route: str = ""

    # The round carrying out the fix of a mismatch. It does not mean the mismatch is gone.
    successor: str = ""

    # The kind of round this checkpoint belongs to. Files written before test rounds had one read as implement.
    origin: str = ORIGIN_IMPLEMENT

    # Snapshot taken when the round started.
    baseline: dict[str, Any] = field(default_factory=dict)

    # What the round changed, frozen when it ended. None while the round is open.
    scope: dict[str, Any] | None = None

    # Questions and answers, as written by `record`.
    body: str = ""


def _feature_directory(feature: str) -> Path:
    """Return the directory of a feature, which must exist."""
    directory = workflow_path(Path.cwd(), "Features") / feature
    if not directory.is_dir():
        raise SyncError(f"feature directory not found: {directory}")

    return directory


def _read_text(path: Path) -> str:
    """Return the text of a file, or an empty string when it does not exist."""
    if not path.is_file():
        return ""

    return path.read_text(encoding="utf-8")


def _encode_payload(payload: dict[str, Any]) -> str:
    """Serialize a payload so that it cannot end the HTML comment it sits in."""
    return json.dumps(payload, ensure_ascii=False, sort_keys=True).replace("-->", "--\\u003e")


def _parse_checkpoint(identifier: str, section: str) -> Checkpoint:
    """Build a checkpoint from the text below its heading."""
    baseline_match = _BASELINE_PATTERN.search(section)
    scope_match = _SCOPE_PATTERN.search(section)
    if baseline_match is None:
        raise SyncError(f"{identifier} is malformed: the baseline is missing")

    # Fields stop at the baseline, so that a recorded answer cannot pass for one.
    head = section[:baseline_match.start()]
    fields = {match["name"]: match["value"].strip() for match in _FIELD_PATTERN.finditer(head)}
    if "状態" not in fields:
        raise SyncError(f"{identifier} is malformed: the state is missing")

    # The body starts after the last machine-written line.
    body_start = (scope_match or baseline_match).end()
    return Checkpoint(
        identifier=identifier,
        state=fields["状態"],
        origin=fields.get("由来", ORIGIN_IMPLEMENT),
        reason=fields.get("理由", ""),
        route=fields.get("解決経路", ""),
        successor=fields.get("後続", ""),
        baseline=json.loads(baseline_match["payload"]),
        scope=(json.loads(scope_match["payload"]) if scope_match else None),
        body=section[body_start:].strip(),
    )


def _load_checkpoints(directory: Path) -> list[Checkpoint]:
    """Read every checkpoint of a feature, oldest first."""
    text = _read_text(child(directory, DOCUMENT_NAME))
    headings = list(_CHECKPOINT_PATTERN.finditer(text))
    checkpoints: list[Checkpoint] = []
    for index, heading in enumerate(headings):
        section_end = (headings[index + 1].start() if index + 1 < len(headings) else len(text))
        checkpoints.append(_parse_checkpoint(heading["identifier"], text[heading.end():section_end]))

    return checkpoints


def _render_checkpoint(checkpoint: Checkpoint) -> str:
    """Render one checkpoint as its section of Understanding.md."""
    lines = [
        f"## {checkpoint.identifier}",
        "",
        f"- 状態: {checkpoint.state}",
        f"- 由来: {checkpoint.origin}",
    ]
    if checkpoint.reason:
        lines.append(f"- 理由: {checkpoint.reason}")

    if checkpoint.route:
        lines.append(f"- 解決経路: {checkpoint.route}")

    if checkpoint.successor:
        lines.append(f"- 後続: {checkpoint.successor}")

    lines.extend(("", f"<!-- sync-baseline: {_encode_payload(checkpoint.baseline)} -->"))
    if checkpoint.scope is not None:
        lines.append(f"<!-- sync-scope: {_encode_payload(checkpoint.scope)} -->")

    if checkpoint.body:
        lines.extend(("", checkpoint.body))

    return "\n".join(lines) + "\n"


def _save_checkpoints(directory: Path, checkpoints: list[Checkpoint]) -> None:
    """Rewrite Understanding.md from the given checkpoints."""
    sections = [_DOCUMENT_HEADER.format(feature=directory.name)]
    sections.extend(_render_checkpoint(checkpoint) for checkpoint in checkpoints)
    with open(child(directory, DOCUMENT_NAME), "w", encoding="utf-8", newline="\n") as handle:
        handle.write("\n".join(sections))


def _find_checkpoint(checkpoints: list[Checkpoint], identifier: str) -> Checkpoint:
    """Return the checkpoint with the given identifier."""
    for checkpoint in checkpoints:
        if checkpoint.identifier == identifier:
            return checkpoint

    raise SyncError(f"checkpoint not found: {identifier}")


def _run_git(arguments: tuple[str, ...], working_directory: Path) -> str | None:
    """Run a git command and return its output, or None when it fails."""
    try:
        completed = subprocess.run(
            ("git", *arguments),
            cwd=working_directory,
            capture_output=True,
            encoding="utf-8",
            errors="replace",
            check=False,
        )
    except OSError:
        return None

    return (completed.stdout if completed.returncode == 0 else None)


def _git_toplevel() -> Path | None:
    """Return the root of the repository holding the project, or None outside one."""
    output = _run_git(("rev-parse", "--show-toplevel"), Path.cwd())
    return (Path(output.strip()) if output else None)


def _is_implementation_path(relative_path: str) -> bool:
    """Tell whether a path can be implementation rather than a workflow document."""
    return _DOCUMENT_DIRECTORY_NAME not in relative_path.split("/") and not relative_path.startswith(f"{MODERN_ROOT.as_posix()}/")


def _uncommitted_paths(repository_root: Path) -> set[str]:
    """Return the implementation files that differ from HEAD, untracked ones included."""
    output = _run_git(("status", "--porcelain=v1", "-z", "--untracked-files=all"), repository_root)
    if output is None:
        return set()

    paths: set[str] = set()
    entries = iter(output.split("\0"))
    for entry in entries:
        if len(entry) < 4:
            continue

        paths.add(entry[3:])

        # A rename or copy is followed by an extra entry holding the old path.
        if entry[0] in "RC":
            paths.add(next(entries, ""))

    return {path for path in paths if path and _is_implementation_path(path)}


def _hash_file(path: Path) -> str:
    """Return a short content hash, or the deleted marker for a missing file."""
    if not path.is_file():
        return _DELETED_MARKER

    return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


def _finished_tasks(directory: Path) -> list[str]:
    """Return the checked tasks of the feature's task checklist."""
    text = _read_text(child(directory, _TASKS_DOCUMENT_NAME))
    return sorted({match["identifier"] for match in _FINISHED_TASK_PATTERN.finditer(text)})


def _decisions(directory: Path) -> list[Decision]:
    """Return every entry of the feature's decision log."""
    text = _read_text(child(directory, _DECISIONS_DOCUMENT_NAME))
    headings = list(_DECISION_PATTERN.finditer(text))
    decisions: list[Decision] = []
    for index, heading in enumerate(headings):
        entry_end = (headings[index + 1].start() if index + 1 < len(headings) else len(text))
        entry = text[heading.end():entry_end]
        behavior_update = _BEHAVIOR_UPDATE_PATTERN.search(entry)
        has_behavior_update = (
            behavior_update is not None and
            behavior_update["value"].strip() not in _NO_BEHAVIOR_UPDATE_VALUES
        )
        decisions.append(Decision(
            number=int(heading["number"]),
            title=heading["title"].strip(),
            is_significant=(has_behavior_update or _SYNC_REQUEST_PATTERN.search(entry) is not None),
        ))

    return decisions


def _behavior_revisions(directory: Path) -> list[str]:
    """Return the data rows of the revision table in the feature's behavior document."""
    text = _read_text(child(directory, _BEHAVIOR_DOCUMENT_NAME))
    heading = _REVISION_HEADING_PATTERN.search(text)
    if heading is None:
        return []

    next_heading = _NEXT_HEADING_PATTERN.search(text, heading.end())
    section = text[heading.end():(next_heading.start() if next_heading else len(text))]
    rows = [line.strip() for line in section.splitlines() if line.strip().startswith("|")]

    # The first two rows are the table header and its separator.
    return rows[2:]


def _journal_names(directory: Path) -> list[str]:
    """Return the names of the worker journals."""
    journals = child(directory, "Journals")
    return (sorted(path.name for path in journals.glob("*.md")) if journals.is_dir() else [])


def _covered_tasks(checkpoints: list[Checkpoint]) -> set[str]:
    """Return the tasks a checkpoint has already seen, as baseline or as scope."""
    covered: set[str] = set()
    for checkpoint in checkpoints:
        covered.update(checkpoint.baseline.get("tasks", ()))
        if checkpoint.scope is not None:
            covered.update(checkpoint.scope.get("tasks", ()))

    return covered


def _capture_baseline(directory: Path, checkpoints: list[Checkpoint], is_retroactive: bool) -> dict[str, Any]:
    """Record what exists when a round starts, so that `close` can tell what it added."""
    repository_root = _git_toplevel()
    if is_retroactive:
        # The real start of the round is unknown: everything no checkpoint has seen counts as its work.
        latest_scope = next((item.scope for item in reversed(checkpoints) if item.scope is not None), {})
        return {
            "behavior_rows": latest_scope.get("end_behavior_rows", 0),
            "files": {},
            "head": None,
            "is_retroactive": True,
            "journals": [],
            "max_decision": latest_scope.get("end_max_decision", 0),
            "tasks": sorted(_covered_tasks(checkpoints)),
        }

    files: dict[str, str] = {}
    head: str | None = None
    if repository_root is not None:
        head_output = _run_git(("rev-parse", "HEAD"), repository_root)
        head = (head_output.strip() if head_output else None)
        files = {path: _hash_file(repository_root / path) for path in sorted(_uncommitted_paths(repository_root))}

    return {
        "behavior_rows": len(_behavior_revisions(directory)),
        "files": files,
        "head": head,
        "is_retroactive": False,
        "journals": _journal_names(directory),
        "max_decision": max((decision.number for decision in _decisions(directory)), default=0),
        "tasks": _finished_tasks(directory),
    }


def _changed_files(baseline: dict[str, Any]) -> dict[str, str]:
    """Return the files that changed since the baseline, with their current hashes."""
    repository_root = _git_toplevel()
    if repository_root is None:
        return {}

    baseline_files: dict[str, str] = baseline.get("files", {})
    candidates = _uncommitted_paths(repository_root) | set(baseline_files)
    head = baseline.get("head")
    if head:
        output = _run_git(("diff", "--name-only", "-z", head, "HEAD"), repository_root)
        if output:
            candidates.update(path for path in output.split("\0") if path and _is_implementation_path(path))

    changed: dict[str, str] = {}
    for path in sorted(candidates):
        current_hash = _hash_file(repository_root / path)
        if baseline_files.get(path) != current_hash:
            changed[path] = current_hash

    return changed


def _compute_scope(directory: Path, baseline: dict[str, Any]) -> dict[str, Any]:
    """Work out what the round added on top of its baseline."""
    tasks = sorted(set(_finished_tasks(directory)) - set(baseline.get("tasks", ())))
    all_decisions = _decisions(directory)
    new_decisions = [item for item in all_decisions if item.number > baseline.get("max_decision", 0)]
    decisions = [f"DEC-{item.number:03d}: {item.title}" for item in new_decisions]
    significant_decisions = [f"DEC-{item.number:03d}: {item.title}" for item in new_decisions if item.is_significant]
    all_revisions = _behavior_revisions(directory)
    behavior_changes = all_revisions[baseline.get("behavior_rows", 0):]
    known_journals = set(baseline.get("journals", ()))
    journals = [
        name
        for name in _journal_names(directory)
        if name not in known_journals or any(name.startswith(f"{task}-") for task in tasks)
    ]
    files = _changed_files(baseline)
    return {
        "behavior_changes": behavior_changes,
        "decisions": decisions,
        "end_behavior_rows": len(all_revisions),
        "end_max_decision": max((item.number for item in all_decisions), default=0),
        "files": files,
        "is_empty": not (tasks or decisions or behavior_changes or files),
        "is_retroactive": baseline.get("is_retroactive", False),
        "journals": journals,
        "needs_sync": bool(behavior_changes or significant_decisions),
        "significant_decisions": significant_decisions,
        "tasks": tasks,
    }


def _print_json(payload: dict[str, Any]) -> None:
    """Print a result for the skill that called the script."""
    print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True))


def _next_identifier(checkpoints: list[Checkpoint]) -> str:
    """Return the identifier after the highest one in use."""
    highest = max((int(checkpoint.identifier[2:]) for checkpoint in checkpoints), default=0)
    return f"R-{highest + 1:03d}"


def _link_fix_round(checkpoints: list[Checkpoint], current: Checkpoint) -> None:
    """Point the mismatches waiting for a fix at the implementation round carrying it out.

    A mismatch keeps a link to a round that is still open. Once that round has
    ended without settling the mismatch, the next round takes over.
    """
    if current.origin != ORIGIN_IMPLEMENT:
        return

    open_identifiers = {item.identifier for item in checkpoints if item.state in _OPEN_STATES}
    for checkpoint in checkpoints:
        if checkpoint is current:
            break

        if (
            checkpoint.state == STATE_NEEDS_RESOLUTION and
            checkpoint.route == ROUTE_IMPLEMENT and
            checkpoint.successor not in open_identifiers
        ):
            checkpoint.successor = current.identifier


def _waiting_on(checkpoints: list[Checkpoint], identifier: str) -> list[Checkpoint]:
    """Return the unsettled mismatches whose fix is carried out by the given round."""
    return [
        item
        for item in checkpoints
        if item.state == STATE_NEEDS_RESOLUTION and item.successor == identifier
    ]


def command_begin(feature: str, is_retroactive: bool, origin: str) -> int:
    """Open the checkpoint of a round, or keep the one that is still open."""
    directory = _feature_directory(feature)
    checkpoints = _load_checkpoints(directory)
    latest = (checkpoints[-1] if checkpoints else None)
    is_same_kind = (latest is not None and latest.origin == origin)

    # Nothing was asked yet, so new work of the same kind joins it: the human answers once for both.
    if is_same_kind and latest.state == STATE_PENDING and not latest.body:
        latest.state = STATE_RUNNING
        latest.scope = None

    if is_same_kind and latest.state == STATE_RUNNING:
        _link_fix_round(checkpoints, latest)
        _save_checkpoints(directory, checkpoints)
        _print_json({"action": "continued", "checkpoint": latest.identifier})
        return 0

    baseline = _capture_baseline(directory, checkpoints, is_retroactive)
    checkpoint = Checkpoint(
        identifier=_next_identifier(checkpoints),
        state=STATE_RUNNING,
        origin=origin,
        baseline=baseline,
    )
    checkpoints.append(checkpoint)
    _link_fix_round(checkpoints, checkpoint)
    _save_checkpoints(directory, checkpoints)
    _print_json({"action": "created", "checkpoint": checkpoint.identifier})
    return 0


def command_close(feature: str) -> int:
    """Freeze the oldest open checkpoint and print its scope."""
    directory = _feature_directory(feature)
    checkpoints = _load_checkpoints(directory)
    auto_passed: list[str] = []
    while True:
        open_checkpoint = next((item for item in checkpoints if item.state in _OPEN_STATES), None)
        if open_checkpoint is None:
            # A feature without checkpoints must not gain an empty document here.
            if (child(directory, DOCUMENT_NAME)).is_file():
                _save_checkpoints(directory, checkpoints)

            _print_json({"auto_passed": auto_passed, "checkpoint": None})
            return 0

        if open_checkpoint.state == STATE_RUNNING:
            open_checkpoint.state = STATE_PENDING
            open_checkpoint.scope = _compute_scope(directory, open_checkpoint.baseline)

        is_quiet_test_round = (
            open_checkpoint.origin == ORIGIN_TEST and
            not open_checkpoint.body and
            not open_checkpoint.scope.get("needs_sync", False)
        )
        if not is_quiet_test_round:
            break

        # A test round that changed nothing leaves no record; one with ordinary fixes says why it was not asked.
        if open_checkpoint.scope.get("is_empty", False):
            checkpoints.remove(open_checkpoint)
        else:
            open_checkpoint.state = STATE_AUTO_PASSED
            open_checkpoint.reason = _QUIET_TEST_ROUND_REASON
            auto_passed.append(open_checkpoint.identifier)

    _save_checkpoints(directory, checkpoints)
    _print_json({
        "auto_passed": auto_passed,
        "checkpoint": open_checkpoint.identifier,
        "has_record": bool(open_checkpoint.body),
        "origin": open_checkpoint.origin,
        "resolves": [
            {"checkpoint": item.identifier, "reason": item.reason}
            for item in _waiting_on(checkpoints, open_checkpoint.identifier)
        ],
        "scope": open_checkpoint.scope,
    })
    return 0


def command_record(feature: str, identifier: str, body_file: str) -> int:
    """Append the questions and answers of a checkpoint."""
    directory = _feature_directory(feature)
    checkpoints = _load_checkpoints(directory)
    checkpoint = _find_checkpoint(checkpoints, identifier)
    if checkpoint.state == STATE_RUNNING:
        raise SyncError(f"{identifier} is still running: run close first")

    text = (sys.stdin.buffer.read().decode("utf-8") if body_file == "-" else _read_text(Path(body_file)))

    # Standard input keeps CRLF on Windows, and the document always holds LF.
    body = text.replace("\r\n", "\n").strip()
    if not body:
        raise SyncError("the record is empty")

    # Repeating a record after an interruption must not double it.
    if body not in checkpoint.body:
        checkpoint.body = (f"{checkpoint.body}\n\n{body}" if checkpoint.body else body)
        _save_checkpoints(directory, checkpoints)

    _print_json({"checkpoint": identifier, "state": checkpoint.state})
    return 0


def _require_finished_fix(checkpoints: list[Checkpoint], checkpoint: Checkpoint, reason: str, route: str) -> None:
    """Refuse to settle a mismatch before the round fixing it has ended.

    Passing the decide route instead records that the human accepted the
    implementation as it is, so that no fix is needed at all.
    """
    if route == ROUTE_DECIDE:
        if not reason:
            raise SyncError("settling a mismatch by decision needs --reason")

        return

    if not checkpoint.successor:
        raise SyncError(f"{checkpoint.identifier} has no fix round yet")

    successor = _find_checkpoint(checkpoints, checkpoint.successor)
    if successor.state == STATE_RUNNING:
        raise SyncError(f"{checkpoint.identifier} waits for {successor.identifier}, which has not ended")


def command_set(feature: str, identifier: str, state: str, reason: str, route: str) -> int:
    """Move a checkpoint to a new state."""
    directory = _feature_directory(feature)
    checkpoints = _load_checkpoints(directory)
    checkpoint = _find_checkpoint(checkpoints, identifier)
    if checkpoint.state == state:
        # A repeat is harmless, and a mismatch sent back again may carry a new reason.
        if reason:
            checkpoint.reason = " ".join(reason.split())
            _save_checkpoints(directory, checkpoints)

        _print_json({"checkpoint": identifier, "state": state})
        return 0

    if state not in _ALLOWED_TRANSITIONS.get(checkpoint.state, ()):
        raise SyncError(f"{identifier} cannot move from {checkpoint.state} to {state}")

    if state in _REASON_REQUIRED_STATES and not reason:
        raise SyncError(f"{state} needs --reason")

    if state == STATE_NEEDS_RESOLUTION and not route:
        raise SyncError(f"{state} needs --route")

    waiting_checkpoints = _waiting_on(checkpoints, identifier)
    if state == STATE_AUTO_PASSED and waiting_checkpoints:
        raise SyncError(f"{identifier} carries a fix that still has to be confirmed")

    if (
        state == STATE_COMPLETED and
        checkpoint.state == STATE_NEEDS_RESOLUTION and
        checkpoint.route == ROUTE_IMPLEMENT
    ):
        _require_finished_fix(checkpoints, checkpoint, reason, route)

    # Skipping the check leaves the mismatch open, but the human chose to move on: same as deferring it.
    if state == STATE_SKIPPED:
        for waiting_checkpoint in waiting_checkpoints:
            waiting_checkpoint.state = STATE_DEFERRED
            waiting_checkpoint.reason = _SKIPPED_FIX_CHECK_REASON.format(identifier=identifier)

    checkpoint.state = state
    if reason:
        checkpoint.reason = " ".join(reason.split())

    if route:
        checkpoint.route = route

    _save_checkpoints(directory, checkpoints)
    _print_json({"checkpoint": identifier, "state": state})
    return 0


def command_gate(feature: str) -> int:
    """Report whether the test round may start. Writes nothing."""
    directory = _feature_directory(feature)
    if (child(directory, "Notes.md")).is_file():
        _print_json({"status": "ok", "note": "Direct route: Understanding Sync does not apply"})
        return 0

    checkpoints = _load_checkpoints(directory)

    # A test round in progress must not stop the test round from resuming; `close` deals with it.
    open_identifiers = [
        item.identifier
        for item in checkpoints
        if item.state == STATE_PENDING or (item.state == STATE_RUNNING and item.origin != ORIGIN_TEST)
    ]
    blocked_identifiers = [item.identifier for item in checkpoints if item.state == STATE_NEEDS_RESOLUTION]
    uncovered_tasks = sorted(set(_finished_tasks(directory)) - _covered_tasks(checkpoints))

    status = "ok"
    if uncovered_tasks:
        status = "missing"

    if open_identifiers:
        status = "required"

    if blocked_identifiers:
        status = "blocked"

    # Informational only: the test round's own fixes land here too.
    drifted_files: list[str] = []
    latest_scope = next((item.scope for item in reversed(checkpoints) if item.scope is not None), None)
    repository_root = _git_toplevel()
    if latest_scope is not None and repository_root is not None:
        drifted_files = sorted(
            path
            for path, frozen_hash in latest_scope.get("files", {}).items()
            if _hash_file(repository_root / path) != frozen_hash
        )

    _print_json({
        "blocked": blocked_identifiers,
        "checkpoints": [
            {
                "checkpoint": item.identifier,
                "origin": item.origin,
                "reason": item.reason,
                "route": item.route,
                "state": item.state,
                "successor": item.successor,
            }
            for item in checkpoints
        ],
        "drifted_files": drifted_files,
        "open": open_identifiers,
        "status": status,
        "uncovered_tasks": uncovered_tasks,
    })
    return (0 if status == "ok" else 1)


def main(argv: list[str]) -> int:
    """Parse the command line and run one command."""
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    subparsers = parser.add_subparsers(dest="command", required=True)

    begin_parser = subparsers.add_parser("begin", help="open the checkpoint of a round")
    begin_parser.add_argument("feature")
    begin_parser.add_argument(
        "--retroactive",
        action="store_true",
        help="cover finished tasks no checkpoint has seen, for a round that ran without one",
    )

    begin_parser.add_argument(
        "--round",
        dest="origin",
        choices=(ORIGIN_IMPLEMENT, ORIGIN_TEST),
        default=ORIGIN_IMPLEMENT,
        help="the kind of round the checkpoint belongs to",
    )

    close_parser = subparsers.add_parser("close", help="freeze the oldest open checkpoint and print its scope")
    close_parser.add_argument("feature")

    record_parser = subparsers.add_parser("record", help="append the questions and answers")
    record_parser.add_argument("feature")
    record_parser.add_argument("identifier", metavar="R-###")
    record_parser.add_argument("--body-file", required=True, metavar="PATH", help="markdown body, or - to read stdin")

    set_parser = subparsers.add_parser("set", help="move a checkpoint to a new state")
    set_parser.add_argument("feature")
    set_parser.add_argument("identifier", metavar="R-###")
    set_parser.add_argument(
        "state",
        choices=(STATE_COMPLETED, STATE_SKIPPED, STATE_AUTO_PASSED, STATE_NEEDS_RESOLUTION, STATE_DEFERRED),
    )
    set_parser.add_argument("--reason", default="")
    set_parser.add_argument("--route", default="", choices=("", ROUTE_IMPLEMENT, ROUTE_DECIDE))

    gate_parser = subparsers.add_parser("gate", help="report whether the test round may start")
    gate_parser.add_argument("feature")

    arguments = parser.parse_args(argv)
    try:
        if arguments.command == "begin":
            return command_begin(arguments.feature, arguments.retroactive, arguments.origin)

        if arguments.command == "close":
            return command_close(arguments.feature)

        if arguments.command == "record":
            return command_record(arguments.feature, arguments.identifier, arguments.body_file)

        if arguments.command == "set":
            return command_set(
                arguments.feature,
                arguments.identifier,
                arguments.state,
                arguments.reason,
                arguments.route,
            )

        return command_gate(arguments.feature)
    except SyncError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
