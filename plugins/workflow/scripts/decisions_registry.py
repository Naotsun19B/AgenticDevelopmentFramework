#!/usr/bin/env python3
"""Maintain the two workflow registries: decisions (D-###) and backlog (B-###).

Every project set up by /workflow:init keeps its open questions in markdown
files rather than an issue tracker, so that a question stays in the same grep
space as the ADRs and module documents and its closure commits atomically with
the code that resolved it. There are two registries because two different
things used to share one:

  * DecisionsTbd.md / Archives/DecisionsArchive.md hold D-### entries - a
    question of *what to choose*. It closes with an ADR that records the choice.
  * Backlog.md / Archives/BacklogArchive.md hold B-### entries - a piece of
    work whose *what* is already known and only its *when* is open. It closes
    when the work lands (an ADR or a commit) or is abandoned.

Filing a task as a D-### was the most common misuse: two thirds of one
project's "decisions" were "implement module X" entries, and closing one
demanded an ADR that had no decision to record. The split gives work a home of
its own, and `migrate` moves an entry across without renumbering anything -
IDs are cited from ADRs and must never be reassigned, so the source archive
keeps a tombstone (`（移管・B-###）`) that still resolves the old ID.

The price of markdown registries is a hand-run migration on every closure: an
entry must be deleted from the ledger and re-inserted into the archive at its
ID-ordered position, in a compressed pointer-only form. Hand-running it does not
hold - the first repository this was pointed at had three out-of-order archive
entries, one malformed entry, and a stale numbering block.

This script performs the migrations and audits the invariants
/workflow:make-report depends on:

  * IDs ascend within each file, never repeat, and never appear in both files
    of a pair. Each file only carries its own prefix.
  * Decision archive entries carry an ADR pointer and nothing else (or are a
    tombstone with no body), and every ADR pointed at exists on disk.
  * Backlog archive entries carry at least one ADR or commit pointer.
  * Ledger entries carry a priority marker.
  * The numbering block, where a project keeps one, states the real maxima.
  * A tombstone's target exists in the other registry.
  * Where a project keeps WorkOrder.md (the order in which open entries are
    taken up), every open entry is owned by exactly one of its lines and every
    line agrees with the registries; see work_order.py. add, close and migrate
    apply the mechanical part of that agreement themselves.

Subcommands:
  audit [--fix]                   validate the invariants (exit 1 on violation)
  next-id [--kind K]              print the next free ID of a registry
  close D-### --adr PATH ...      move a decision into its archive
  close B-### (--adr|--commit)... move a backlog item into its archive
  add --title T --priority P ...  insert a new ledger entry, body from --body-file
  append D-### --body-file PATH   add dated notes to an open entry's body
  migrate D-### | B-###           move an entry to the other registry
  work-order                      print the current stage and the steps to take up next

Run it from the project root; paths are resolved against the working directory.
A project with no registry is not an error - audit reports it and succeeds, so a
pre-commit hook can call this unconditionally. A project without a backlog is
also fine: the backlog files are created on the first `add --kind backlog` or
`migrate`. `add` refuses when neither ledger exists, since that means the working
directory is not a project root.

Line endings are preserved per line; new lines use the file's dominant ending.
"""

from __future__ import annotations

import argparse
import datetime
import os
import re
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Final

import work_order
from markdown_regions import example_line_flags
from workflow_paths import BACKLOG_PREFIX, LEGACY_ROOT, MODERN_ROOT, backlog_identifiers, workflow_path

# Titles are Japanese. The output is read by the skills through a shell tool that
# decodes UTF-8, while Python on Windows defaults to the console code page (cp932
# on a Japanese system), which turned every title into mojibake. Write UTF-8, and
# replace rather than abort on anything that cannot be encoded.
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

# The project root is the working directory, never a path derived from where this
# script lives: it ships inside the workflow plugin and is shared by every project
# the plugin set up. Taking it from cwd also keeps callers free of the
# "$(pwd)"-style argument that would make every invocation an unverifiable command.
PROJECT_ROOT = os.getcwd()

SEPARATOR: Final = "---"


def _document_path(*parts: str, stem: str = "") -> str:
    """Keep registry messages and links relative to the project root."""
    segments = ((*parts, f"{stem}.md") if stem else parts)
    return workflow_path(Path(PROJECT_ROOT), *segments).relative_to(PROJECT_ROOT).as_posix()


# The optional order document checked against both registries.
WORK_ORDER_PATH: Final = _document_path("Knowledge", stem="WorkOrder")

# Where a feature that implements a B-### keeps its documents, as `B-###-<name>`.
FEATURES_PATH: Final = _document_path("Features")


@dataclass(frozen=True)
class RegistryKind:
    """What one registry pair looks like: its prefix, files and closing vocabulary."""

    name: str
    prefix: str
    ledger_path: str
    archive_path: str
    ledger_label: str
    closed_markers: tuple[str, ...]
    # Written when the archive file has to be created on first closure.
    archive_preamble: str
    # Written when the ledger has to be created on first filing (backlog only;
    # the decision ledger always comes from /workflow:init).
    ledger_preamble: str | None


DECISION = RegistryKind(
    name="decision",
    prefix="D",
    ledger_path=_document_path("Knowledge", stem="DecisionsTbd"),
    archive_path=_document_path("Knowledge", "Archives", stem="DecisionsArchive"),
    ledger_label="TBD",
    closed_markers=("決定済み",),
    archive_preamble=(
        "# DecisionsArchive.md（決定済み事項のアーカイブ）\n"
        "> 状態: 運用中\n"
        "\n"
        "`DecisionsTbd.md` から決定済み（または `Backlog.md` へ移管済み）となった項目のアーカイブ。"
        "運用ルールは `DecisionsTbd.md` を参照する。\n"
        "\n"
        "---\n"
        "\n"
    ),
    ledger_preamble=None,
)

