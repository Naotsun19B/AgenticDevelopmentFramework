"""Tell apart the lines of a markdown file that only show examples.

The registry templates and WorkOrder.md show example entries inside HTML
comments and fenced code blocks. Those lines look exactly like real entries, so
every reader that counts entries has to skip them the same way; counting them
once made the first real entry in a fresh project B-002.
"""

from __future__ import annotations


def comment_open_after(line: str, is_inside_comment: bool) -> bool:
    """Whether an HTML comment is still open at the end of `line`.

    Scans every `<!--` and `-->` on the line in order, so a comment that opens and
    closes on one line leaves the state unchanged.
    """
    position = 0
    is_open = is_inside_comment
    while True:
        if is_open:
            end = line.find("-->", position)
            if end < 0:
                return True

            is_open = False
            position = end + len("-->")
        else:
            start = line.find("<!--", position)
            if start < 0:
                return False

            is_open = True
            position = start + len("<!--")


def example_line_flags(lines: list[str]) -> list[bool]:
    """For each line, whether it sits inside an HTML comment or a fenced code block.

    A line is flagged by the state at its start, so the line that opens a comment or
    a fence is not itself an example, and the line that closes one is.
    """
    flags: list[bool] = []
    is_inside_comment = False
    is_inside_fence = False
    for line in lines:
        stripped = line.rstrip("\r\n")
        flags.append(is_inside_comment or is_inside_fence)

        if not is_inside_comment and stripped.lstrip().startswith(("```", "~~~")):
            is_inside_fence = not is_inside_fence

        if not is_inside_fence:
            is_inside_comment = comment_open_after(stripped, is_inside_comment)

    return flags
