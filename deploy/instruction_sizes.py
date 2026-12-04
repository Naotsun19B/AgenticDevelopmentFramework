"""Point out how close the Codex instruction file comes to the size at which Codex warns.

Codex reads its user-level instruction file whole and never cuts it. When the
instructions of a session, that file and the project's AGENTS.md together,
are larger than ``project_doc_max_bytes`` of its configuration, it warns at
the start of every session. Only the project's file is cut, at that size of
its own. This was checked against the sources of Codex CLI v0.174.0.

The size is that of the whole file as the plan would leave it, the user's own
text outside the managed blocks included, with the white space at both ends
trimmed as Codex trims it. Nothing here writes to the disk.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from desired_states import DesiredState
from locations import ROOT_CODEX, Locations
from planners import ACTION_REMOVE, Plan
from registrars import codex_config
from text_blocks import TextDocument, TextDocumentError, load_text_document

# Key of the Codex configuration that sets the size at which Codex warns about the instructions.
_PROJECT_DOC_MAX_BYTES_KEY: Final = "project_doc_max_bytes"

# Size at which Codex warns when its configuration does not set one.
_DEFAULT_PROJECT_DOC_MAX_BYTES: Final = 32768

# The file is pointed out as close to the size once less than the size divided by this is left, a quarter.
# The project's AGENTS.md counts towards the same size, and such files commonly run from under one kilobyte
# to about eight, so with less than a quarter of the default left an ordinary project can raise the warning.
_CLOSE_SHARE_DIVISOR: Final = 4


@dataclass(frozen=True)
class _SizeLimit:
    """The size at which Codex warns, and where it was taken from."""

    # Number of bytes above which Codex warns.
    byte_count: int

    # Where the number comes from, as the note names it.
    source: str


def codex_instruction_notes(plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
    """Return a note for every Codex instruction file the deploy writes to that is at or close to the size.

    A file whose markers do not pair up is left out: the plan reports it as a
    conflict and is not applied.
    """
    instruction_files = sorted(
        {text_block.file_path for text_block in desired_state.text_blocks if text_block.root_key == ROOT_CODEX}
    )
    if not instruction_files:
        return ()

    warning_limit = _warning_limit(locations)
    limit_label = f"{warning_limit.byte_count} bytes of {_PROJECT_DOC_MAX_BYTES_KEY} ({warning_limit.source})"
    notes: list[str] = []
    for instruction_file in instruction_files:
        instruction_path = locations.path_of(ROOT_CODEX, instruction_file)
        try:
            planned_document = _planned_document(plan, locations, instruction_file)
        except TextDocumentError:
            continue

        instruction_size = len("".join(planned_document.lines).strip().encode("utf-8"))
        room_left = warning_limit.byte_count - instruction_size
        if room_left < 0:
            notes.append(
                f"codex: {instruction_path} comes to {instruction_size} bytes, {-room_left} bytes over the "
                f"{limit_label}; Codex still reads all of it, but warns at the start of every session"
            )
        elif room_left < warning_limit.byte_count // _CLOSE_SHARE_DIVISOR:
            notes.append(
                f"codex: {instruction_path} comes to {instruction_size} bytes, {room_left} bytes short of the "
                f"{limit_label}; a project's AGENTS.md counts towards the same size, and above it Codex warns "
                "at the start of every session"
            )

    return tuple(notes)


def _warning_limit(locations: Locations) -> _SizeLimit:
    """Return the size the Codex configuration sets, or the default when it sets none it could use."""
    configured_size = codex_config(locations).get(_PROJECT_DOC_MAX_BYTES_KEY)
    # A boolean is an int to Python, but not a size to Codex.
    if isinstance(configured_size, int) and not isinstance(configured_size, bool) and configured_size >= 0:
        return _SizeLimit(byte_count=configured_size, source="set in config.toml")

    return _SizeLimit(byte_count=_DEFAULT_PROJECT_DOC_MAX_BYTES, source="Codex's default")


def _planned_document(plan: Plan, locations: Locations, instruction_file: str) -> TextDocument:
    """Return an instruction file as it would be after the plan, in memory only.

    The blocks are removed first and written second, in the order the plan is applied.
    """
    planned_document = load_text_document(locations.path_of(ROOT_CODEX, instruction_file))
    block_operations = [
        block_operation
        for block_operation in plan.text_block_operations
        if (
            block_operation.text_block.root_key == ROOT_CODEX and
            block_operation.text_block.file_path == instruction_file
        )
    ]
    for block_operation in block_operations:
        if block_operation.action == ACTION_REMOVE:
            planned_document.remove_block(block_operation.text_block.name)

    for block_operation in block_operations:
        if block_operation.action != ACTION_REMOVE:
            planned_document.set_block(block_operation.text_block.name, block_operation.text_block.content)

    return planned_document