BACKLOG = RegistryKind(
    name="backlog",
    prefix="B",
    ledger_path=_document_path("Knowledge", stem="Backlog"),
    archive_path=_document_path("Knowledge", "Archives", stem="BacklogArchive"),
    ledger_label="Backlog",
    closed_markers=("完了", "中止"),
    archive_preamble=(
        "# BacklogArchive.md（完了・中止した作業のアーカイブ）\n"
        "> 状態: 運用中\n"
        "\n"
        "`Backlog.md` から完了または中止となった項目のアーカイブ。運用ルールは `Backlog.md` を参照する。\n"
        "\n"
        "---\n"
        "\n"
    ),
    ledger_preamble=(
        "# Backlog.md（作業台帳）\n"
        "> 状態: 運用中\n"
        "\n"
        "やることは決まっているが着手時期が未定の作業を `B-###` で管理する台帳。"
        "「何を選ぶか」が未決の論点は `DecisionsTbd.md`（`D-###`）に置く。\n"
        "\n"
        "完了・中止した項目は `Archives/BacklogArchive.md` へ移送する。"
        "ID は欠番にせず維持し、両ファイルを跨いだ最大値 + 1 で採番する。エントリは ID 昇順で並べる。\n"
        "\n"
        "---\n"
        "\n"
    ),
)

KINDS = {kind.name: kind for kind in (DECISION, BACKLOG)}
KINDS_BY_PREFIX = {kind.prefix: kind for kind in (DECISION, BACKLOG)}

ANY_HEADING_PATTERN = re.compile(r"^## ([A-Z])-(\d{3}) (.*)$")
# The priority suffix is the last full-width parenthetical on a ledger heading.
# The title itself may contain full-width parentheses, so the match is anchored to
# the end of the line and constrained to the priority vocabulary. A project may
# append its own annotation after the priority (UAIP marks entries real users have
# asked about), so anything after the separator is accepted and preserved.
LEDGER_SUFFIX_PATTERN = re.compile(
    r"^(?P<title>.*?)（(?P<priority>P[0-3])(?P<annotation>・[^）]+)?）\s*$"
)
# A tombstone left behind by `migrate`: the ID stays reserved in the source
# archive and points at the entry's new home in the other registry.
TOMBSTONE_SUFFIX_PATTERN = re.compile(r"^(?P<title>.*?)（移管・(?P<target>[A-Z]-\d{3})）\s*$")
ADR_BODY_PATTERN = re.compile(r"^- \*\*ADR\*\*: `(?P<path>[^`]+)`\s*$")
COMMIT_BODY_PATTERN = re.compile(r"^- \*\*コミット\*\*: `(?P<hash>[0-9a-fA-F]{7,40})`\s*$")


def closed_suffix_pattern(kind: RegistryKind) -> re.Pattern[str]:
    # A closed entry may annotate how it was closed (rejected, superseded, folded
    # into another entry), so the marker is the vocabulary word plus an optional note.
    markers = "|".join(re.escape(marker) for marker in kind.closed_markers)
    return re.compile(rf"^(?P<title>.*?)（(?P<marker>{markers})(?:・(?P<note>[^）]+))?）\s*$")


def heading_pattern(kind: RegistryKind) -> re.Pattern[str]:
    return re.compile(rf"^## {kind.prefix}-(\d{{3}}) (.*)$")


def numbering_patterns(kind: RegistryKind) -> list[tuple[re.Pattern[str], str]]:
    """The three machine-checked lines of a numbering block, with their labels."""
    prefix = kind.prefix
    label = re.escape(kind.ledger_label)
    return [
        (re.compile(rf"^(?P<prefix>> - Archive 最大 ID: \*\*{prefix}-)(?P<id>\d{{3}})(?P<suffix>\*\*.*)$"), "Archive max ID"),
        (re.compile(rf"^(?P<prefix>> - {label} 最大 ID: \*\*{prefix}-)(?P<id>\d{{3}})(?P<suffix>\*\*.*)$"), f"{kind.ledger_label} max ID"),
        (re.compile(rf"^(?P<prefix>> - \*\*次回採番 ID: {prefix}-)(?P<id>\d{{3}})(?P<suffix>\*\*.*)$"), "next ID"),
    ]


@dataclass
class Section:
    """One entry, as the lines that make it up.

    `lines` runs from the heading through everything that precedes the next
    heading, which includes the trailing separator and blank lines. Keeping the
    trailing run inside the section is what lets a move be a pure list splice: no
    separator is orphaned and no blank line is doubled.
    """

    identifier: int
    heading: str
    lines: list[str] = field(default_factory=list)

    @property
    def body_lines(self) -> list[str]:
        """The non-blank body lines, for checks that only care about what is said."""
        return [line.rstrip("\r\n") for line in self.lines[1:] if line.strip() and line.strip() != SEPARATOR]

    @property
    def trailing_run_start(self) -> int:
        """Index in `lines` where the trailing blank lines and separator begin.

        Everything before it is the heading and the body as written, including the
        blank lines that split the body into paragraphs and sub-headings.
        """
        index = len(self.lines)
        while index > 1 and self.lines[index - 1].strip() in ("", SEPARATOR):
            index -= 1

        return index

    @property
    def verbatim_body_lines(self) -> list[str]:
        """The body exactly as written, blank lines included.

        Code that rewrites an entry must carry the body over with this, not with
        `body_lines`: dropping the blank lines merges paragraphs and glues
        sub-headings to the text above them.
        """
        return [line.rstrip("\r\n") for line in self.lines[1:self.trailing_run_start]]


