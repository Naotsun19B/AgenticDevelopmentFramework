"""Read and change single marked blocks of text files the deploy tool does not own.

The instruction files of a harness belong to the user. The tool owns one
block in such a file, set off by a pair of marker lines, and leaves every
character outside it as it is, line endings included. A file whose markers do
not pair up is never written: guessing where a block ends could cut the
user's own text.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Final

# Marker line that opens the block of the given name.
_BEGIN_MARKER_FORMAT: Final = "<!-- BEGIN ADF {name} -->"

# Marker line that closes the block of the given name.
_END_MARKER_FORMAT: Final = "<!-- END ADF {name} -->"

# Starts of the two marker lines, whatever the name of the block.
_MARKER_PREFIXES: Final = (
    _BEGIN_MARKER_FORMAT.partition("{name}")[0],
    _END_MARKER_FORMAT.partition("{name}")[0],
)

# Line ending of a file the tool creates, and of the content it is given.
_LINE_FEED: Final = "\n"

# Line ending of a file that was saved by a Windows editor.
_CARRIAGE_RETURN_LINE_FEED: Final = "\r\n"

# Suffix of the temporary file a document is written to before it replaces the original.
_TEMPORARY_SUFFIX: Final = ".adf-tmp"


class TextDocumentError(Exception):
    """Raised when a text file cannot be used as a document with marked blocks."""


@dataclass
class TextDocument:
    """A text file held in memory as the lines it was read with."""

    # Path of the file.
    path: Path

    # Lines of the file, each with the line ending it had.
    lines: list[str]

    # Line ending the lines of a block are written with: the one the file uses.
    line_ending: str

    # Whether the content differs from what is on disk.
    is_changed: bool = False

    def block_content(self, name: str) -> str | None:
        """Return the text between the markers of a block, with line feeds, or None when there is no such block."""
        block_range = self._block_range(name)
        if block_range is None:
            return None

        inner_lines = self.lines[block_range[0] + 1:block_range[1]]
        return _LINE_FEED.join(line.rstrip("\r\n") for line in inner_lines)

    def set_block(self, name: str, content: str) -> None:
        """Replace the content of a block, or append the block when the file has none."""
        block_lines = [
            line + self.line_ending
            for line in (
                _BEGIN_MARKER_FORMAT.format(name=name),
                *content.strip(_LINE_FEED).split(_LINE_FEED),
                _END_MARKER_FORMAT.format(name=name),
            )
        ]
        block_range = self._block_range(name)
        if block_range is not None:
            self.lines[block_range[0]:block_range[1] + 1] = block_lines
        else:
            if self.lines and not self.lines[-1].endswith(("\r", "\n")):
                self.lines[-1] += self.line_ending

            if self.lines and self.lines[-1].strip() != "":
                self.lines.append(self.line_ending)

            self.lines.extend(block_lines)

        self.is_changed = True

    def remove_block(self, name: str) -> None:
        """Remove a block with its markers, and the blank line that set it off from the text before it."""
        block_range = self._block_range(name)
        if block_range is None:
            return

        first_line_index = block_range[0]
        if first_line_index > 0 and self.lines[first_line_index - 1].strip() == "":
            first_line_index -= 1

        del self.lines[first_line_index:block_range[1] + 1]
        self.is_changed = True

    def save(self) -> None:
        """Write the file back in a single step, if anything changed."""
        if not self.is_changed:
            return

        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path = self.path.with_name(self.path.name + _TEMPORARY_SUFFIX)
        temporary_path.write_bytes("".join(self.lines).encode("utf-8"))
        os.replace(temporary_path, self.path)
        self.is_changed = False

    def _block_range(self, name: str) -> tuple[int, int] | None:
        """Return the line indexes of the two markers of a block, or None when neither is there."""
        begin_marker = _BEGIN_MARKER_FORMAT.format(name=name)
        end_marker = _END_MARKER_FORMAT.format(name=name)
        begin_indexes = [line_index for line_index, line in enumerate(self.lines) if line.strip() == begin_marker]
        end_indexes = [line_index for line_index, line in enumerate(self.lines) if line.strip() == end_marker]
        if not begin_indexes and not end_indexes:
            return None

        if len(begin_indexes) != 1 or len(end_indexes) != 1 or end_indexes[0] < begin_indexes[0]:
            raise TextDocumentError(f"{self.path}: the markers of the block '{name}' do not form one pair")

        return (begin_indexes[0], end_indexes[0])


def is_marker_line(line: str) -> bool:
    """Return whether a line reads as a marker of some block.

    Content that carries such a line cannot be put into a block: it would
    close the block early or open another one inside it.
    """
    return line.strip().startswith(_MARKER_PREFIXES)


def load_text_document(path: Path) -> TextDocument:
    """Load a text file. A missing file is an empty document that is created when saved."""
    if not path.exists():
        return TextDocument(path=path, lines=[], line_ending=_LINE_FEED)

    try:
        text = path.read_bytes().decode("utf-8")
    except (OSError, UnicodeDecodeError) as error:
        raise TextDocumentError(f"{path}: the file cannot be read as UTF-8 text: {error}") from error

    line_ending = (_CARRIAGE_RETURN_LINE_FEED if _CARRIAGE_RETURN_LINE_FEED in text else _LINE_FEED)
    return TextDocument(path=path, lines=text.splitlines(keepends=True), line_ending=line_ending)
