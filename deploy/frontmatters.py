"""Parse and render the YAML-subset frontmatter used by skills and role definitions.

Only the subset this repository writes is supported: top-level scalar values,
block scalars (``|`` and ``>``) and one level of nested mapping (``metadata``).
Anything else is rejected instead of being guessed at, because a silently
misread frontmatter would produce wrong artifacts for every harness.
The standard library has no YAML parser, and the deploy tool must run without
installing packages.
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Final

# A frontmatter value: a scalar, or one level of nested string mapping.
FrontmatterValue = str | dict[str, str]

# Line that opens and closes the frontmatter block.
_DELIMITER: Final = "---"

# "key: value" or "key:" at the start of a line.
_KEY_PATTERN: Final = re.compile(r"^([A-Za-z0-9_-]+):(?:[ \t]+(.*))?$")

# Scalars that can be written without quotes and still read back unchanged.
_PLAIN_SCALAR_PATTERN: Final = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.,/-]*$")

# Block scalar indicators: literal or folded, keeping or stripping the final newline.
_BLOCK_INDICATORS: Final = ("|", "|-", ">", ">-")


class FrontmatterError(ValueError):
    """Raised when a frontmatter block uses syntax outside the supported subset."""


@dataclass(frozen=True)
class Document:
    """A Markdown file split into its frontmatter fields and its body."""

    # Frontmatter fields in file order. Empty when the file has no frontmatter.
    fields: dict[str, FrontmatterValue]

    # Everything after the closing delimiter line, unchanged.
    body: str


def parse_document(text: str) -> Document:
    """Split a Markdown text into frontmatter fields and body.

    A text that does not start with the delimiter line has no frontmatter and
    is returned as body only.
    """
    lines = text.replace("\r\n", "\n").split("\n")
    if lines[0].strip() != _DELIMITER:
        return Document(fields={}, body=text)

    closing_index = _find_closing_delimiter(lines)
    fields = _parse_fields(lines[1:closing_index])
    body = "\n".join(lines[closing_index + 1:])
    return Document(fields=fields, body=body)


def render_document(fields: dict[str, FrontmatterValue], body: str) -> str:
    """Render frontmatter fields and a body back into a Markdown text."""
    lines = [_DELIMITER]
    for key, value in fields.items():
        if isinstance(value, dict):
            lines.append(f"{key}:")
            for nested_key, nested_value in value.items():
                lines.append(f"  {nested_key}: {_render_scalar(nested_value)}")
        elif "\n" in value:
            lines.extend(_render_block(key, value))
        else:
            lines.append(f"{key}: {_render_scalar(value)}")

    lines.append(_DELIMITER)
    return "\n".join(lines) + "\n" + body


def _find_closing_delimiter(lines: list[str]) -> int:
    """Return the index of the line that closes the frontmatter block."""
    for line_index in range(1, len(lines)):
        if lines[line_index].strip() == _DELIMITER:
            return line_index

    raise FrontmatterError("the frontmatter block is not closed")


def _parse_fields(lines: list[str]) -> dict[str, FrontmatterValue]:
    """Parse the lines between the delimiters into fields."""
    fields: dict[str, FrontmatterValue] = {}
    line_index = 0
    while line_index < len(lines):
        line = lines[line_index]
        line_index += 1
        if not line.strip() or line.lstrip().startswith("#"):
            continue

        if line[0] in " \t":
            raise FrontmatterError(f"unexpected indentation: {line!r}")

        key_match = _KEY_PATTERN.match(line)
        if key_match is None:
            raise FrontmatterError(f"not a 'key: value' line: {line!r}")

        key = key_match.group(1)
        raw_value = (key_match.group(2) or "").strip()

        # Lines that belong to this key: blank lines and indented lines that follow it.
        nested_lines: list[str] = []
        while (
            line_index < len(lines) and
            (not lines[line_index].strip() or lines[line_index][0] in " \t")
        ):
            nested_lines.append(lines[line_index])
            line_index += 1

        if key in fields:
            raise FrontmatterError(f"duplicate key: {key}")

        fields[key] = _parse_value(key, raw_value, nested_lines)

    return fields


def _parse_value(key: str, raw_value: str, nested_lines: list[str]) -> FrontmatterValue:
    """Parse the value of one key from its inline text and its indented lines."""
    has_nested_content = any(nested_line.strip() for nested_line in nested_lines)
    if raw_value in _BLOCK_INDICATORS:
        return _parse_block(raw_value, nested_lines)

    if raw_value == "":
        return (_parse_nested_mapping(key, nested_lines) if has_nested_content else "")

    if has_nested_content:
        raise FrontmatterError(f"multi-line plain scalars are not supported (key: {key})")

    return _parse_scalar(key, raw_value)


def _parse_scalar(key: str, raw_value: str) -> str:
    """Parse a quoted or plain scalar."""
    if raw_value.startswith('"'):
        try:
            parsed_value = json.loads(raw_value)
        except json.JSONDecodeError as error:
            raise FrontmatterError(f"invalid double-quoted scalar (key: {key}): {error}") from error

        if not isinstance(parsed_value, str):
            raise FrontmatterError(f"invalid double-quoted scalar (key: {key})")

        return parsed_value

    if raw_value.startswith("'"):
        if len(raw_value) < 2 or not raw_value.endswith("'"):
            raise FrontmatterError(f"unterminated single-quoted scalar (key: {key})")

        return raw_value[1:-1].replace("''", "'")

    if raw_value[0] in "[{" or raw_value.startswith("- "):
        raise FrontmatterError(f"sequences and inline mappings are not supported (key: {key})")

    return raw_value


def _parse_block(indicator: str, nested_lines: list[str]) -> str:
    """Parse a literal (``|``) or folded (``>``) block scalar."""
    content_lines = list(nested_lines)
    while content_lines and not content_lines[-1].strip():
        content_lines.pop()

    indentation = min(
        (len(content_line) - len(content_line.lstrip(" ")) for content_line in content_lines if content_line.strip()),
        default=0,
    )
    dedented_lines = [content_line[indentation:] for content_line in content_lines]
    separator = ("\n" if indicator.startswith("|") else " ")
    block_text = separator.join(dedented_lines)

    # "-" strips the final newline; without it exactly one is kept.
    return (block_text if indicator.endswith("-") else block_text + "\n")


def _parse_nested_mapping(key: str, nested_lines: list[str]) -> dict[str, str]:
    """Parse one level of nested ``key: value`` lines."""
    nested_fields: dict[str, str] = {}
    for nested_line in nested_lines:
        stripped_line = nested_line.strip()
        if not stripped_line or stripped_line.startswith("#"):
            continue

        nested_match = _KEY_PATTERN.match(stripped_line)
        if nested_match is None or stripped_line.startswith("- "):
            raise FrontmatterError(f"only one level of 'key: value' is supported under '{key}': {nested_line!r}")

        nested_value = (nested_match.group(2) or "").strip()
        if nested_value == "" or nested_value in _BLOCK_INDICATORS:
            raise FrontmatterError(f"nested values under '{key}' must be single-line scalars: {nested_line!r}")

        nested_fields[nested_match.group(1)] = _parse_scalar(nested_match.group(1), nested_value)

    return nested_fields


def _render_scalar(value: str) -> str:
    """Render a single-line scalar, quoting it unless it is plainly safe."""
    if _PLAIN_SCALAR_PATTERN.match(value):
        return value

    # A JSON string is also a valid YAML double-quoted scalar.
    return json.dumps(value, ensure_ascii=False)


def _render_block(key: str, value: str) -> list[str]:
    """Render a multi-line value as a literal block scalar."""
    indicator = ("|" if value.endswith("\n") else "|-")
    rendered_lines = [f"{key}: {indicator}"]
    for content_line in value.rstrip("\n").split("\n"):
        rendered_lines.append((f"  {content_line}" if content_line else ""))

    return rendered_lines