@dataclass
class RegistryFile:
    kind: RegistryKind
    relative_path: str
    newline: str
    preamble: list[str]
    sections: list[Section]
    # Headings that carry a prefix other than the file's own; reported by audit.
    foreign_headings: list[str] = field(default_factory=list)

    @property
    def absolute_path(self) -> str:
        return os.path.join(PROJECT_ROOT, self.relative_path)

    def find(self, identifier: int) -> Section | None:
        for section in self.sections:
            if section.identifier == identifier:
                return section

        return None

    def max_id(self) -> int:
        return max((section.identifier for section in self.sections), default=0)

    def render(self) -> str:
        text = "".join(self.preamble + [line for section in self.sections for line in section.lines])
        # Every section owns a trailing blank line, so a section spliced in at the
        # very end would otherwise leave the file ending in a blank line, which
        # `git diff --check` flags. End the file with exactly one newline.
        stripped = text.rstrip("\r\n")

        return stripped + self.newline if stripped else text


@dataclass
class Registry:
    """A ledger and its archive, loaded together."""

    kind: RegistryKind
    ledger: RegistryFile
    archive: RegistryFile

    @property
    def present(self) -> bool:
        return exists(self.kind.ledger_path) or exists(self.kind.archive_path)

    def next_id(self) -> int:
        return max(self.ledger.max_id(), self.archive.max_id()) + 1

    def holds(self, identifier: int) -> bool:
        return self.ledger.find(identifier) is not None or self.archive.find(identifier) is not None


def format_id(kind: RegistryKind, identifier: int) -> str:
    return f"{kind.prefix}-{identifier:03d}"


def dominant_newline(text: str) -> str:
    return "\r\n" if text.count("\r\n") * 2 > text.count("\n") else "\n"


def exists(relative_path: str) -> bool:
    return os.path.isfile(os.path.join(PROJECT_ROOT, relative_path))


def parse(kind: RegistryKind, relative_path: str, text: str) -> RegistryFile:
    own = heading_pattern(kind)
    preamble: list[str] = []
    sections: list[Section] = []
    foreign: list[str] = []
    # The ledger templates show example entries inside HTML comments and fenced code
    # blocks. Those headings are not entries: counting them made the first real entry
    # in a fresh project B-002. Lines in either region stay attached to the current
    # section or preamble as written.
    lines = text.splitlines(keepends=True)
    for line, is_example_line in zip(lines, example_line_flags(lines)):
        stripped = line.rstrip("\r\n")
        match = (None if is_example_line else own.match(stripped))
        if match:
            sections.append(Section(identifier=int(match.group(1)), heading=match.group(2).strip(), lines=[line]))
            continue

        other = (None if is_example_line else ANY_HEADING_PATTERN.match(stripped))
        if other and other.group(1) != kind.prefix:
            # Keep the lines attached to the previous section so a re-render does not
            # drop them; the audit reports the heading instead.
            foreign.append(stripped)

        if sections:
            sections[-1].lines.append(line)
        else:
            preamble.append(line)

    return RegistryFile(
        kind=kind,
        relative_path=relative_path,
        newline=dominant_newline(text),
        preamble=preamble,
        sections=sections,
        foreign_headings=foreign,
    )


def load(kind: RegistryKind, relative_path: str) -> RegistryFile:
    with open(os.path.join(PROJECT_ROOT, relative_path), encoding="utf-8", newline="") as handle:
        return parse(kind, relative_path, handle.read())


def load_or_empty(kind: RegistryKind, relative_path: str, preamble: str | None, newline: str) -> RegistryFile:
    """Load a registry file, or stand in for one that is not there yet.

    A project can reach its first closure before anyone creates the archive, and
    the ledger itself is optional (make-report skips its registry step when the
    project has none). Treating absence as an empty file keeps audit and next-id
    answerable everywhere. The stand-in carries the embedded preamble so that a
    write can materialise it; a stand-in with no preamble must never be saved.
    """
    if exists(relative_path):
        return load(kind, relative_path)

    lines = (preamble or "").replace("\n", newline).splitlines(keepends=True)

    return RegistryFile(kind=kind, relative_path=relative_path, newline=newline, preamble=lines, sections=[])


def project_newline() -> str:
    """The line ending a file created by this script should use.

    Follow the decision ledger when the project has one, so the registry files
    agree with each other instead of the newest one following the OS.
    """
    if exists(DECISION.ledger_path):
        with open(os.path.join(PROJECT_ROOT, DECISION.ledger_path), encoding="utf-8", newline="") as handle:
            return dominant_newline(handle.read())

    return os.linesep


def load_registry(kind: RegistryKind) -> Registry:
    newline = project_newline()

    return Registry(
        kind=kind,
        ledger=load_or_empty(kind, kind.ledger_path, kind.ledger_preamble, newline),
        archive=load_or_empty(kind, kind.archive_path, kind.archive_preamble, newline),
    )


def save(registry_file: RegistryFile) -> None:
    """Write the file, leaving it untouched if anything goes wrong.

    Rendering and encoding both happen before the destination is opened, and the
    bytes land in a sibling temporary file that replaces the original in one step.
    Opening the destination directly truncates it first, so an exception raised
    while rendering or encoding used to leave an empty ledger behind - which is
    how one surrogate smuggled in through stdin wiped a project's open questions.
    """
    if not registry_file.preamble and not registry_file.sections:
        raise RuntimeError(f"refusing to write an empty {registry_file.relative_path}")

    write_atomically(registry_file.absolute_path, registry_file.render().encode("utf-8"))


def write_atomically(absolute_path: str, payload: bytes) -> None:
    """Replace the file with `payload` in one step, through a sibling temporary file."""
    directory = os.path.dirname(absolute_path) or "."
    os.makedirs(directory, exist_ok=True)
    descriptor, temporary_path = tempfile.mkstemp(dir=directory, suffix=".tmp")
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
        os.replace(temporary_path, absolute_path)
    except BaseException:
        if os.path.exists(temporary_path):
            os.unlink(temporary_path)
        raise


