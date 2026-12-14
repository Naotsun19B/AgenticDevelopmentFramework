"""Collect what the user should know about how each harness will take the planned result.

What a harness makes of the files a deploy leaves (how large an instruction
file it reads without warning, for one) is the harness's own, so each adapter
writes its notes. Nothing here writes to the disk.
"""

from __future__ import annotations

from desired_states import DesiredState
from harness_adapters import adapter_of, pack_harnesses
from locations import Locations
from planners import ACTION_REMOVE, Plan
from text_blocks import TextDocument, load_text_document


def harness_plan_notes(plan: Plan, desired_state: DesiredState, locations: Locations) -> tuple[str, ...]:
    """Return the notes of every harness about the planned result, in order of harness name."""
    return tuple(
        plan_note
        for harness in pack_harnesses()
        for plan_note in adapter_of(harness).plan_notes(plan, desired_state, locations)
    )


def planned_text_document(plan: Plan, locations: Locations, root_key: str, file_path: str) -> TextDocument:
    """Return a file with managed blocks as it would be after the plan, in memory only.

    The blocks are removed first and written second, in the order the plan is
    applied. A file whose markers do not pair up raises TextDocumentError.
    """
    planned_document = load_text_document(locations.path_of(root_key, file_path))
    block_operations = [
        block_operation
        for block_operation in plan.text_block_operations
        if (
            block_operation.text_block.root_key == root_key and
            block_operation.text_block.file_path == file_path
        )
    ]
    for block_operation in block_operations:
        if block_operation.action == ACTION_REMOVE:
            planned_document.remove_block(block_operation.text_block.name)

    for block_operation in block_operations:
        if block_operation.action != ACTION_REMOVE:
            planned_document.set_block(block_operation.text_block.name, block_operation.text_block.content)

    return planned_document
