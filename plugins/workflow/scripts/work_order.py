"""Read WorkOrder.md and keep it in step with the D-### / B-### registries.

The registries say *what* is open; they do not say in which order the open
entries are taken up. Projects kept that order in hand-written documents, and
every closure or new filing had to be mirrored there by hand. The mirroring did
not hold: one project's roadmap repeatedly lacked entries that completion reports
had filed, and finished work stayed unticked until someone cross-checked the
archives.

WorkOrder.md holds only the order. It is free-form markdown, edited by hand or by
the skills, with three level-2 sections recognised by name (a leading "1." style
number is allowed):

  * 作業順 - stages (level-3 headings) of checkbox lines. A line owns the IDs it
    starts with; several IDs joined by "/" or "+" form a bundle that is taken up
    as one feature. IDs mentioned later in a line are references, not ownership.
  * 未配置 - open entries that were filed but have no place yet.
  * 順序の外 - open entries deliberately kept out of the order, as bullets or
    table rows.

Every open entry is owned by exactly one line across the three sections. The
mechanical part of the mirroring - ticking a line whose IDs all closed, parking a
new entry in 未配置, renaming a migrated ID - is done by `synchronize`, which the
registry script runs after each command that changes which entries are open.
Placing an entry, bundling and staging stay with the reader.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Final

from markdown_regions import example_line_flags

# Section keys, used in place of the Japanese heading text.
ORDER_SECTION: Final = "order"
UNPLACED_SECTION: Final = "unplaced"
OUTSIDE_SECTION: Final = "outside"

# Heading text each section is recognised by, matched against the start of the heading.
_SECTION_NAMES: Final = (
    (ORDER_SECTION, "作業順"),
    (UNPLACED_SECTION, "未配置"),
    (OUTSIDE_SECTION, "順序の外"),
)

# Heading written when a parked entry needs an 未配置 section that the file lacks.
_UNPLACED_HEADING: Final = "## 未配置"

# Marks an order line that does not wait for the lines above it in its stage.
PARALLEL_MARKER: Final = "並行可"

# An approved stage takes precedence over earlier open stages.
ADVANCE_MARK: Final = "（先行着手承認済み）"

_LEVEL_TWO_HEADING_PATTERN: Final = re.compile(r"^## (?:\d+\.\s*)?(?P<name>.+?)\s*$")
_STAGE_HEADING_PATTERN: Final = re.compile(r"^### (?P<title>.+?)\s*$")
_CHECKBOX_PATTERN: Final = re.compile(r"^- \[(?P<mark>[ xX])\] (?P<rest>.*)$")
_BULLET_PATTERN: Final = re.compile(r"^- (?P<rest>.*)$")
_TABLE_ROW_PATTERN: Final = re.compile(r"^\|(?P<rest>[^|]*)\|")
_LEADING_IDENTIFIERS_PATTERN: Final = re.compile(
    r"^\s*(?:~~)?(?P<identifiers>[DB]-\d{3}(?:\s*[/+]\s*[DB]-\d{3})*)(?!\d)"
)
_IDENTIFIER_PATTERN: Final = re.compile(r"[DB]-\d{3}")


@dataclass(frozen=True)
class OrderLine:
    """One line of WorkOrder.md that owns registry IDs or is a step of the order."""

    # Zero-based position of the line in the file.
    line_index: int

    # The section the line sits in: ORDER_SECTION, UNPLACED_SECTION or OUTSIDE_SECTION.
    section: str

    # Title of the stage heading above the line; None outside the order section or before its first stage.
    stage: str | None

    # IDs the line starts with, as written (prefix letter, hyphen, three digits); empty for a step that is not a
    # registry entry.
    identifiers: tuple[str, ...]

    # Whether the line is a checkbox line.
    is_checkbox: bool

    # Whether the checkbox is ticked; always False for a line that is not a checkbox.
    is_checked: bool

    # The line without its line ending.
    text: str

    @property
    def is_parallel(self) -> bool:
        """Whether the line is marked as not waiting for the lines above it."""
        return PARALLEL_MARKER in self.text


@dataclass(frozen=True)
class WorkOrder:
    """A parsed WorkOrder.md: its raw lines and the lines the registries care about."""

    # The file's lines with their endings, as read.
    lines: tuple[str, ...]

    # Line ending used for lines this module writes.
    newline: str

    # Owning lines and order steps, in file order.
    entries: tuple[OrderLine, ...]

    # Line index of each recognised section heading, keyed by section.
    section_headings: dict[str, int]

    # Line index of every level-2 heading outside comments and fenced code, tracked or not.
    level_two_headings: tuple[int, ...]

    # Only one explicit approval can override the normal order.
    approved_stage: str | None = None

    def owners_of(self, identifier: str) -> list[OrderLine]:
        """The lines that own `identifier`."""
        return [entry for entry in self.entries if identifier in entry.identifiers]

    def section_end(self, section: str) -> int:
        """Index just past the last line of `section`: the next level-2 heading, or the end of the file."""
        start = self.section_headings[section]

        return min((index for index in self.level_two_headings if index > start), default=len(self.lines))


@dataclass(frozen=True)
class RegistryState:
    """What the registries say about every ID, in the form WorkOrder.md is checked against."""

    # Open entries and their titles, keyed by ID in its written form.
    open_titles: dict[str, str]

    # IDs closed as decided, done or abandoned.
    closed: frozenset[str]

    # IDs migrated to the other registry, mapped to the ID they carry now.
    migrated: dict[str, str]

    def is_known(self, identifier: str) -> bool:
        """Whether either registry has ever held `identifier`."""
        return identifier in self.open_titles or identifier in self.closed or identifier in self.migrated


def parse(text: str, newline: str) -> WorkOrder:
    """Parse WorkOrder.md, skipping example lines inside comments and fenced code."""
    lines = tuple(text.splitlines(keepends=True))
    example_flags = example_line_flags(list(lines))
    entries: list[OrderLine] = []
    section_headings: dict[str, int] = {}
    level_two_headings: list[int] = []
    current_section: str | None = None
    current_stage: str | None = None
    approvals: list[str] = []

    for line_index, line in enumerate(lines):
        if example_flags[line_index]:
            continue

        stripped = line.rstrip("\r\n")
        heading_match = _LEVEL_TWO_HEADING_PATTERN.match(stripped)
        if heading_match:
            level_two_headings.append(line_index)
            current_section = _section_of(heading_match.group("name"))
            current_stage = None
            if current_section is not None and current_section not in section_headings:
                section_headings[current_section] = line_index
            continue

        if current_section is None:
            continue

        stage_match = _STAGE_HEADING_PATTERN.match(stripped)
        if stage_match:
            current_stage = stage_match.group("title")
            if current_section == ORDER_SECTION and current_stage.endswith(ADVANCE_MARK):
                current_stage = current_stage.removesuffix(ADVANCE_MARK)
                approvals.append(current_stage)
            continue

        entry = _classify(line_index, stripped, current_section, current_stage)
        if entry is not None:
            entries.append(entry)

    return WorkOrder(
        lines=lines,
        newline=newline,
        entries=tuple(entries),
        section_headings=section_headings,
        level_two_headings=tuple(level_two_headings),
        approved_stage=(approvals[0] if len(approvals) == 1 else None),
    )


def _section_of(heading_name: str) -> str | None:
    """The section a level-2 heading opens, or None for a heading the module does not track."""
    for section, name in _SECTION_NAMES:
        if heading_name.startswith(name):
            return section

    return None


def _classify(line_index: int, stripped: str, section: str, stage: str | None) -> OrderLine | None:
    """Turn one line of a tracked section into an OrderLine, or None when it carries nothing to track.

    In the order section only checkbox lines count: a plain bullet there is a note,
    and its IDs are references. The other two sections also accept plain bullets and
    table rows, since an entry parked or set aside has no step to tick.
    """
    checkbox_match = _CHECKBOX_PATTERN.match(stripped)
    if checkbox_match:
        identifiers = _leading_identifiers(checkbox_match.group("rest"))
        if section != ORDER_SECTION and not identifiers:
            return None

        return OrderLine(
            line_index=line_index,
            section=section,
            stage=stage,
            identifiers=identifiers,
            is_checkbox=True,
            is_checked=checkbox_match.group("mark") != " ",
            text=stripped,
        )

    if section == ORDER_SECTION:
        return None

    other_match = _BULLET_PATTERN.match(stripped) or _TABLE_ROW_PATTERN.match(stripped)
    if other_match is None:
        return None

    identifiers = _leading_identifiers(other_match.group("rest"))
    if not identifiers:
        return None

    return OrderLine(
        line_index=line_index,
        section=section,
        stage=None,
        identifiers=identifiers,
        is_checkbox=False,
        is_checked=False,
        text=stripped,
    )


def _leading_identifiers(rest: str) -> tuple[str, ...]:
    """The IDs a line starts with: one ID, or several joined by "/" or "+"."""
    leading_match = _LEADING_IDENTIFIERS_PATTERN.match(rest)
    if leading_match is None:
        return ()

    return tuple(_IDENTIFIER_PATTERN.findall(leading_match.group("identifiers")))


# ---------------------------------------------------------------------------
# synchronization
# ---------------------------------------------------------------------------


def synchronize(work_order: WorkOrder, state: RegistryState) -> tuple[WorkOrder, list[str]]:
    """Apply every mechanical repair and return the result with a note per change.

    The repairs run in an order where each one sees the previous one's result:
    a migrated ID is renamed before ownership is counted, so the renamed line keeps
    the entry and nothing is parked twice.
    """
    notes: list[str] = []
    current = work_order

    for repair in (_rename_migrated, _tick_closed, _drop_closed_asides, _park_unowned):
        current, repair_notes = repair(current, state)
        notes.extend(repair_notes)

    return current, notes


def _rename_migrated(work_order: WorkOrder, state: RegistryState) -> tuple[WorkOrder, list[str]]:
    """Replace a migrated ID with the ID it carries now, on the line that owns it."""
    lines = list(work_order.lines)
    notes: list[str] = []
    for entry in work_order.entries:
        for identifier in entry.identifiers:
            new_identifier = state.migrated.get(identifier)
            if new_identifier is None:
                continue

            # The owned IDs open the line, so the first occurrence is the owned one.
            lines[entry.line_index] = lines[entry.line_index].replace(identifier, new_identifier, 1)
            notes.append(f"renamed migrated {identifier} to {new_identifier}")

    return _reparsed(work_order, lines, notes)


def _tick_closed(work_order: WorkOrder, state: RegistryState) -> tuple[WorkOrder, list[str]]:
    """Tick every unticked order line whose IDs have all closed."""
    lines = list(work_order.lines)
    notes: list[str] = []
    for entry in work_order.entries:
        if (
            entry.section != ORDER_SECTION or
            entry.is_checked or
            not entry.identifiers or
            not all(identifier in state.closed for identifier in entry.identifiers)
        ):
            continue

        lines[entry.line_index] = lines[entry.line_index].replace("- [ ] ", "- [x] ", 1)
        notes.append(f"ticked {' / '.join(entry.identifiers)}")

    return _reparsed(work_order, lines, notes)


def _drop_closed_asides(work_order: WorkOrder, state: RegistryState) -> tuple[WorkOrder, list[str]]:
    """Remove lines of 未配置 and 順序の外 whose IDs have all closed.

    Those sections list open entries only. A closed line in the order section is kept
    as the record of what was done; a closed line elsewhere would only mislead.
    """
    dropped = [
        entry
        for entry in work_order.entries
        if entry.section != ORDER_SECTION and all(identifier in state.closed for identifier in entry.identifiers)
    ]
    dropped_indices = {entry.line_index for entry in dropped}
    lines = [line for index, line in enumerate(work_order.lines) if index not in dropped_indices]
    notes = [f"removed closed {' / '.join(entry.identifiers)} from {_label(entry.section)}" for entry in dropped]

    return _reparsed(work_order, lines, notes)


def _park_unowned(work_order: WorkOrder, state: RegistryState) -> tuple[WorkOrder, list[str]]:
    """Park every open entry that no line owns at the end of the 未配置 section."""
    unowned = [identifier for identifier in state.open_titles if not work_order.owners_of(identifier)]
    if not unowned:
        return work_order, []

    newline = work_order.newline
    new_lines = [f"- {identifier} {state.open_titles[identifier]}{newline}" for identifier in sorted(unowned)]
    lines = list(work_order.lines)

    if UNPLACED_SECTION in work_order.section_headings:
        insert_at = _end_of_content(work_order, UNPLACED_SECTION)
        if insert_at == work_order.section_headings[UNPLACED_SECTION] + 1:
            # The section has no content yet: keep a blank line under its heading.
            new_lines.insert(0, newline)
        lines[insert_at:insert_at] = new_lines
    else:
        # Place a new section in front of 順序の外 when there is one, so the open
        # entries waiting for a place read before those set aside on purpose.
        insert_at = work_order.section_headings.get(OUTSIDE_SECTION, len(lines))
        if insert_at == len(lines) and lines and not lines[-1].endswith(("\n", "\r")):
            lines[-1] += newline
        block = [_UNPLACED_HEADING + newline, newline, *new_lines, newline]
        lines[insert_at:insert_at] = block

    notes = [f"parked {identifier} in {_label(UNPLACED_SECTION)}" for identifier in sorted(unowned)]

    return _reparsed(work_order, lines, notes)


def _end_of_content(work_order: WorkOrder, section: str) -> int:
    """Index just past the last line of `section` that is neither blank nor a separator."""
    heading_index = work_order.section_headings[section]
    last_content = heading_index
    for index in range(heading_index + 1, work_order.section_end(section)):
        if work_order.lines[index].strip() not in ("", "---"):
            last_content = index

    return last_content + 1


def _reparsed(work_order: WorkOrder, lines: list[str], notes: list[str]) -> tuple[WorkOrder, list[str]]:
    """Parse `lines` again when a repair changed anything."""
    if not notes:
        return work_order, notes

    return parse("".join(lines), work_order.newline), notes


def _label(section: str) -> str:
    """The heading text a section is known by, for messages."""
    return dict(_SECTION_NAMES)[section]


# ---------------------------------------------------------------------------
# audit
# ---------------------------------------------------------------------------


def violations_of(work_order: WorkOrder, state: RegistryState) -> list[str]:
    """Every way the file disagrees with the registries, mechanical or not.

    The mechanical disagreements are reported by running `synchronize` and listing
    what it would change, so the audit and the repair can never drift apart.
    """
    violations: list[str] = []

    if ORDER_SECTION not in work_order.section_headings:
        violations.append(f"no '## {_label(ORDER_SECTION)}' section")

    _, pending_repairs = synchronize(work_order, state)
    violations.extend(f"needs repair: {note}" for note in pending_repairs)

    for entry in work_order.entries:
        for identifier in entry.identifiers:
            if not state.is_known(identifier):
                violations.append(f"line {entry.line_index + 1} owns {identifier}, which neither registry holds")

        open_identifiers = [identifier for identifier in entry.identifiers if identifier in state.open_titles]
        if entry.is_checked and open_identifiers:
            violations.append(
                f"line {entry.line_index + 1} is ticked but {', '.join(open_identifiers)} is still open"
            )

    for identifier in state.open_titles:
        owners = work_order.owners_of(identifier)
        if len(owners) > 1:
            line_numbers = ", ".join(str(owner.line_index + 1) for owner in owners)
            violations.append(f"{identifier} is owned by more than one line (lines {line_numbers})")

    return violations


# ---------------------------------------------------------------------------
# next steps
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class StageProgress:
    """How far one stage of the order section has come."""

    # The stage heading's title; None for steps written before the first stage heading.
    title: str | None

    # Number of steps in the stage.
    total: int

    # Number of ticked steps in the stage.
    ticked: int


def stage_progress(work_order: WorkOrder) -> list[StageProgress]:
    """Progress of every stage, in file order."""
    progress: dict[str | None, list[int]] = {}
    for entry in _order_steps(work_order):
        counts = progress.setdefault(entry.stage, [0, 0])
        counts[0] += 1
        counts[1] += (1 if entry.is_checked else 0)

    return [StageProgress(title=title, total=counts[0], ticked=counts[1]) for title, counts in progress.items()]


def next_steps(work_order: WorkOrder) -> tuple[str | None, list[OrderLine]]:
    """The steps that can be taken up now, with the stage they belong to.

    An unfinished approved stage takes priority over the first open stage. Within it, steps are
    taken from the top, so the first unticked step is next; an unticked step marked
    as parallel does not wait for the ones above it and is offered as well.
    """
    steps = _order_steps(work_order)
    unfinished = [entry for entry in steps if not entry.is_checked]
    first_open = next(iter(unfinished), None)
    if work_order.approved_stage is not None:
        first_open = next((entry for entry in unfinished if entry.stage == work_order.approved_stage), first_open)
    if first_open is None:
        return None, []

    candidates = [
        entry
        for entry in steps
        if (
            entry.stage == first_open.stage and
            not entry.is_checked and
            (entry is first_open or entry.is_parallel)
        )
    ]

    return first_open.stage, candidates


def unplaced_entries(work_order: WorkOrder) -> list[OrderLine]:
    """The lines parked in 未配置."""
    return [entry for entry in work_order.entries if entry.section == UNPLACED_SECTION]


def _order_steps(work_order: WorkOrder) -> list[OrderLine]:
    """The checkbox lines of the order section."""
    return [entry for entry in work_order.entries if entry.section == ORDER_SECTION and entry.is_checkbox]