def build_block(heading: str, body_lines: list[str], newline: str) -> list[str]:
    """Render one entry, always terminated by a separator and a blank line.

    Every section owns its trailing separator, so a block built here can be spliced
    at any position - including the end of the file - without the caller having to
    reason about what its neighbours look like.
    """
    lines = [heading + newline]
    lines.extend(body_line + newline for body_line in body_lines)
    lines.append(newline)
    lines.append(SEPARATOR + newline)
    lines.append(newline)

    return lines


def insert_ordered(registry_file: RegistryFile, section: Section) -> None:
    """Insert `section` in ID order.

    A section placed first follows the preamble directly. The templates end the
    preamble on an example comment's closing line, so a blank line is kept between
    that text and the heading.
    """
    is_becoming_first = all(existing.identifier > section.identifier for existing in registry_file.sections)
    if is_becoming_first and registry_file.preamble and registry_file.preamble[-1].strip():
        if not registry_file.preamble[-1].endswith(("\r\n", "\n")):
            registry_file.preamble[-1] += registry_file.newline

        registry_file.preamble.append(registry_file.newline)

    for index, existing in enumerate(registry_file.sections):
        if existing.identifier > section.identifier:
            registry_file.sections.insert(index, section)
            return

    registry_file.sections.append(section)


def split_priority(heading: str) -> tuple[str, str] | None:
    match = LEDGER_SUFFIX_PATTERN.match(heading)
    if not match:
        return None

    annotation = match.group("annotation") or ""

    return match.group("title").strip(), match.group("priority") + annotation


# ---------------------------------------------------------------------------
# audit
# ---------------------------------------------------------------------------


def audit(fix: bool) -> int:
    registries = {kind.name: load_registry(kind) for kind in KINDS.values()}

    # Not every project keeps a registry. Succeeding quietly here is what lets a
    # pre-commit hook call this unconditionally.
    if not any(registry.present for registry in registries.values()):
        print(f"no registry under {PROJECT_ROOT} - nothing to audit")
        return 0

    violations: list[str] = []
    repaired: list[str] = []

    for registry in registries.values():
        if not registry.present:
            continue

        for registry_file in (registry.ledger, registry.archive):
            if not exists(registry_file.relative_path):
                print(f"note: {registry_file.relative_path} does not exist yet; treated as empty")

        audit_registry(registry, fix, violations, repaired)

    audit_tombstones(registries, violations)
    has_work_order = audit_work_order(registries, fix, violations, repaired)

    for message in repaired:
        print(f"fixed: {message}")

    for message in violations:
        print(f"violation: {message}", file=sys.stderr)

    if violations:
        print(f"\n{len(violations)} registry violation(s).", file=sys.stderr)
        if not fix:
            print(
                "Re-run with --fix to repair the mechanical ones (ordering, numbering block, work order sync).",
                file=sys.stderr,
            )

        return 1

    summary = " / ".join(
        f"{registry.kind.prefix}: {len(registry.ledger.sections)} open, {len(registry.archive.sections)} archived, "
        f"next {format_id(registry.kind, registry.next_id())}"
        for registry in registries.values()
        if registry.present
    )
    work_order_summary = (" / work order in step" if has_work_order else "")
    print(f"registry ok: {summary}{work_order_summary}")

    return 0


def audit_registry(registry: Registry, fix: bool, violations: list[str], repaired: list[str]) -> None:
    kind = registry.kind
    closed = closed_suffix_pattern(kind)

    for registry_file in (registry.ledger, registry.archive):
        for heading in registry_file.foreign_headings:
            violations.append(
                f"{registry_file.relative_path}: heading carries a prefix that does not belong in this file: {heading}"
            )

        identifiers = [section.identifier for section in registry_file.sections]

        duplicates = sorted({value for value in identifiers if identifiers.count(value) > 1})
        for value in duplicates:
            violations.append(f"{registry_file.relative_path}: {format_id(kind, value)} appears more than once")

        unordered = [(a, b) for a, b in zip(identifiers, identifiers[1:]) if b < a]
        if unordered:
            # Sorting is only safe once the IDs are unique; with a duplicate present
            # the sort would silently pick one of two identical keys as the winner.
            if fix and not duplicates:
                registry_file.sections.sort(key=lambda section: section.identifier)
                save(registry_file)
                repaired.append(
                    f"{registry_file.relative_path}: reordered {len(unordered)} entries ("
                    + ", ".join(f"{format_id(kind, b)} after {format_id(kind, a)}" for a, b in unordered)
                    + ")"
                )
            else:
                for a, b in unordered:
                    violations.append(
                        f"{registry_file.relative_path}: {format_id(kind, b)} is placed after {format_id(kind, a)} (entries must ascend)"
                    )

    shared = sorted(
        {section.identifier for section in registry.ledger.sections}
        & {section.identifier for section in registry.archive.sections}
    )
    for value in shared:
        violations.append(f"{format_id(kind, value)} is present in both the ledger and the archive")

    for section in registry.ledger.sections:
        if split_priority(section.heading) is None:
            violations.append(
                f"{registry.ledger.relative_path}: {format_id(kind, section.identifier)} heading carries no priority marker: {section.heading}"
            )

    for section in registry.archive.sections:
        label = format_id(kind, section.identifier)
        body_lines = section.body_lines

        if TOMBSTONE_SUFFIX_PATTERN.match(section.heading):
            if body_lines:
                violations.append(f"{registry.archive.relative_path}: {label} is a tombstone but carries a body")
            continue

        if not closed.match(section.heading):
            expected = " / ".join(kind.closed_markers)
            violations.append(
                f"{registry.archive.relative_path}: {label} heading is not marked as closed ({expected}): {section.heading}"
            )

        if not body_lines:
            violations.append(f"{registry.archive.relative_path}: {label} carries no pointer line")

        for body_line in body_lines:
            adr = ADR_BODY_PATTERN.match(body_line)
            if adr:
                if not os.path.exists(os.path.join(PROJECT_ROOT, adr.group("path"))):
                    violations.append(f"{registry.archive.relative_path}: {label} points at a missing ADR: {adr.group('path')}")
                continue

            if kind is BACKLOG and COMMIT_BODY_PATTERN.match(body_line):
                continue

            accepted = "an ADR pointer" if kind is DECISION else "an ADR or commit pointer"
            violations.append(f"{registry.archive.relative_path}: {label} carries a line that is not {accepted}: {body_line}")

    violations.extend(audit_header(registry, fix, repaired))


