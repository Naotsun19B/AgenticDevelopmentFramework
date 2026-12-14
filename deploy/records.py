"""The install record: what the tool wrote on this machine.

Ownership is decided by this record and by nothing else. A file, a settings
key, a list item, a text block or a registration that is not in the record is
not the tool's, whatever its name looks like, and is never changed or removed.

The record holds no timestamp, so deploying the same sources twice leaves it
byte for byte the same.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import os
from collections.abc import Callable, Hashable
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Final

from desired_states import DesiredState, JsonKey, JsonListItem, Registration, TextBlock
from locations import root_keys

# Version of the record format.
_SCHEMA_VERSION: Final = 1

# Suffix of the temporary file a record is written to before it replaces the original.
_TEMPORARY_SUFFIX: Final = ".adf-tmp"


class RecordError(Exception):
    """Raised when an install record cannot be read."""


@dataclass(frozen=True)
class InstallRecord:
    """What the tool owns on this machine."""

    # SHA-256 of every owned file as it was written, keyed by root key and path relative to that root.
    file_hashes: dict[tuple[str, str], str]

    # Owned keys in shared JSON files, with the value that was written.
    json_keys: tuple[JsonKey, ...]

    # Owned list items in shared JSON files.
    json_list_items: tuple[JsonListItem, ...]

    # Registrations that were made.
    registrations: tuple[Registration, ...]

    # Owned blocks in shared text files, with the content that was written.
    text_blocks: tuple[TextBlock, ...] = ()

    # Files that only an unfinished deploy claims. Such a deploy records what it is about to write
    # before it writes, so one of these files is owned only while its content is the recorded one.
    # Derived when records are merged; never stored.
    unconfirmed_files: frozenset[tuple[str, str]] = frozenset()


# Record of a machine the tool has written nothing to.
EMPTY_RECORD: Final = InstallRecord(file_hashes={}, json_keys=(), json_list_items=(), registrations=())


def content_hash(content: bytes) -> str:
    """Return the hash a record identifies file content by."""
    return hashlib.sha256(content).hexdigest()


def record_of(desired_state: DesiredState) -> InstallRecord:
    """Return the record of a machine that matches a desired state."""
    return InstallRecord(
        file_hashes={managed_path: content_hash(content) for managed_path, content in desired_state.files.items()},
        json_keys=desired_state.json_keys,
        json_list_items=desired_state.json_list_items,
        registrations=desired_state.registrations,
        text_blocks=desired_state.text_blocks,
    )


def merged_record(committed_record: InstallRecord, pending_record: InstallRecord) -> InstallRecord:
    """Return a record that owns everything either record owns.

    A deploy that stopped half-way leaves its intended record behind as
    pending. Whatever it managed to write must still count as owned, or the
    next deploy would refuse to touch its own leftovers. The pending record
    is written before the deploy writes anything, though, so the files only
    it claims are marked as unconfirmed.

    An entry both records hold under the same identity is kept once, as the
    committed record has it. Two entries for one registration would make the
    next deploy remove that registration twice.
    """
    return InstallRecord(
        file_hashes={**pending_record.file_hashes, **committed_record.file_hashes},
        json_keys=_united(committed_record.json_keys, pending_record.json_keys, _json_key_identity),
        json_list_items=_united(committed_record.json_list_items, pending_record.json_list_items, _whole_entry),
        registrations=_united(committed_record.registrations, pending_record.registrations, _registration_identity),
        text_blocks=_united(committed_record.text_blocks, pending_record.text_blocks, _text_block_identity),
        unconfirmed_files=frozenset(set(pending_record.file_hashes) - set(committed_record.file_hashes)),
    )


def load_record(path: Path) -> InstallRecord:
    """Load a record. A missing file is the empty record.

    The record decides what the tool may change and remove, so anything in
    it that this version does not understand, or that points outside the
    roots, makes the whole record unreadable instead of being guessed at.
    """
    if not path.exists():
        return EMPTY_RECORD

    try:
        content = json.loads(path.read_text(encoding="utf-8"))
        if content["schema"] != _SCHEMA_VERSION:
            raise ValueError(f"format {content['schema']!r} is not the format {_SCHEMA_VERSION} this tool reads")

        return InstallRecord(
            file_hashes={
                _checked_location(root_key, relative_path): file_hash
                for root_key, root_files in content["files"].items()
                for relative_path, file_hash in root_files.items()
            },
            json_keys=tuple(
                JsonKey(
                    *_checked_location(entry["root"], entry["file"]),
                    _checked_keys(entry["path"]),
                    entry["value"],
                )
                for entry in content["jsonKeys"]
            ),
            json_list_items=tuple(
                JsonListItem(
                    *_checked_location(entry["root"], entry["file"]),
                    _checked_keys(entry["path"]),
                    entry["item"],
                )
                for entry in content["jsonListItems"]
            ),
            registrations=tuple(
                Registration(entry["kind"], entry["name"], entry["detail"]) for entry in content["registrations"]
            ),
            # A record written before the tool owned text blocks has no such list.
            text_blocks=tuple(
                TextBlock(
                    *_checked_location(entry["root"], entry["file"]),
                    _checked_text(entry["name"]),
                    _checked_text(entry["content"]),
                )
                for entry in content.get("textBlocks", [])
            ),
        )
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise RecordError(f"{path}: the install record cannot be read: {error!r}") from error


def _checked_location(root_key: object, relative_path: object) -> tuple[str, str]:
    """Return a root key and a path below that root, refusing whatever could point elsewhere."""
    if root_key not in root_keys():
        raise ValueError(f"unknown root {root_key!r}")

    if not isinstance(relative_path, str) or relative_path == "":
        raise ValueError(f"{relative_path!r} is not a path")

    path_parts = PurePosixPath(relative_path.replace("\\", "/")).parts
    if relative_path.startswith(("/", "\\")) or ".." in path_parts or ":" in path_parts[0]:
        raise ValueError(f"{relative_path!r} is not a path below a root")

    return (str(root_key), relative_path)


def _checked_keys(key_path: object) -> tuple[str, ...]:
    """Return the keys that lead to a place in a JSON file, refusing anything but a list of strings."""
    if not isinstance(key_path, list) or not all(isinstance(key, str) for key in key_path):
        raise ValueError(f"{key_path!r} is not a list of keys")

    return tuple(key_path)


def _checked_text(value: object) -> str:
    """Return a value that must be text, refusing anything else."""
    if not isinstance(value, str):
        raise ValueError(f"{value!r} is not text")

    return value


def save_record(record: InstallRecord, path: Path) -> None:
    """Write a record, replacing the previous one in a single step."""
    files: dict[str, dict[str, str]] = {}
    for (root_key, relative_path), file_hash in sorted(record.file_hashes.items()):
        files.setdefault(root_key, {})[relative_path] = file_hash

    content: dict[str, Any] = {
        "schema": _SCHEMA_VERSION,
        "files": files,
        "jsonKeys": [
            {
                "root": json_key.root_key,
                "file": json_key.file_path,
                "path": list(json_key.key_path),
                "value": json_key.value,
            }
            for json_key in record.json_keys
        ],
        "jsonListItems": [
            {
                "root": list_item.root_key,
                "file": list_item.file_path,
                "path": list(list_item.list_path),
                "item": list_item.item,
            }
            for list_item in record.json_list_items
        ],
        "registrations": [
            {"kind": registration.kind, "name": registration.name, "detail": registration.detail}
            for registration in record.registrations
        ],
        "textBlocks": [
            {
                "root": text_block.root_key,
                "file": text_block.file_path,
                "name": text_block.name,
                "content": text_block.content,
            }
            for text_block in record.text_blocks
        ],
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary_path = path.with_name(path.name + _TEMPORARY_SUFFIX)
    temporary_path.write_text(json.dumps(content, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    os.replace(temporary_path, path)


def _united(
    first_entries: tuple[Any, ...],
    second_entries: tuple[Any, ...],
    identity_of: Callable[[Any], Hashable],
) -> tuple[Any, ...]:
    """Return the entries of both tuples, keeping one entry per identity and the order they come in."""
    united_entries: dict[Hashable, Any] = {}
    for entry in (*first_entries, *second_entries):
        united_entries.setdefault(identity_of(entry), entry)

    return tuple(united_entries.values())


def _json_key_identity(json_key: JsonKey) -> Hashable:
    """Return what identifies an owned key apart from its value."""
    return (json_key.root_key, json_key.file_path, json_key.key_path)


def _registration_identity(registration: Registration) -> Hashable:
    """Return what identifies a registration apart from the detail that makes it current."""
    return (registration.kind, registration.name)


def _text_block_identity(text_block: TextBlock) -> Hashable:
    """Return what identifies an owned block apart from its content."""
    return (text_block.root_key, text_block.file_path, text_block.name)


def _whole_entry(entry: Any) -> Hashable:
    """Return an identity for an entry that has no part to tell it apart by: its serialized content."""
    return json.dumps(dataclasses.asdict(entry), sort_keys=True, ensure_ascii=False)
