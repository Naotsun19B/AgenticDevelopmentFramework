"""Read the knowledge the user keeps for every session of every harness.

The knowledge lies in the user data area and belongs to the user: rules that
always apply, and an index of lessons that are read when one is needed. The
deploy tool hands both to each harness through a block in its instruction
file. It reads these files and never writes, moves or removes them.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Final

from locations import KNOWLEDGE_LESSON_INDEX_PATH, KNOWLEDGE_RULES_PATH, Locations
from text_blocks import is_marker_line

# The knowledge files, in the order a session reads them: what always applies comes first.
_KNOWLEDGE_PATHS: Final = (KNOWLEDGE_RULES_PATH, KNOWLEDGE_LESSON_INDEX_PATH)

# Knowledge files a session needs only when its work matches one of their lines, so a session can read them
# itself at the start of the work instead of carrying their text all along. The rules always apply and are
# not among them.
_ON_DEMAND_PATHS: Final = frozenset((KNOWLEDGE_LESSON_INDEX_PATH,))

# Line ending the text of a knowledge file is handed on with.
_LINE_FEED: Final = "\n"


class KnowledgeError(Exception):
    """Raised when a knowledge file cannot be handed to the harnesses as it is."""


@dataclass(frozen=True)
class KnowledgeFile:
    """One knowledge file of the user that has something in it."""

    # Path of the file relative to the framework root.
    relative_path: str

    # Text of the file with line feeds, without the blank lines around it.
    text: str

    # Whether a session can read the file itself when its work needs it, instead of carrying its text.
    can_be_read_on_demand: bool = False


def load_knowledge_files(locations: Locations) -> tuple[KnowledgeFile, ...]:
    """Return the knowledge files that exist and are not blank, in the order a session reads them.

    A file that is not UTF-8 text, or that carries a marker line of a managed
    block, is refused: a harness that gets the text itself would read a block
    that ends in the middle of it.
    """
    knowledge_files: list[KnowledgeFile] = []
    for relative_path in _KNOWLEDGE_PATHS:
        knowledge_path = locations.adf_path(relative_path)
        if not knowledge_path.is_file():
            continue

        try:
            raw_text = knowledge_path.read_bytes().decode("utf-8-sig")
        except (OSError, UnicodeDecodeError) as error:
            raise KnowledgeError(f"{knowledge_path}: the file cannot be read as UTF-8 text: {error}") from error

        text_lines = raw_text.splitlines()
        marker_numbers = [
            line_index + 1 for line_index, text_line in enumerate(text_lines) if is_marker_line(text_line)
        ]
        if marker_numbers:
            raise KnowledgeError(
                f"{knowledge_path}: line {marker_numbers[0]} reads as a marker of a managed block; "
                "reword it, then run the command again"
            )

        text = _LINE_FEED.join(text_lines).strip(_LINE_FEED)
        if text.strip():
            knowledge_files.append(
                KnowledgeFile(
                    relative_path=relative_path,
                    text=text,
                    can_be_read_on_demand=(relative_path in _ON_DEMAND_PATHS),
                )
            )

    return tuple(knowledge_files)