def audit_tombstones(registries: dict[str, Registry], violations: list[str]) -> None:
    for registry in registries.values():
        for section in registry.archive.sections:
            match = TOMBSTONE_SUFFIX_PATTERN.match(section.heading)
            if not match:
                continue

            target = match.group("target")
            target_kind = KINDS_BY_PREFIX.get(target[0])
            target_registry = registries.get(target_kind.name) if target_kind else None
            if target_registry is None or not target_registry.holds(int(target[2:])):
                violations.append(
                    f"{registry.archive.relative_path}: {format_id(registry.kind, section.identifier)} was migrated to {target}, "
                    "which exists in neither the ledger nor the archive of that registry"
                )


def audit_header(registry: Registry, fix: bool, repaired: list[str]) -> list[str]:
    """Check the numbering block that the ID-assignment rule tells a reader to trust.

    The block is prose with dated bullets; only the three lines that state a number
    are machine-checked, and --fix rewrites just the digits in them.
    """
    kind = registry.kind
    ledger = registry.ledger
    expected = [
        (numbering_patterns(kind)[0][0], registry.archive.max_id(), numbering_patterns(kind)[0][1]),
        (numbering_patterns(kind)[1][0], ledger.max_id(), numbering_patterns(kind)[1][1]),
        (numbering_patterns(kind)[2][0], registry.next_id(), numbering_patterns(kind)[2][1]),
    ]
    violations: list[str] = []
    changed = False

    for pattern, value, label in expected:
        for index, line in enumerate(ledger.preamble):
            match = pattern.match(line.rstrip("\r\n"))
            if not match:
                continue

            stated = int(match.group("id"))
            if stated == value:
                break

            if fix:
                ending = line[len(line.rstrip("\r\n")):]
                ledger.preamble[index] = f"{match.group('prefix')}{value:03d}{match.group('suffix')}{ending}"
                repaired.append(
                    f"{ledger.relative_path}: {label} stated {format_id(kind, stated)}, corrected to {format_id(kind, value)}"
                )
                changed = True
            else:
                violations.append(
                    f"{ledger.relative_path}: numbering block states {label} {format_id(kind, stated)}, actual {format_id(kind, value)}"
                )

            break

    if changed:
        save(ledger)

    return violations


# ---------------------------------------------------------------------------
# work order
# ---------------------------------------------------------------------------


def registry_state(registries: dict[str, Registry]) -> work_order.RegistryState:
    """Summarise both registries in the form WorkOrder.md is checked against."""
    open_titles: dict[str, str] = {}
    closed: set[str] = set()
    migrated: dict[str, str] = {}
    for registry in registries.values():
        for section in registry.ledger.sections:
            parsed = split_priority(section.heading)
            open_titles[format_id(registry.kind, section.identifier)] = (parsed[0] if parsed else section.heading)

        for section in registry.archive.sections:
            label = format_id(registry.kind, section.identifier)
            tombstone = TOMBSTONE_SUFFIX_PATTERN.match(section.heading)
            if tombstone:
                migrated[label] = tombstone.group("target")
            else:
                closed.add(label)

    return work_order.RegistryState(open_titles=open_titles, closed=frozenset(closed), migrated=migrated)


def load_work_order() -> work_order.WorkOrder | None:
    """Parse WorkOrder.md, or None when the project keeps no work order."""
    if not exists(WORK_ORDER_PATH):
        return None

    with open(os.path.join(PROJECT_ROOT, WORK_ORDER_PATH), encoding="utf-8", newline="") as handle:
        text = handle.read()

    return work_order.parse(text, dominant_newline(text))


def save_work_order(document: work_order.WorkOrder) -> None:
    """Write WorkOrder.md back, through the same atomic replacement as the registries."""
    write_atomically(os.path.join(PROJECT_ROOT, WORK_ORDER_PATH), "".join(document.lines).encode("utf-8"))


def sync_work_order() -> list[str]:
    """Bring WorkOrder.md in line with the registries after a command changed them.

    This is what keeps a closure, a new filing or a migration from depending on a
    reader remembering to mirror it: the command that changed the registries also
    ticks, parks or renames the line. Returns a note per change; a project without
    a work order gets none.
    """
    document = load_work_order()
    if document is None:
        return []

    registries = {kind.name: load_registry(kind) for kind in KINDS.values()}
    synchronized, notes = work_order.synchronize(document, registry_state(registries))
    if notes:
        save_work_order(synchronized)

    return notes


def print_work_order_notes(notes: list[str]) -> None:
    """Report what sync_work_order changed, under the command's own output."""
    for note in notes:
        print(f"  {WORK_ORDER_PATH}: {note}")


def audit_work_order(
    registries: dict[str, Registry],
    fix: bool,
    violations: list[str],
    repaired: list[str],
) -> bool:
    """Check WorkOrder.md against the registries; returns whether the project keeps one."""
    document = load_work_order()
    if document is None:
        return False

    state = registry_state(registries)
    if fix:
        synchronized, notes = work_order.synchronize(document, state)
        if notes:
            save_work_order(synchronized)
            repaired.extend(f"{WORK_ORDER_PATH}: {note}" for note in notes)

        document = synchronized

    violations.extend(f"{WORK_ORDER_PATH}: {message}" for message in work_order.violations_of(document, state))

    return True


