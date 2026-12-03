"""Read and change single entries of JSON files the deploy tool does not own.

Settings files of a harness are shared with the user and with other tools, so
the tool never rewrites them as a whole from its own idea of their content. It
loads the file, changes one key or one list item, and writes it back with the
indentation it found. A file that is not valid JSON is never written: guessing
at a broken settings file would only hide the breakage.

The top level of a file is an object or, for a file that is one list of
entries, a list. Such a list is addressed with an empty key path.
"""

from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

# Indentation used for a file the tool creates.
_DEFAULT_INDENT: Final = 2

# Indentation of a file that is indented with tabs.
_TAB_INDENT: Final = "\t"

# Suffix of the temporary file a document is written to before it replaces the original.
_TEMPORARY_SUFFIX: Final = ".adf-tmp"


class JsonDocumentError(Exception):
    """Raised when a JSON file cannot be used as a settings document."""


@dataclass
class JsonDocument:
    """A JSON file held in memory together with how it was formatted."""

    # Path of the file.
    path: Path

    # Parsed content. Changes are made in place and written by save().
    content: dict[str, Any] | list[Any]

    # Indentation of the file as it was read: a number of spaces, or the tab character.
    indent: int | str

    # Whether the content differs from what is on disk.
    is_changed: bool = False

    def value_at(self, key_path: tuple[str, ...]) -> tuple[bool, Any]:
        """Return whether a key exists and, if so, its value."""
        container: Any = self.content
        for key in key_path:
            if not isinstance(container, dict) or key not in container:
                return (False, None)

            container = container[key]

        return (True, container)

    def set_value(self, key_path: tuple[str, ...], value: Any) -> None:
        """Set one key, creating the objects on the way to it."""
        container = self.content
        if not isinstance(container, dict) or not key_path:
            raise JsonDocumentError(f"{self.path}: the top level is not an object, so no key can be set in it")

        for key in key_path[:-1]:
            child = container.get(key)
            if not isinstance(child, dict):
                child = {}
                container[key] = child

            container = child

        container[key_path[-1]] = value
        self.is_changed = True

    def remove_value(self, key_path: tuple[str, ...]) -> None:
        """Remove one key, and the objects that held nothing else."""
        is_found, _value = self.value_at(key_path)
        if not is_found:
            return

        self._remove(key_path)
        self.is_changed = True

    def has_item(self, list_path: tuple[str, ...], item: Any) -> bool:
        """Return whether a list holds an item equal to the given one."""
        is_found, items = self.value_at(list_path)
        return is_found and isinstance(items, list) and item in items

    def append_item(self, list_path: tuple[str, ...], item: Any) -> None:
        """Append an item to a list, creating the list when it does not exist.

        The item always goes to the end: other entries of the list may be
        identified by their position, and must keep it.
        """
        is_found, items = self.value_at(list_path)
        if not list_path and not isinstance(items, list):
            if items:
                raise JsonDocumentError(f"{self.path}: the top level is not a list, so nothing can be appended")

            # A missing file is read as an empty object. It becomes the list it is meant to be.
            items = []
            self.content = items
        elif not is_found or not isinstance(items, list):
            items = []
            self.set_value(list_path, items)

        items.append(item)
        self.is_changed = True

    def remove_item(self, list_path: tuple[str, ...], item: Any) -> None:
        """Remove the item equal to the given one, and the list when it becomes empty."""
        if not self.has_item(list_path, item):
            return

        _is_found, items = self.value_at(list_path)
        items.remove(item)
        if not items:
            self._remove(list_path)

        self.is_changed = True

    def save(self) -> None:
        """Write the document back if it changed, and check that the result is valid JSON."""
        if not self.is_changed:
            return

        rendered_text = json.dumps(self.content, ensure_ascii=False, indent=self.indent) + "\n"
        temporary_path = self.path.with_name(self.path.name + _TEMPORARY_SUFFIX)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary_path.write_text(rendered_text, encoding="utf-8", newline="\n")
        try:
            json.loads(temporary_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as error:
            temporary_path.unlink()
            raise JsonDocumentError(f"{self.path}: the merged document is not valid JSON: {error}") from error

        os.replace(temporary_path, self.path)
        self.is_changed = False

    def _remove(self, key_path: tuple[str, ...]) -> None:
        """Remove a key that is known to exist, then every parent the removal left empty."""
        for depth in range(len(key_path), 0, -1):
            _is_found, container = self.value_at(key_path[: depth - 1])
            del container[key_path[depth - 1]]
            if container or depth == 1:
                return


def load_json_document(path: Path) -> JsonDocument:
    """Load a JSON file whose top level is an object or a list. A missing file is an empty document."""
    if not path.is_file():
        return JsonDocument(path=path, content={}, indent=_DEFAULT_INDENT)

    try:
        text = path.read_text(encoding="utf-8-sig")
        content = json.loads(text)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise JsonDocumentError(f"{path}: cannot be read as JSON, so it is left untouched: {error}") from error

    if not isinstance(content, (dict, list)):
        raise JsonDocumentError(f"{path}: the top level is neither an object nor a list, so it is left untouched")

    return JsonDocument(path=path, content=content, indent=_detect_indent(text))


def _detect_indent(text: str) -> int | str:
    """Return the indentation of a JSON text, from its first indented line."""
    for line in text.splitlines():
        if line.startswith(_TAB_INDENT) and line.strip():
            return _TAB_INDENT

        stripped_line = line.lstrip(" ")
        if stripped_line and len(stripped_line) < len(line):
            return len(line) - len(stripped_line)

    return _DEFAULT_INDENT