def print_work_order() -> int:
    """Print the current stage, the steps that can be taken up now, and what waits in 未配置."""
    document = load_work_order()
    if document is None:
        print(f"no {WORK_ORDER_PATH} under {PROJECT_ROOT}")
        return 0

    registries = {kind.name: load_registry(kind) for kind in KINDS.values()}
    state = registry_state(registries)
    stage, steps = work_order.next_steps(document)

    if steps:
        print(f"current stage: {stage or '(before the first stage)'}")
    elif work_order.stage_progress(document):
        print("every step of the order is ticked")
    else:
        print("the order has no steps yet")

    for step in steps:
        print(f"  next: {step.text}")
        print(f"    -> {recommended_command(step, state)}")

    unplaced = work_order.unplaced_entries(document)
    print(f"unplaced: {len(unplaced)}")
    for entry in unplaced:
        print(f"  {entry.text}")

    print("stages:")
    for progress in work_order.stage_progress(document):
        print(f"  {progress.ticked}/{progress.total} {progress.title or '(no stage)'}")

    return 0


def recommended_command(step: work_order.OrderLine, state: work_order.RegistryState) -> str:
    """The command that takes up `step`, worked out from the IDs on it that are still open.

    A D-### first on the line goes to decide alone, because decide settles one entry
    per run. Otherwise every open ID goes to discuss-draft joined as "B-003 / B-002",
    the way a bundled WorkOrder.md line writes them.
    """
    open_identifiers = [identifier for identifier in step.identifiers if identifier in state.open_titles]
    if not open_identifiers:
        return "not an open registry entry; done by hand, then tick the line"

    first_identifier = open_identifiers[0]
    feature_name = feature_directory_of(first_identifier)
    if feature_name is not None:
        return f"in progress as {FEATURES_PATH}/{feature_name}; /workflow:status shows its next step"

    others = open_identifiers[1:]
    if first_identifier.startswith(DECISION.prefix):
        suffix = (f" (the line also owns {' / '.join(others)})" if others else "")
        return f"/workflow:decide {first_identifier}{suffix}"

    return f"/workflow:discuss-draft {' / '.join(open_identifiers)}"


def feature_directory_of(identifier: str) -> str | None:
    """Find a feature by any ID in its prefix, independent of work order."""
    features_directory = os.path.join(PROJECT_ROOT, FEATURES_PATH)
    if not os.path.isdir(features_directory):
        return None

    for name in sorted(os.listdir(features_directory)):
        prefix = BACKLOG_PREFIX.match(name)
        is_matching_identifier = name.upper().startswith(f"{identifier}-")
        if prefix and name[prefix.end():].startswith("-"):
            is_matching_identifier = identifier in backlog_identifiers(prefix.group())

        if is_matching_identifier and os.path.isdir(os.path.join(features_directory, name)):
            return name

    return None


# ---------------------------------------------------------------------------
# mutations
# ---------------------------------------------------------------------------


def normalize_adr_paths(adr_paths: list[str]) -> list[str] | None:
    normalized_paths: list[str] = []
    for adr_path in adr_paths:
        normalized = adr_path.replace("\\", "/")
        if not normalized.startswith((f"{LEGACY_ROOT.as_posix()}/", f"{MODERN_ROOT.as_posix()}/")):
            normalized = os.path.relpath(os.path.abspath(adr_path), PROJECT_ROOT).replace("\\", "/")

        if not os.path.exists(os.path.join(PROJECT_ROOT, normalized)):
            print(f"ADR does not exist: {normalized}", file=sys.stderr)
            return None

        normalized_paths.append(normalized)

    return normalized_paths


def close(
    kind: RegistryKind,
    identifier: int,
    adr_paths: list[str],
    commits: list[str],
    abandoned: bool,
    note: str | None,
) -> int:
    label = format_id(kind, identifier)

    if note is not None and (not note.strip() or "）" in note or "・" in note):
        print("--note must be a short phrase without full-width parentheses or the ・ separator.", file=sys.stderr)
        return 1

    if not exists(kind.ledger_path):
        print(f"{kind.ledger_path} does not exist under {PROJECT_ROOT}; nothing to close.", file=sys.stderr)
        return 1

    if kind is DECISION:
        if commits or abandoned:
            print("a decision closes with --adr only; --commit and --abandoned apply to B-### entries.", file=sys.stderr)
            return 1
        if not adr_paths:
            print("closing a decision requires at least one --adr.", file=sys.stderr)
            return 1
    elif not adr_paths and not commits:
        print("closing a backlog item requires at least one --adr or --commit.", file=sys.stderr)
        return 1

    for commit in commits:
        if not COMMIT_BODY_PATTERN.match(f"- **コミット**: `{commit}`"):
            print(f"not a commit hash (7-40 hex digits): {commit}", file=sys.stderr)
            return 1

    registry = load_registry(kind)

    section = registry.ledger.find(identifier)
    if section is None:
        location = "the archive (already closed)" if registry.archive.find(identifier) else "neither file"
        print(f"{label} is not in the ledger; found in {location}.", file=sys.stderr)
        return 1

    parsed = split_priority(section.heading)
    if parsed is None:
        print(f"{label} heading carries no priority marker, so its title cannot be extracted: {section.heading}", file=sys.stderr)
        return 1

    title = parsed[0]

    normalized_paths = normalize_adr_paths(adr_paths)
    if normalized_paths is None:
        return 1

    marker = kind.closed_markers[1] if abandoned else kind.closed_markers[0]
    if note:
        marker = f"{marker}・{note.strip()}"
    heading = f"## {label} {title}（{marker}）"
    body_lines = [f"- **ADR**: `{path}`" for path in normalized_paths]
    body_lines.extend(f"- **コミット**: `{commit}`" for commit in commits)

    registry.ledger.sections.remove(section)
    insert_ordered(
        registry.archive,
        Section(identifier=identifier, heading=heading[3:], lines=build_block(heading, body_lines, registry.archive.newline)),
    )

    save(registry.ledger)
    save(registry.archive)

    repaired: list[str] = []
    audit_header(registry, True, repaired)

    print(f"closed {label} {title}（{marker}）")
    for path in normalized_paths:
        print(f"  ADR: {path}")
    for commit in commits:
        print(f"  commit: {commit}")

    print(f"  moved into {kind.archive_path}; {len(registry.ledger.sections)} entries remain open")
    for message in repaired:
        print(f"  {message}")

    print_work_order_notes(sync_work_order())

    return 0


def read_body(body_file: str) -> list[str]:
    # Decode stdin as UTF-8 rather than trusting sys.stdin, whose encoding follows the
    # console locale: on a Japanese Windows shell it is cp932, and reading UTF-8 bytes
    # through it turns every multi-byte character into surrogates that no UTF-8 write
    # can encode again. Entry bodies are prose in whatever language the project writes.
    if body_file == "-":
        body = sys.stdin.buffer.read().decode("utf-8")
    else:
        with open(body_file, encoding="utf-8") as handle:
            body = handle.read()

    return [line.rstrip("\r\n") for line in body.strip().splitlines()]


def add(kind: RegistryKind, title: str, priority: str, body_file: str, identifier: int | None) -> int:
    # A missing backlog ledger may be created, but only inside a project that already
    # keeps the decision ledger. Without that anchor a wrong working directory used
    # to receive a fresh ledger of its own and the command still succeeded, so the
    # entry vanished from the real project with nothing to show for it.
    if not exists(kind.ledger_path) and not exists(DECISION.ledger_path):
        if kind is DECISION:
            print(f"{kind.ledger_path} does not exist under {PROJECT_ROOT}; run /workflow:init first.", file=sys.stderr)
        else:
            print(
                f"neither {kind.ledger_path} nor {DECISION.ledger_path} exists under {PROJECT_ROOT}; "
                "run this from the project root, or /workflow:init first.",
                file=sys.stderr,
            )

        return 1

    registry = load_registry(kind)

    if identifier is None:
        identifier = registry.next_id()
    elif registry.holds(identifier):
        print(f"{format_id(kind, identifier)} is already in use; IDs are never reassigned.", file=sys.stderr)
        return 1

    body_lines = read_body(body_file)
    if not body_lines:
        print("Refusing to file an entry with an empty body.", file=sys.stderr)
        return 1

    heading = f"## {format_id(kind, identifier)} {title}（{priority}）"
    insert_ordered(
        registry.ledger,
        Section(identifier=identifier, heading=heading[3:], lines=build_block(heading, body_lines, registry.ledger.newline)),
    )
    save(registry.ledger)

    repaired: list[str] = []
    audit_header(registry, True, repaired)

    print(f"filed {format_id(kind, identifier)} {title}（{priority}）")
    print(f"  in {os.path.join(PROJECT_ROOT, kind.ledger_path)}")
    for message in repaired:
        print(f"  {message}")

    print_work_order_notes(sync_work_order())

    return 0


def append(kind: RegistryKind, identifier: int, body_file: str) -> int:
    """Add lines to the end of an open entry's body, keeping its heading and ID.

    Entries accumulate dated notes over their life - a re-check against a new
    engine version, an interim conclusion from a discussion that stopped short
    of a decision. This is the one sanctioned way to write into an entry's body
    without touching the file by hand.
    """
    label = format_id(kind, identifier)

    if not exists(kind.ledger_path):
        print(f"{kind.ledger_path} does not exist under {PROJECT_ROOT}; nothing to append to.", file=sys.stderr)
        return 1

    registry = load_registry(kind)
    section = registry.ledger.find(identifier)
    if section is None:
        location = "the archive (already closed)" if registry.archive.find(identifier) else "neither file"
        print(f"{label} is not in the ledger; found in {location}.", file=sys.stderr)
        return 1

    body_lines = read_body(body_file)
    if not body_lines:
        print("Refusing to append an empty body.", file=sys.stderr)
        return 1

    # Splice the new lines in after the last body line and leave every other line
    # as it is. Rebuilding the block would drop the blank lines inside the body and
    # restyle the separator the entry already has.
    insert_at = section.trailing_run_start
    newline = registry.ledger.newline
    last_body_line = section.lines[insert_at - 1]
    if not last_body_line.endswith(("\n", "\r")):
        # The entry is the last thing in a file without a final newline.
        section.lines[insert_at - 1] = last_body_line + newline

    section.lines[insert_at:insert_at] = [body_line + newline for body_line in body_lines]
    save(registry.ledger)

    print(f"appended {len(body_lines)} line(s) to {label} {section.heading}")

    return 0


def migrate(source_kind: RegistryKind, identifier: int) -> int:
    """Move a ledger entry into the other registry, leaving a tombstone behind.

    The entry keeps its heading (priority and any annotation) and its body, gains a
    first line naming the old ID, and takes the next free ID of the target
    registry. The old ID stays reserved in the source archive as a tombstone so
    that ADRs and design documents citing it still resolve.
    """
    target_kind = BACKLOG if source_kind is DECISION else DECISION
    label = format_id(source_kind, identifier)

    if not exists(source_kind.ledger_path):
        print(f"{source_kind.ledger_path} does not exist under {PROJECT_ROOT}; nothing to migrate.", file=sys.stderr)
        return 1

    if target_kind is DECISION and not exists(target_kind.ledger_path):
        print(f"{target_kind.ledger_path} does not exist under {PROJECT_ROOT}; run /workflow:init first.", file=sys.stderr)
        return 1

    source = load_registry(source_kind)
    target = load_registry(target_kind)

    section = source.ledger.find(identifier)
    if section is None:
        location = "the archive (already closed)" if source.archive.find(identifier) else "neither file"
        print(f"{label} is not in the ledger; found in {location}.", file=sys.stderr)
        return 1

    parsed = split_priority(section.heading)
    if parsed is None:
        print(f"{label} heading carries no priority marker, so its title cannot be extracted: {section.heading}", file=sys.stderr)
        return 1

    title, priority = parsed
    new_identifier = target.next_id()
    new_label = format_id(target_kind, new_identifier)
    today = datetime.date.today().isoformat()

    new_heading = f"## {new_label} {title}（{priority}）"
    new_body = [f"- **旧 ID**: {label}（{today} に {target_kind.ledger_label} へ移管）", *section.verbatim_body_lines]
    tombstone_heading = f"## {label} {title}（移管・{new_label}）"

    source.ledger.sections.remove(section)
    insert_ordered(
        source.archive,
        Section(identifier=identifier, heading=tombstone_heading[3:], lines=build_block(tombstone_heading, [], source.archive.newline)),
    )
    insert_ordered(
        target.ledger,
        Section(identifier=new_identifier, heading=new_heading[3:], lines=build_block(new_heading, new_body, target.ledger.newline)),
    )

    save(source.ledger)
    save(source.archive)
    save(target.ledger)

    repaired: list[str] = []
    audit_header(source, True, repaired)
    audit_header(target, True, repaired)

    print(f"migrated {label} -> {new_label} {title}（{priority}）")
    print(f"  tombstone left in {source_kind.archive_path}; entry now in {target_kind.ledger_path}")
    for message in repaired:
        print(f"  {message}")

    print_work_order_notes(sync_work_order())

    return 0


# ---------------------------------------------------------------------------
# CLI
# ---------------------------------------------------------------------------


def parse_identifier(raw: str) -> tuple[RegistryKind, int]:
    match = re.fullmatch(r"(?:([A-Z])-)?(\d{1,3})", raw.strip())
    if not match or (match.group(1) and match.group(1) not in KINDS_BY_PREFIX):
        raise argparse.ArgumentTypeError(f"expected an ID like D-227 or B-012, got {raw!r}")

    # A bare number keeps its historical meaning: a decision.
    kind = KINDS_BY_PREFIX[match.group(1)] if match.group(1) else DECISION

    return kind, int(match.group(2))


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    subparsers = parser.add_subparsers(dest="command", required=True)

    audit_parser = subparsers.add_parser("audit", help="validate the registry invariants")
    audit_parser.add_argument("--fix", action="store_true", help="repair ordering and the numbering block in place")

    next_parser = subparsers.add_parser("next-id", help="print the next free ID of a registry")
    next_parser.add_argument("--kind", choices=sorted(KINDS), default=DECISION.name)

    close_parser = subparsers.add_parser("close", help="move one entry from the ledger into the archive")
    close_parser.add_argument("identifier", type=parse_identifier, metavar="D-###|B-###")
    close_parser.add_argument("--adr", action="append", default=[], metavar="PATH", help="repo-relative ADR path; repeat for several")
    close_parser.add_argument("--commit", action="append", default=[], metavar="HASH", help="B-### only: commit that landed the work; repeat for several")
    close_parser.add_argument("--abandoned", action="store_true", help="B-### only: close as abandoned (中止) instead of done (完了)")
    close_parser.add_argument("--note", default=None, metavar="TEXT", help="short qualifier appended to the marker, e.g. 却下 → （決定済み・却下）")

    append_parser = subparsers.add_parser("append", help="append body lines to an open entry")
    append_parser.add_argument("identifier", type=parse_identifier, metavar="D-###|B-###")
    append_parser.add_argument("--body-file", required=True, metavar="PATH", help="markdown lines to append, or - to read stdin")

    add_parser = subparsers.add_parser("add", help="insert a new entry at its ID-ordered position")
    add_parser.add_argument("--kind", choices=sorted(KINDS), default=None, help="which registry; inferred from --id when given, else decision")
    add_parser.add_argument("--title", required=True)
    add_parser.add_argument("--priority", required=True, choices=["P0", "P1", "P2", "P3"])
    add_parser.add_argument("--body-file", required=True, metavar="PATH", help="markdown body, or - to read stdin")
    add_parser.add_argument("--id", type=parse_identifier, default=None, metavar="D-###|B-###", help="override the assigned ID")

    migrate_parser = subparsers.add_parser("migrate", help="move a ledger entry to the other registry, leaving a tombstone")
    migrate_parser.add_argument("identifier", type=parse_identifier, metavar="D-###|B-###")

    subparsers.add_parser("work-order", help="print the current stage of WorkOrder.md and the steps to take up next")

    args = parser.parse_args(argv)

    if args.command == "audit":
        return audit(args.fix)

    if args.command == "work-order":
        return print_work_order()

    if args.command == "next-id":
        registry = load_registry(KINDS[args.kind])
        print(format_id(registry.kind, registry.next_id()))
        return 0

    if args.command == "close":
        kind, identifier = args.identifier
        return close(kind, identifier, args.adr, args.commit, args.abandoned, args.note)

    if args.command == "append":
        kind, identifier = args.identifier
        return append(kind, identifier, args.body_file)

    if args.command == "migrate":
        kind, identifier = args.identifier
        return migrate(kind, identifier)

    if args.id is not None:
        kind, identifier = args.id
        if args.kind and KINDS[args.kind] is not kind:
            print(f"--kind {args.kind} contradicts the prefix of --id {format_id(kind, identifier)}.", file=sys.stderr)
            return 1
    else:
        kind, identifier = KINDS[args.kind or DECISION.name], None

    return add(kind, args.title, args.priority, args.body_file, identifier)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
